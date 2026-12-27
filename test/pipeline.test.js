import { describe, expect, it } from 'vitest';
import { Document, WebIO, getBounds } from '@gltf-transform/core';
import {
  COMPRESSION_PRESETS,
  GlbPipelineError,
  applyPhotogrammetryCleanup,
  buildParadataSnippet,
  compressGlb,
  computeDeltaStats,
  computeSha256Hex,
  getPresetOptions,
  inspectGlb,
  normalizeCompressionOptions,
  validateGltfInput,
} from '../src/pipeline.js';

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
});
