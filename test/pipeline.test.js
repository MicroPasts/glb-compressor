import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Document, WebIO, getBounds } from '@gltf-transform/core';
import {
  ALL_EXTENSIONS,
  KHRMaterialsPBRSpecularGlossiness,
} from '@gltf-transform/extensions';
import {
  COMPRESSION_PRESETS,
  GlbPipelineError,
  applyPhotogrammetryCleanup,
  buildParadataSnippet,
  compressGlb,
  computeDeltaStats,
  computeMissingNormals,
  computeSha256Hex,
  convertSpecGlossToMetalRough,
  getPresetOptions,
  inspectGlb,
  normalizeCompressionOptions,
  validateGltfInput,
} from '../src/pipeline.js';

// Valid 2x2 multi-color RGBA PNG (4 distinct pixels with varying RGB + alpha)
const SAMPLE_PNG_2X2 = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0, 114, 182, 13, 36, 0,
  0, 0, 9, 112, 72, 89, 115, 0, 0, 3, 232, 0, 0, 3, 232, 1, 181,
  123, 82, 107, 0, 0, 0, 27, 73, 68, 65, 84, 8, 153, 99, 56, 17,
  160, 241, 255, 206, 190, 168, 19, 12, 26, 21, 251, 26, 108, 166,
  5, 56, 0, 0, 81, 116, 8, 60, 37, 49, 67, 241, 0, 0, 0, 0, 73,
  69, 78, 68, 174, 66, 96, 130,
]);

/**
 * Builds a valid multi-triangle GLB binary in memory for testing.
 */
async function createTestGlb({ grid = 8, includeExtras = true } = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();

  const positions = [];
  const normals = [];
  const indices = [];

  for (let y = 0; y <= grid; y++) {
    for (let x = 0; x <= grid; x++) {
      positions.push(x / grid, y / grid, Math.sin((x + y) * 0.5) * 0.1);
      normals.push(0, 0, 1);
    }
  }

  for (let y = 0; y < grid; y++) {
    for (let x = 0; x < grid; x++) {
      const a = y * (grid + 1) + x;
      const b = a + grid + 1;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, b, d, b, c, d);
    }
  }

  const prim = doc
    .createPrimitive()
    .setAttribute(
      'POSITION',
      doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer)
    )
    .setAttribute(
      'NORMAL',
      doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer)
    )
    .setIndices(
      doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer)
    );

  const mesh = doc.createMesh('TestArtifact').addPrimitive(prim);
  const node = doc.createNode('RootNode').setMesh(mesh);
  const scene = doc.createScene('DefaultScene').addChild(node);
  doc.getRoot().setDefaultScene(scene);

  if (includeExtras) {
    doc.getRoot().setExtras({ accession: 'TEST-001' });
    mesh.setExtras({ scanner: 'StructuredLight' });
  }

  const io = new WebIO();
  return io.writeBinary(doc);
}

describe('pipeline options & validation', () => {
  it('returns preset defaults and clamps out-of-range custom values', () => {
    const archival = getPresetOptions('archival');
    expect(archival.preserveExtras).toBe(true);
    expect(archival.textureFormat).toBe('keep');

    const normalized = normalizeCompressionOptions({
      preset: 'custom',
      geometryCodec: 'invalid-codec',
      dracoQuantizePosition: 99,
      dracoQuantizeNormal: 2,
      simplifyRatio: 0.001,
      textureQuality: 5,
      textureMaxSize: 1024,
      preserveExtras: false,
    });

    expect(normalized.geometryCodec).toBe(COMPRESSION_PRESETS.balanced.geometryCodec);
    expect(normalized.dracoQuantizePosition).toBe(16);
    expect(normalized.dracoQuantizeNormal).toBe(6);
    expect(normalized.simplifyRatio).toBe(0.05);
    expect(normalized.textureQuality).toBe(1);
    expect(normalized.textureMaxSize).toBe(1024);
    expect(normalized.preserveExtras).toBe(false);
  });

  it('rejects empty, non-GLB, and truncated binary inputs cleanly', () => {
    expect(() => validateGltfInput(new Uint8Array(0))).toThrow(GlbPipelineError);

    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(() => validateGltfInput(pngHeader, 'photo.png')).toThrow(/not a valid glTF 2\.0/i);

    // Valid glTF magic + version 2, but declared length larger than actual buffer
    const truncated = new Uint8Array(24);
    const view = new DataView(truncated.buffer);
    view.setUint32(0, 0x46546c67, true); // glTF
    view.setUint32(4, 2, true); // version 2
    view.setUint32(8, 99999, true); // declared length > 24
    expect(() => validateGltfInput(truncated)).toThrow(/truncated/i);
  });
});

