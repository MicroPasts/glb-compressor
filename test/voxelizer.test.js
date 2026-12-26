import { describe, expect, it } from 'vitest';
import { Document, WebIO } from '@gltf-transform/core';
import {
  buildVoxelGlb,
  exportVoxelsToVox,
  voxelizeDocument,
  voxelizeGlb,
} from '../src/voxelizer.js';
import { validateGltfInput } from '../src/pipeline.js';

/**
 * Builds a closed unit cube [0,1]^3 Document for testing surface & solid voxelization.
 */
function createUnitCubeDoc() {
  const doc = new Document();
  const buffer = doc.createBuffer();

  const positions = new Float32Array([
    0, 0, 0,  1, 0, 0,  1, 1, 0,  0, 1, 0, // -Z
    0, 0, 1,  1, 0, 1,  1, 1, 1,  0, 1, 1, // +Z
  ]);
  const indices = new Uint16Array([
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    3, 7, 6, 3, 6, 2, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ]);

  const mat = doc.createMaterial('Terracotta').setBaseColorFactor([0.75, 0.4, 0.25, 1]);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer))
    .setMaterial(mat);

  const mesh = doc.createMesh('Cube').addPrimitive(prim);
  const node = doc.createNode('CubeNode').setMesh(mesh);
  const scene = doc.createScene('Scene').addChild(node);
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

describe('GLB voxelizer & exporters', () => {
  it('voxelizes a closed cube surface and fills interior when solid=true', () => {
    const doc = createUnitCubeDoc();
    const hollow = voxelizeDocument(doc, { resolution: 8, solid: false });
    const solid = voxelizeDocument(doc, { resolution: 8, solid: true });

    expect(hollow.dimX).toBe(8);
    expect(hollow.dimY).toBe(8);
    expect(hollow.dimZ).toBe(8);
    // Surface shell of 8x8x8 cube = 8^3 - 6^3 = 512 - 216 = 296
    expect(hollow.voxelCount).toBe(296);
    // Solid filled 8x8x8 cube = 512
    expect(solid.voxelCount).toBe(512);
  });

  it('builds a valid face-culled voxel .glb and MagicaVoxel .vox binary', async () => {
    const doc = createUnitCubeDoc();
    const io = new WebIO();
    const rawGlb = await io.writeBinary(doc);

    const { grid, glbBytes, voxBytes } = await voxelizeGlb(rawGlb, {
      resolution: 8,
      solid: true,
    });

    expect(grid.voxelCount).toBe(512);
    expect(validateGltfInput(glbBytes).format).toBe('glb');

    // Verify MagicaVoxel RIFF header ("VOX " + version 150 + "MAIN")
    const ascii = new TextDecoder('ascii');
    expect(ascii.decode(voxBytes.subarray(0, 4))).toBe('VOX ');
    const view = new DataView(voxBytes.buffer, voxBytes.byteOffset, voxBytes.byteLength);
    expect(view.getUint32(4, true)).toBe(150);
    expect(ascii.decode(voxBytes.subarray(8, 12))).toBe('MAIN');
    expect(ascii.decode(voxBytes.subarray(20, 24))).toBe('SIZE');

    // Verify standalone helpers match
    const directGlb = await buildVoxelGlb(grid);
    const directVox = exportVoxelsToVox(grid);
    expect(directGlb.byteLength).toBe(glbBytes.byteLength);
    expect(directVox.byteLength).toBe(voxBytes.byteLength);
  });
});
