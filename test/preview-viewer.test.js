import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { extractVertexColors } from '../src/preview-viewer.js';

describe('preview-viewer colored vertex extraction', () => {
  it('reuses embedded COLOR_0 vertex colors when present', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    const embedded = new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3);
    geo.setAttribute('color', embedded);

    const out = extractVertexColors(geo, new THREE.MeshStandardMaterial());
    expect(out).toBe(embedded);
  });

  it('samples albedo texture pixels at glTF UV coordinates (flipY=false)', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], 3)
    );
    geo.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2)
    );

    // 2x2 RGBA DataTexture: (0,0)=red, (1,0)=green, (0,1)=blue, (1,1)=white
    const pixels = new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 255,
    ]);
    const tex = new THREE.DataTexture(pixels, 2, 2, THREE.RGBAFormat);
    tex.flipY = false; // glTF convention

    const mat = new THREE.MeshStandardMaterial({ map: tex });
    const out = extractVertexColors(geo, mat);

    expect(out).not.toBeNull();
    expect(out.count).toBe(4);
    // Vertex 0 (u=0, v=0) -> red
    expect(out.getX(0)).toBeCloseTo(1, 3);
    expect(out.getY(0)).toBeCloseTo(0, 3);
    expect(out.getZ(0)).toBeCloseTo(0, 3);
    // Vertex 1 (u=1, v=0) -> green
    expect(out.getX(1)).toBeCloseTo(0, 3);
    expect(out.getY(1)).toBeCloseTo(1, 3);
    expect(out.getZ(1)).toBeCloseTo(0, 3);
    // Vertex 2 (u=0, v=1) -> blue
    expect(out.getX(2)).toBeCloseTo(0, 3);
    expect(out.getY(2)).toBeCloseTo(0, 3);
    expect(out.getZ(2)).toBeCloseTo(1, 3);
    // Vertex 3 (u=1, v=1) -> white
    expect(out.getX(3)).toBeCloseTo(1, 3);
    expect(out.getY(3)).toBeCloseTo(1, 3);
    expect(out.getZ(3)).toBeCloseTo(1, 3);
  });

  it('applies non-white material tint when untextured, and spatial RGB gradient when uncolored white', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 2, 3], 3)
    );

    const tintedMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.5, 0.25, 0.1) });
    const tintedOut = extractVertexColors(geo, tintedMat);
    expect(tintedOut.getX(0)).toBeCloseTo(tintedMat.color.r, 4);
    expect(tintedOut.getY(1)).toBeCloseTo(tintedMat.color.g, 4);
    expect(tintedOut.getZ(1)).toBeCloseTo(tintedMat.color.b, 4);

    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const gradOut = extractVertexColors(geo, whiteMat);
    // Min corner and max corner get distinct gradient colors
    expect(gradOut.getX(1)).toBeGreaterThan(gradOut.getX(0));
    expect(gradOut.getY(1)).toBeGreaterThan(gradOut.getY(0));
    expect(gradOut.getZ(1)).toBeGreaterThan(gradOut.getZ(0));
  });
});