describe('pipeline inspection, compression, deltas & cancellation', () => {
  it('inspects geometry stats accurately', async () => {
    const glb = await createTestGlb({ grid: 6, includeExtras: true });
    const { stats, format } = await inspectGlb(glb, { filename: 'artifact.glb' });

    expect(format).toBe('glb');
    expect(stats.byteSize).toBe(glb.byteLength);
    expect(stats.meshCount).toBe(1);
    expect(stats.drawCalls).toBe(1);
    expect(stats.triangleCount).toBe(6 * 6 * 2);
    expect(stats.vertexCount).toBe(7 * 7);
    expect(stats.hasExtras).toBe(true);
    expect(stats.estimatedVramBytes).toBeGreaterThan(0);
  });

  it('compresses a GLB with Meshopt, strips extras when requested, and computes deltas', async () => {
    const glb = await createTestGlb({ grid: 16, includeExtras: true });
    const stages = [];

    const result = await compressGlb(
      glb,
      {
        preset: 'custom',
        geometryCodec: 'meshopt',
        weld: true,
        quantize: true,
        simplifyRatio: 0.5,
        preserveExtras: false,
      },
      {
        filename: 'bust.glb',
        onProgress: (p) => stages.push(p.stage),
      }
    );

    expect(result.outputBytes).toBeInstanceOf(Uint8Array);
    expect(result.afterStats.byteSize).toBeLessThan(result.beforeStats.byteSize);
    expect(result.afterStats.hasMeshopt).toBe(true);
    expect(result.afterStats.hasExtras).toBe(false);
    expect(result.afterStats.triangleCount).toBeLessThan(result.beforeStats.triangleCount);
    expect(result.delta.sizeReductionPct).toBeGreaterThan(0);
    expect(stages).toContain('validate');
    expect(stages).toContain('done');
  });

  it('aborts cleanly when AbortSignal is triggered', async () => {
    const glb = await createTestGlb({ grid: 8 });
    const controller = new AbortController();
    controller.abort();

    await expect(
      compressGlb(glb, { preset: 'balanced' }, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('computes delta stats and Linked Art / IIIF paradata JSON-LD', async () => {
    const before = {
      byteSize: 10000,
      triangleCount: 2000,
      vertexCount: 1200,
      drawCalls: 2,
      estimatedVramBytes: 50000,
      extensionsUsed: [],
    };
    const after = {
      byteSize: 2500,
      triangleCount: 1000,
      vertexCount: 600,
      drawCalls: 1,
      estimatedVramBytes: 25000,
      extensionsUsed: ['EXT_meshopt_compression'],
    };

    const delta = computeDeltaStats(before, after);
    expect(delta.bytesSaved).toBe(7500);
    expect(delta.sizeReductionPct).toBe(75);
    expect(delta.trianglesReductionPct).toBe(50);
    expect(delta.vramReductionPct).toBe(50);

    const sha = await computeSha256Hex(new Uint8Array([1, 2, 3, 4]));
    expect(sha).toMatch(/^[a-f0-9]{64}$/);

    const snippet = buildParadataSnippet({
      originalFilename: 'amphora.glb',
      compressedFilename: 'amphora.compressed.glb',
      beforeStats: before,
      afterStats: after,
      delta,
      options: { preset: 'balanced', effectiveCodec: 'meshopt', preserveExtras: true },
      sha256: sha,
    });

    expect(snippet['@context']).toBe('https://linked.art/ns/v1/linked-art.json');
    expect(snippet.byte_size).toBe(2500);
    expect(snippet.checksum.value).toBe(sha);
  });

  it('applies photogrammetry cleanup transforms (center, floor Y=0, normalize scale 1m)', async () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    // Box spanning X:[10, 14], Y:[2, 4], Z:[-6, -4] -> max dim = 4
    const positions = new Float32Array([
      10, 2, -6,
      14, 2, -6,
      14, 4, -4,
      10, 4, -4,
    ]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));
    const mesh = doc.createMesh('OffOrigin').addPrimitive(prim);
    const node = doc.createNode('RawScan').setMesh(mesh);
    const scene = doc.createScene('Scene').addChild(node);
    doc.getRoot().setDefaultScene(scene);

    const changed = applyPhotogrammetryCleanup(doc, {
      centerToOrigin: true,
      placeOnFloor: true,
      normalizeScale: true,
    });
    expect(changed).toBe(true);

    const bounds = getBounds(scene);
    // Max dimension normalized to 1.0, X/Z centered around 0, min Y resting at 0
    expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(1, 4);
    expect((bounds.min[0] + bounds.max[0]) * 0.5).toBeCloseTo(0, 4);
    expect((bounds.min[2] + bounds.max[2]) * 0.5).toBeCloseTo(0, 4);
    expect(bounds.min[1]).toBeCloseTo(0, 4);
  });

  it('emits universally compatible core glTF 2.0 (zero required extensions) for balanced preset', async () => {
    const glb = await createTestGlb({ grid: 10, includeExtras: true });
    const result = await compressGlb(glb, { preset: 'balanced' });

    const dv = new DataView(
      result.outputBytes.buffer,
      result.outputBytes.byteOffset,
      result.outputBytes.byteLength
    );
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(
      new TextDecoder('utf-8').decode(result.outputBytes.subarray(20, 20 + jsonLen))
    );

    expect(json.extensionsRequired || []).toEqual([]);
    expect(result.afterStats.hasMeshopt).toBe(false);
    expect(result.afterStats.hasDraco).toBe(false);
  });

  it('compresses with web-fast Draco preset using draco3dgltf encoder without hanging', async () => {
    const draco3d = await import('draco3dgltf');
    const encoderModule = await draco3d.default.createEncoderModule();
    const glb = await createTestGlb({ grid: 16, includeExtras: true });

    const result = await compressGlb(
      glb,
      { preset: 'web-fast' },
      { dracoEncoder: encoderModule }
    );

    expect(result.afterStats.hasDraco).toBe(true);
    expect(result.afterStats.byteSize).toBeLessThan(result.beforeStats.byteSize);
    expect(result.afterStats.hasExtras).toBe(false);
  });

  it('auto-tunes simplification and compression when targetMaxTriangles / targetMaxBytes are set', async () => {
    const glb = await createTestGlb({ grid: 24, includeExtras: false });
    const result = await compressGlb(glb, {
      preset: 'custom',
      geometryCodec: 'meshopt',
      targetMaxTriangles: 300,
      targetMaxBytes: 8000,
    });

    expect(result.afterStats.triangleCount).toBeLessThan(result.beforeStats.triangleCount);
    expect(result.outputBytes.byteLength).toBeLessThanOrEqual(8000);
    expect(result.budgetMet).toBe(true);
  });

  it('detects NO_NORMALS meshes and computes unit-length smooth vertex normals by default', async () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    // CCW quad in XY plane -> outward normal should point toward +Z (0, 0, 1)
    const positions = new Float32Array([
      0, 0, 0,
      1, 0, 0,
      1, 1, 0,
      0, 1, 0,
    ]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));
    const mesh = doc.createMesh('NoNormalsFragment').addPrimitive(prim);
    const scene = doc.createScene('Scene').addChild(doc.createNode('Root').setMesh(mesh));
    doc.getRoot().setDefaultScene(scene);

    const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
    const rawGlb = await io.writeBinary(doc);

    const inspected = await inspectGlb(rawGlb);
    expect(inspected.stats.hasMissingNormals).toBe(true);
    expect(inspected.stats.missingNormalsCount).toBe(1);

    const result = await compressGlb(rawGlb, { preset: 'balanced' });
    expect(result.beforeStats.hasMissingNormals).toBe(true);
    expect(result.afterStats.hasMissingNormals).toBe(false);
    expect(result.afterStats.missingNormalsCount).toBe(0);

    const outDoc = await io.readBinary(result.outputBytes);
    const outPrim = outDoc.getRoot().listMeshes()[0].listPrimitives()[0];
    const normalAcc = outPrim.getAttribute('NORMAL');
    expect(normalAcc).not.toBeNull();
    expect(normalAcc.getCount()).toBe(outPrim.getAttribute('POSITION').getCount());

    const n = [0, 0, 0];
    for (let i = 0; i < normalAcc.getCount(); i++) {
      normalAcc.getElement(i, n);
      expect(Number.isFinite(n[0]) && Number.isFinite(n[1]) && Number.isFinite(n[2])).toBe(true);
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 4);
      expect(n[2]).toBeCloseTo(1, 4);
    }

    // Opt-out via generateNormals: false preserves original missing-normals state
    const skipped = await compressGlb(rawGlb, { preset: 'balanced', generateNormals: false });
    expect(skipped.afterStats.hasMissingNormals).toBe(true);
    expect(skipped.afterStats.missingNormalsCount).toBe(1);
  });

  it('preserves existing vertex normals and leaves non-triangle primitives untouched in computeMissingNormals', () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const existingNormals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
    const triWithNormals = doc
      .createPrimitive()
      .setAttribute(
        'POSITION',
        doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer)
      )
      .setAttribute(
        'NORMAL',
        doc.createAccessor().setType('VEC3').setArray(existingNormals).setBuffer(buffer)
      );
    const pointCloud = doc
      .createPrimitive()
      .setMode(0) // POINTS
      .setAttribute(
        'POSITION',
        doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 1, 1])).setBuffer(buffer)
      );
    doc.createMesh('Mixed').addPrimitive(triWithNormals).addPrimitive(pointCloud);

    const { primitivesRepaired } = computeMissingNormals(doc);
    expect(primitivesRepaired).toBe(0);
    expect(pointCloud.getAttribute('NORMAL')).toBeNull();
    const n = [0, 0, 0];
    triWithNormals.getAttribute('NORMAL').getElement(0, n);
    expect(n).toEqual([0, 1, 0]);
  });

  it('converts KHR_materials_pbrSpecularGlossiness (and NO_NORMALS) to metallic-roughness PBR', async () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const specGlossExt = doc.createExtension(KHRMaterialsPBRSpecularGlossiness).setRequired(true);

    const diffuseTex = doc
      .createTexture('cairo_fragment_diffuse')
      .setImage(SAMPLE_PNG_2X2)
      .setMimeType('image/png');
    const sgTex = doc
      .createTexture('cairo_fragment_specgloss')
      .setImage(SAMPLE_PNG_2X2)
      .setMimeType('image/png');

    const specGloss = specGlossExt
      .createPBRSpecularGlossiness()
      .setDiffuseFactor([0.9, 0.85, 0.75, 1])
      .setDiffuseTexture(diffuseTex)
      .setSpecularFactor([0.1, 0.1, 0.1])
      .setGlossinessFactor(0.25)
      .setSpecularGlossinessTexture(sgTex);

    const material = doc
      .createMaterial('CairoFragmentMat')
      .setExtension('KHR_materials_pbrSpecularGlossiness', specGloss);

    const positions = new Float32Array([
      0, 0, 0,
      1, 0, 0,
      1, 1, 0,
      0, 1, 0,
    ]);
    const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

    // Deliberately omit NORMAL to verify combined NO_NORMALS + spec-gloss repair
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
      .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uvs).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer))
      .setMaterial(material);

    const mesh = doc.createMesh('CairoFragment').addPrimitive(prim);
    const scene = doc.createScene('Scene').addChild(doc.createNode('FragmentNode').setMesh(mesh));
    doc.getRoot().setDefaultScene(scene);

    const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
    const rawGlb = await io.writeBinary(doc);

    const result = await compressGlb(rawGlb, { preset: 'balanced' });
    expect(result.beforeStats.hasSpecGloss).toBe(true);
    expect(result.beforeStats.hasMissingNormals).toBe(true);
    expect(result.afterStats.hasSpecGloss).toBe(false);
    expect(result.afterStats.hasMissingNormals).toBe(false);
    expect(result.afterStats.extensionsUsed).not.toContain('KHR_materials_pbrSpecularGlossiness');

    // Verify raw GLB JSON has zero extensionsRequired and valid pbrMetallicRoughness.baseColorTexture
    const dv = new DataView(
      result.outputBytes.buffer,
      result.outputBytes.byteOffset,
      result.outputBytes.byteLength
    );
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(
      new TextDecoder('utf-8').decode(result.outputBytes.subarray(20, 20 + jsonLen))
    );
    expect(json.extensionsRequired || []).toEqual([]);
    expect(json.extensionsUsed || []).not.toContain('KHR_materials_pbrSpecularGlossiness');
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeDefined();
    expect(json.materials[0].pbrMetallicRoughness.baseColorFactor[0]).toBeCloseTo(0.9, 4);
    expect(json.materials[0].extensions?.KHR_materials_pbrSpecularGlossiness).toBeUndefined();

    const outDoc = await io.readBinary(result.outputBytes);
    const outMat = outDoc.getRoot().listMaterials()[0];
    expect(outMat.getBaseColorTexture()).not.toBeNull();
    expect(outMat.getMetallicRoughnessTexture()).not.toBeNull();
    expect(outMat.getExtension('KHR_materials_pbrSpecularGlossiness')).toBeNull();
    expect(outDoc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('NORMAL')).not.toBeNull();
  });

  it('converts diffuse-only KHR_materials_pbrSpecularGlossiness cleanly via convertSpecGlossToMetalRough', async () => {
    const doc = new Document();
    const specGlossExt = doc.createExtension(KHRMaterialsPBRSpecularGlossiness);
    const diffuseTex = doc
      .createTexture('albedo_diffuse')
      .setImage(SAMPLE_PNG_2X2)
      .setMimeType('image/png');
    const specGloss = specGlossExt
      .createPBRSpecularGlossiness()
      .setDiffuseFactor([1, 1, 1, 1])
      .setDiffuseTexture(diffuseTex)
      .setSpecularFactor([0, 0, 0])
      .setGlossinessFactor(0.15);
    const mat = doc
      .createMaterial('MatteStone')
      .setExtension('KHR_materials_pbrSpecularGlossiness', specGloss);

    const { materialsConverted } = await convertSpecGlossToMetalRough(doc);
    expect(materialsConverted).toBe(1);
    expect(mat.getExtension('KHR_materials_pbrSpecularGlossiness')).toBeNull();
    expect(mat.getBaseColorTexture()).toBe(diffuseTex);
    expect(mat.getMetallicFactor()).toBe(0);
    expect(mat.getRoughnessFactor()).toBeCloseTo(0.85, 4);
    expect(doc.getRoot().listExtensionsUsed().map((e) => e.extensionName)).not.toContain(
      'KHR_materials_pbrSpecularGlossiness'
    );
  });

  it('loads Draco encoder from dracoEncoderPath and surfaces clear error on HTML fallback', async () => {
    const origFetch = globalThis.fetch;
    const origFactory = globalThis.DracoEncoderModule;
    delete globalThis.DracoEncoderModule;

    try {
      // 1. HTML 404 fallback served as HTTP 200 should report a diagnostic reason and fall back to Meshopt
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('.wasm')) {
          return new Response('<!doctype html><html>404</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        }
        return new Response('<!doctype html><html>404</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      };

      const glb = await createTestGlb({ grid: 10, includeExtras: false });
      const fallbackRes = await compressGlb(
        glb,
        { preset: 'web-fast' },
        { dracoEncoderPath: 'https://example.test/missing-draco/' }
      );
      expect(fallbackRes.afterStats.hasMeshopt).toBe(true);
      expect(fallbackRes.afterStats.hasDraco).toBe(false);
      expect(fallbackRes.warnings.some((w) => /Received HTML instead of JavaScript/i.test(w))).toBe(true);

      // 2. Valid draco_encoder.js + draco_encoder.wasm served via dracoEncoderPath encodes with Draco
      //    Set process.type='renderer' temporarily so Emscripten takes the browser/worker branch instead of require('node:fs')
      const encoderJs = readFileSync(resolve('src/draco/draco_encoder.js'), 'utf8');
      const encoderWasm = readFileSync(resolve('src/draco/draco_encoder.wasm'));
      const origProcessType = process.type;

      delete globalThis.DracoEncoderModule;
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('draco_encoder.wasm')) {
          return new Response(encoderWasm, {
            status: 200,
            headers: { 'content-type': 'application/wasm' },
          });
        }
        if (u.endsWith('draco_encoder.js')) {
          return new Response(encoderJs, {
            status: 200,
            headers: { 'content-type': 'text/javascript' },
          });
        }
        return new Response('Not Found', { status: 404 });
      };

      try {
        Object.defineProperty(process, 'type', {
          value: 'renderer',
          configurable: true,
          writable: true,
        });
        const dracoRes = await compressGlb(
          glb,
          { preset: 'web-fast' },
          { dracoEncoderPath: 'https://example.test/draco/' }
        );
        expect(dracoRes.afterStats.hasDraco).toBe(true);
        expect(dracoRes.options.effectiveCodec).toBe('draco');
        expect(dracoRes.warnings.some((w) => w.includes('Draco encoder'))).toBe(false);
      } finally {
        if (origProcessType === undefined) delete process.type;
        else process.type = origProcessType;
      }
    } finally {
      globalThis.fetch = origFetch;
      if (origFactory === undefined) delete globalThis.DracoEncoderModule;
      else globalThis.DracoEncoderModule = origFactory;
    }
  });
});
