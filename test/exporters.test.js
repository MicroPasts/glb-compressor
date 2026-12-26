import { describe, expect, it } from 'vitest';
import { Document, WebIO } from '@gltf-transform/core';
import {
  exportDocumentToObj,
  exportDocumentToStl,
  exportGlbToObj,
  exportGlbToStl,
} from '../src/exporters.js';
import { compressGlb } from '../src/pipeline.js';

function createTranslatedQuadDoc() {
  const doc = new Document();
  const buffer = doc.createBuffer();

  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    1, 1,
    0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uvs).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer));

  const mesh = doc.createMesh('QuadMesh').addPrimitive(prim);
  const node = doc.createNode('ArtifactQuad').setMesh(mesh).setTranslation([10, 0, 0]);
  const scene = doc.createScene('Scene').addChild(node);
  doc.getRoot().setDefaultScene(scene);

  return doc;
}

describe('STL and OBJ exporters', () => {
  it('exports a Document to valid binary STL with world transforms applied', () => {
    const doc = createTranslatedQuadDoc();
    const stl = exportDocumentToStl(doc);

    // 80-byte header + 4-byte tri count + 2 triangles * 50 bytes = 184 bytes
    expect(stl.byteLength).toBe(84 + 2 * 50);

    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(view.getUint32(80, true)).toBe(2);

    // First triangle face normal should be (0, 0, 1)
    expect(view.getFloat32(84, true)).toBeCloseTo(0, 5);
    expect(view.getFloat32(88, true)).toBeCloseTo(0, 5);
    expect(view.getFloat32(92, true)).toBeCloseTo(1, 5);

    // First vertex should be translated by +10 on X -> (10, 0, 0)
    expect(view.getFloat32(96, true)).toBeCloseTo(10, 5);
    expect(view.getFloat32(100, true)).toBeCloseTo(0, 5);
    expect(view.getFloat32(104, true)).toBeCloseTo(0, 5);
  });

  it('exports a Document to Wavefront OBJ with object, vertices, UVs, normals, and faces', () => {
    const doc = createTranslatedQuadDoc();
    const obj = exportDocumentToObj(doc);

    expect(obj).toContain('o ArtifactQuad');
    expect(obj).toContain('v 10.000000 0.000000 0.000000');
    expect(obj).toContain('vt 0.000000 1.000000');
    expect(obj).toContain('vn 0.000000 0.000000 1.000000');
    expect(obj).toContain('f 1/1/1 2/2/2 3/3/3');
    expect(obj).toContain('f 1/1/1 3/3/3 4/4/4');
  });

  it('exports Meshopt-compressed GLB binaries to both STL and OBJ', async () => {
    const doc = createTranslatedQuadDoc();
    const io = new WebIO();
    const rawGlb = await io.writeBinary(doc);

    const compressed = await compressGlb(rawGlb, {
      preset: 'custom',
      geometryCodec: 'meshopt',
      quantize: true,
    });

    const stl = await exportGlbToStl(compressed.outputBytes);
    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(view.getUint32(80, true)).toBe(2);

    const obj = await exportGlbToObj(compressed.outputBytes);
    expect(obj).toContain('o ArtifactQuad');
    expect(obj).toContain('f ');
  });
});
