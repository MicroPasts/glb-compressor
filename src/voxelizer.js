/**
 * @module voxelizer
 * Client-side GLB surface & solid voxelizer with face-culled voxel `.glb`
 * generation and MagicaVoxel binary `.vox` export.
 * Uses the 13-axis Akenine-Möller Triangle–AABB SAT intersection test for
 * watertight surface rasterization.
 * Licensed under MIT.
 */

import { Document, WebIO } from '@gltf-transform/core';
import { createConfiguredIO, peekExtensions, validateGltfInput } from './pipeline.js';

const IDENTITY_MAT4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function extractTriangleIndices(prim) {
  const mode = prim.getMode();
  const indicesAcc = prim.getIndices();
  const posAcc = prim.getAttribute('POSITION');
  if (!posAcc) return [];
  const count = indicesAcc ? indicesAcc.getCount() : posAcc.getCount();
  const getIdx = indicesAcc ? (i) => indicesAcc.getScalar(i) : (i) => i;
  const out = [];

  if (mode === 4) {
    for (let i = 0; i + 2 < count; i += 3) out.push(getIdx(i), getIdx(i + 1), getIdx(i + 2));
  } else if (mode === 5) {
    for (let i = 0; i + 2 < count; i++) {
      const a = getIdx(i), b = getIdx(i + 1), c = getIdx(i + 2);
      if (i % 2 === 0) out.push(a, b, c);
      else out.push(a, c, b);
    }
  } else if (mode === 6) {
    const first = getIdx(0);
    for (let i = 1; i + 1 < count; i++) out.push(first, getIdx(i), getIdx(i + 1));
  }
  return out;
}

/**
 * Exact 13-axis Separating Axis Theorem (SAT) test for Triangle–AABB overlap.
 * Box is centered at `(cx, cy, cz)` with half-extents `(hx, hy, hz)`.
 */
function triangleIntersectsBox(v0, v1, v2, cx, cy, cz, hx, hy, hz) {
  // Translate triangle so box is centered at origin
  const ax = v0[0] - cx, ay = v0[1] - cy, az = v0[2] - cz;
  const bx = v1[0] - cx, by = v1[1] - cy, bz = v1[2] - cz;
  const cxp = v2[0] - cx, cyp = v2[1] - cy, czp = v2[2] - cz;

  // 1. Test AABB face normals (X, Y, Z)
  if (Math.min(ax, bx, cxp) > hx || Math.max(ax, bx, cxp) < -hx) return false;
  if (Math.min(ay, by, cyp) > hy || Math.max(ay, by, cyp) < -hy) return false;
  if (Math.min(az, bz, czp) > hz || Math.max(az, bz, czp) < -hz) return false;

  // Triangle edges
  const e0x = bx - ax, e0y = by - ay, e0z = bz - az;
  const e1x = cxp - bx, e1y = cyp - by, e1z = czp - bz;
  const e2x = ax - cxp, e2y = ay - cyp, e2z = az - czp;

  // 2. Test 9 edge-cross-axis separating axes
  const edges = [
    [e0x, e0y, e0z],
    [e1x, e1y, e1z],
    [e2x, e2y, e2z],
  ];

  for (let i = 0; i < 3; i++) {
    const ex = edges[i][0], ey = edges[i][1], ez = edges[i][2];

    // Axis = (1,0,0) x e = (0, -ez, ey)
    {
      const p0 = -ez * ay + ey * az;
      const p1 = -ez * by + ey * bz;
      const p2 = -ez * cyp + ey * czp;
      const r = hy * Math.abs(ez) + hz * Math.abs(ey);
      if (Math.min(p0, p1, p2) > r || Math.max(p0, p1, p2) < -r) return false;
    }
    // Axis = (0,1,0) x e = (ez, 0, -ex)
    {
      const p0 = ez * ax - ex * az;
      const p1 = ez * bx - ex * bz;
      const p2 = ez * cxp - ex * czp;
      const r = hx * Math.abs(ez) + hz * Math.abs(ex);
      if (Math.min(p0, p1, p2) > r || Math.max(p0, p1, p2) < -r) return false;
    }
    // Axis = (0,0,1) x e = (-ey, ex, 0)
    {
      const p0 = -ey * ax + ex * ay;
      const p1 = -ey * bx + ex * by;
      const p2 = -ey * cxp + ex * cyp;
      const r = hx * Math.abs(ey) + hy * Math.abs(ex);
      if (Math.min(p0, p1, p2) > r || Math.max(p0, p1, p2) < -r) return false;
    }
  }

  // 3. Test triangle plane normal
  const nx = e0y * e1z - e0z * e1y;
  const ny = e0z * e1x - e0x * e1z;
  const nz = e0x * e1y - e0y * e1x;
  const d = -(nx * ax + ny * ay + nz * az);
  const r = hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz);
  if (Math.abs(d) > r) return false;

  return true;
}

/**
 * Voxelizes a glTF-Transform `Document` into a uniform 3D voxel grid.
 *
 * @param {import('@gltf-transform/core').Document} document
 * @param {{ resolution?: number, solid?: boolean }} [options]
 */
export function voxelizeDocument(document, options = {}) {
  const resolution = Math.min(128, Math.max(4, Math.round(Number(options.resolution) || 32)));
  const solid = Boolean(options.solid);

  const root = document.getRoot();
  const meshNodes = root.listNodes().filter((n) => n.getMesh() !== null);
  const instances =
    meshNodes.length > 0
      ? meshNodes.map((n) => ({ mesh: n.getMesh(), matrix: n.getWorldMatrix() }))
      : root.listMeshes().map((m) => ({ mesh: m, matrix: IDENTITY_MAT4 }));

  // Collect all world-space triangles + RGB color
  const triangles = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const tmp = [0, 0, 0];
  const colTmp = [1, 1, 1, 1];

  for (const inst of instances) {
    if (!inst.mesh) continue;
    for (const prim of inst.mesh.listPrimitives()) {
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const tris = extractTriangleIndices(prim);
      if (tris.length < 3) continue;

      const colorAcc = prim.getAttribute('COLOR_0');
      const mat = prim.getMaterial();
      const baseFactor = mat ? mat.getBaseColorFactor() : [0.76, 0.56, 0.44, 1];

      for (let i = 0; i + 2 < tris.length; i += 3) {
        posAcc.getElement(tris[i], tmp);
        const v0 = transformPoint(inst.matrix, tmp[0], tmp[1], tmp[2]);
        posAcc.getElement(tris[i + 1], tmp);
        const v1 = transformPoint(inst.matrix, tmp[0], tmp[1], tmp[2]);
        posAcc.getElement(tris[i + 2], tmp);
        const v2 = transformPoint(inst.matrix, tmp[0], tmp[1], tmp[2]);

        for (const v of [v0, v1, v2]) {
          if (v[0] < minX) minX = v[0];
          if (v[1] < minY) minY = v[1];
          if (v[2] < minZ) minZ = v[2];
          if (v[0] > maxX) maxX = v[0];
          if (v[1] > maxY) maxY = v[1];
          if (v[2] > maxZ) maxZ = v[2];
        }

        let r = baseFactor[0], g = baseFactor[1], b = baseFactor[2];
        if (colorAcc) {
          colorAcc.getElement(tris[i], colTmp);
          r *= colTmp[0];
          g *= colTmp[1];
          b *= colTmp[2];
        }

        triangles.push({
          v0,
          v1,
          v2,
          color: [
            Math.min(255, Math.max(0, Math.round(r * 255))),
            Math.min(255, Math.max(0, Math.round(g * 255))),
            Math.min(255, Math.max(0, Math.round(b * 255))),
          ],
        });
      }
    }
  }

  if (triangles.length === 0 || !Number.isFinite(minX)) {
    return {
      dimX: 0,
      dimY: 0,
      dimZ: 0,
      voxelSize: 1,
      origin: [0, 0, 0],
      voxels: [],
      voxelCount: 0,
      resolution,
      solid,
    };
  }

  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;
  const maxExtent = Math.max(sizeX, sizeY, sizeZ, 1e-6);
  const voxelSize = maxExtent / resolution;
  const half = voxelSize * (0.5 + 1e-5);

  const dimX = Math.max(1, Math.min(resolution, Math.ceil(sizeX / voxelSize) || 1));
  const dimY = Math.max(1, Math.min(resolution, Math.ceil(sizeY / voxelSize) || 1));
  const dimZ = Math.max(1, Math.min(resolution, Math.ceil(sizeZ / voxelSize) || 1));

  const totalCells = dimX * dimY * dimZ;
  const occupied = new Uint8Array(totalCells);
  const colorsR = new Uint8Array(totalCells);
  const colorsG = new Uint8Array(totalCells);
  const colorsB = new Uint8Array(totalCells);

  const cellIndex = (x, y, z) => x + dimX * (y + dimY * z);

  // Rasterize every triangle onto the voxel grid
  for (const tri of triangles) {
    const { v0, v1, v2, color } = tri;
    const tMinX = Math.min(v0[0], v1[0], v2[0]);
    const tMaxX = Math.max(v0[0], v1[0], v2[0]);
    const tMinY = Math.min(v0[1], v1[1], v2[1]);
    const tMaxY = Math.max(v0[1], v1[1], v2[1]);
    const tMinZ = Math.min(v0[2], v1[2], v2[2]);
    const tMaxZ = Math.max(v0[2], v1[2], v2[2]);

    const x0 = Math.min(dimX - 1, Math.max(0, Math.floor((tMinX - minX) / voxelSize)));
    const x1 = Math.min(dimX - 1, Math.max(0, Math.floor((tMaxX - minX) / voxelSize)));
    const y0 = Math.min(dimY - 1, Math.max(0, Math.floor((tMinY - minY) / voxelSize)));
    const y1 = Math.min(dimY - 1, Math.max(0, Math.floor((tMaxY - minY) / voxelSize)));
    const z0 = Math.min(dimZ - 1, Math.max(0, Math.floor((tMinZ - minZ) / voxelSize)));
    const z1 = Math.min(dimZ - 1, Math.max(0, Math.floor((tMaxZ - minZ) / voxelSize)));

    for (let z = z0; z <= z1; z++) {
      const cz = minZ + (z + 0.5) * voxelSize;
      for (let y = y0; y <= y1; y++) {
        const cy = minY + (y + 0.5) * voxelSize;
        for (let x = x0; x <= x1; x++) {
          const idx = cellIndex(x, y, z);
          if (occupied[idx]) continue;
          const cx = minX + (x + 0.5) * voxelSize;
          if (triangleIntersectsBox(v0, v1, v2, cx, cy, cz, half, half, half)) {
            occupied[idx] = 1;
            colorsR[idx] = color[0];
            colorsG[idx] = color[1];
            colorsB[idx] = color[2];
          }
        }
      }
    }
  }

  // Optional solid interior fill via 3D exterior flood-fill (BFS on 1-cell padded grid)
  if (solid && dimX > 2 && dimY > 2 && dimZ > 2) {
    const px = dimX + 2;
    const py = dimY + 2;
    const pz = dimZ + 2;
    const visited = new Uint8Array(px * py * pz);
    const pIdx = (x, y, z) => x + px * (y + py * z);
    const queue = new Int32Array(px * py * pz);
    let qHead = 0;
    let qTail = 0;

    visited[0] = 1;
    queue[qTail++] = 0;

    const dirs = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const x = cur % px;
      const rem = (cur - x) / px;
      const y = rem % py;
      const z = (rem - y) / py;

      for (let d = 0; d < 6; d++) {
        const nx = x + dirs[d][0];
        const ny = y + dirs[d][1];
        const nz = z + dirs[d][2];
        if (nx < 0 || nx >= px || ny < 0 || ny >= py || nz < 0 || nz >= pz) continue;
        const ni = pIdx(nx, ny, nz);
        if (visited[ni]) continue;

        // Check if inside the unpadded voxel grid and occupied
        const gx = nx - 1;
        const gy = ny - 1;
        const gz = nz - 1;
        if (gx >= 0 && gx < dimX && gy >= 0 && gy < dimY && gz >= 0 && gz < dimZ) {
          if (occupied[cellIndex(gx, gy, gz)]) continue;
        }
        visited[ni] = 1;
        queue[qTail++] = ni;
      }
    }

    // Any cell not reached from exterior is interior -> mark solid
    for (let z = 0; z < dimZ; z++) {
      for (let y = 0; y < dimY; y++) {
        for (let x = 0; x < dimX; x++) {
          const idx = cellIndex(x, y, z);
          if (!occupied[idx] && !visited[pIdx(x + 1, y + 1, z + 1)]) {
            occupied[idx] = 1;
            colorsR[idx] = 185;
            colorsG[idx] = 148;
            colorsB[idx] = 122;
          }
        }
      }
    }
  }

  const voxels = [];
  for (let z = 0; z < dimZ; z++) {
    for (let y = 0; y < dimY; y++) {
      for (let x = 0; x < dimX; x++) {
        const idx = cellIndex(x, y, z);
        if (!occupied[idx]) continue;
        voxels.push({
          x,
          y,
          z,
          r: colorsR[idx],
          g: colorsG[idx],
          b: colorsB[idx],
        });
      }
    }
  }

  return {
    dimX,
    dimY,
    dimZ,
    voxelSize,
    origin: [minX, minY, minZ],
    occupied,
    voxels,
    voxelCount: voxels.length,
    resolution,
    solid,
  };
}

const FACE_DEFS = [
  // +X
  {
    dir: [1, 0, 0],
    norm: [1, 0, 0],
    corners: [
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
      [1, 0, 1],
    ],
  },
  // -X
  {
    dir: [-1, 0, 0],
    norm: [-1, 0, 0],
    corners: [
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
      [0, 0, 0],
    ],
  },
  // +Y
  {
    dir: [0, 1, 0],
    norm: [0, 1, 0],
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
  },
  // -Y
  {
    dir: [0, -1, 0],
    norm: [0, -1, 0],
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
  },
  // +Z
  {
    dir: [0, 0, 1],
    norm: [0, 0, 1],
    corners: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
  },
  // -Z
  {
    dir: [0, 0, -1],
    norm: [0, 0, -1],
    corners: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
  },
];

/**
 * Builds a face-culled glTF 2.0 `.glb` binary from a voxel grid, preserving
 * world-space alignment and per-voxel vertex colors.
 *
 * @param {ReturnType<typeof voxelizeDocument>} grid
 * @returns {Promise<Uint8Array>}
 */
export async function buildVoxelGlb(grid) {
  const { dimX, dimY, dimZ, voxelSize, origin, occupied, voxels } = grid;
  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];

  const isOccupied = (x, y, z) => {
    if (x < 0 || x >= dimX || y < 0 || y >= dimY || z < 0 || z >= dimZ) return false;
    return occupied[x + dimX * (y + dimY * z)] === 1;
  };

  let vBase = 0;
  for (const v of voxels) {
    const r = v.r / 255;
    const g = v.g / 255;
    const b = v.b / 255;

    for (const face of FACE_DEFS) {
      if (isOccupied(v.x + face.dir[0], v.y + face.dir[1], v.z + face.dir[2])) {
        continue;
      }

      for (const c of face.corners) {
        positions.push(
          origin[0] + (v.x + c[0]) * voxelSize,
          origin[1] + (v.y + c[1]) * voxelSize,
          origin[2] + (v.z + c[2]) * voxelSize
        );
        normals.push(face.norm[0], face.norm[1], face.norm[2]);
        colors.push(r, g, b);
      }

      indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      vBase += 4;
    }
  }

  const doc = new Document();
  const buffer = doc.createBuffer();
  const material = doc
    .createMaterial('VoxelMaterial')
    .setBaseColorFactor([1, 1, 1, 1])
    .setRoughnessFactor(0.82)
    .setMetallicFactor(0.02);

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
    .setAttribute(
      'COLOR_0',
      doc.createAccessor().setType('VEC3').setArray(new Float32Array(colors)).setBuffer(buffer)
    )
    .setIndices(
      doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer)
    )
    .setMaterial(material);

  const mesh = doc.createMesh('VoxelizedArtifact').addPrimitive(prim);
  const node = doc.createNode('VoxelRoot').setMesh(mesh);
  const scene = doc.createScene('VoxelScene').addChild(node);
  doc.getRoot().setDefaultScene(scene);

  const io = new WebIO();
  return io.writeBinary(doc);
}

/**
 * Exports a voxel grid to the MagicaVoxel binary `.vox` format (version 150).
 * Swaps glTF Y-up to MagicaVoxel Z-up cleanly and builds a compact RGBA palette.
 *
 * @param {ReturnType<typeof voxelizeDocument>} grid
 * @returns {Uint8Array}
 */
export function exportVoxelsToVox(grid) {
  const { dimX, dimY, dimZ, voxels } = grid;
  // MagicaVoxel uses Z-up: (vx, vy, vz) -> (x, z, y), clamped to 255
  const sizeX = Math.min(255, Math.max(1, dimX));
  const sizeY = Math.min(255, Math.max(1, dimZ));
  const sizeZ = Math.min(255, Math.max(1, dimY));

  // Build up to 255-color palette (index 1..255)
  const palette = new Uint8Array(256 * 4);
  const colorToIndex = new Map();
  let nextColorIdx = 1;

  const xyzi = new Uint8Array(4 + voxels.length * 4);
  const xyziView = new DataView(xyzi.buffer);
  xyziView.setUint32(0, voxels.length, true);

  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i];
    // Quantize RGB slightly to keep palette within 255 entries
    const qr = v.r & 0xf8;
    const qg = v.g & 0xf8;
    const qb = v.b & 0xf8;
    const key = (qr << 16) | (qg << 8) | qb;
    let cIdx = colorToIndex.get(key);
    if (!cIdx) {
      if (nextColorIdx <= 255) {
        cIdx = nextColorIdx++;
        colorToIndex.set(key, cIdx);
        const pOff = (cIdx - 1) * 4;
        palette[pOff] = v.r;
        palette[pOff + 1] = v.g;
        palette[pOff + 2] = v.b;
        palette[pOff + 3] = 255;
      } else {
        cIdx = 1;
      }
    }

    const base = 4 + i * 4;
    xyzi[base] = Math.min(255, v.x);
    xyzi[base + 1] = Math.min(255, v.z);
    xyzi[base + 2] = Math.min(255, v.y);
    xyzi[base + 3] = cIdx;
  }

  const encoder = new TextEncoder();
  const writeChunk = (id, content) => {
    const chunk = new Uint8Array(12 + content.length);
    chunk.set(encoder.encode(id), 0);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(4, content.length, true); // content bytes
    dv.setUint32(8, 0, true); // children bytes
    chunk.set(content, 12);
    return chunk;
  };

  // SIZE chunk (12 bytes)
  const sizeContent = new Uint8Array(12);
  const sizeView = new DataView(sizeContent.buffer);
  sizeView.setUint32(0, sizeX, true);
  sizeView.setUint32(4, sizeY, true);
  sizeView.setUint32(8, sizeZ, true);

  const sizeChunk = writeChunk('SIZE', sizeContent);
  const xyziChunk = writeChunk('XYZI', xyzi);
  const rgbaChunk = writeChunk('RGBA', palette);

  const childrenBytes = sizeChunk.length + xyziChunk.length + rgbaChunk.length;
  const totalBytes = 8 + 12 + childrenBytes; // "VOX " + ver(4) + MAIN header(12) + children
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  out.set(encoder.encode('VOX '), 0);
  view.setUint32(4, 150, true); // version 150
  out.set(encoder.encode('MAIN'), 8);
  view.setUint32(12, 0, true); // MAIN content bytes = 0
  view.setUint32(16, childrenBytes, true); // MAIN children bytes

  let pos = 20;
  out.set(sizeChunk, pos);
  pos += sizeChunk.length;
  out.set(xyziChunk, pos);
  pos += xyziChunk.length;
  out.set(rgbaChunk, pos);

  return out;
}

/**
 * Decodes a GLB/glTF binary and generates a voxel grid, face-culled voxel `.glb`,
 * and MagicaVoxel `.vox` binary.
 *
 * @param {Uint8Array | ArrayBuffer} input
 * @param {{
 *   resolution?: number,
 *   solid?: boolean,
 *   dracoDecoder?: unknown,
 *   dracoDecoderPath?: string,
 * }} [options]
 */
export async function voxelizeGlb(input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { format } = validateGltfInput(bytes);
  const peek = peekExtensions(bytes, format);
  const needDracoDecoder =
    peek.extensionsUsed.includes('KHR_draco_mesh_compression') ||
    peek.extensionsRequired.includes('KHR_draco_mesh_compression');

  const { io } = await createConfiguredIO({
    dracoDecoder: options.dracoDecoder,
    dracoDecoderPath: options.dracoDecoderPath,
    needDracoDecoder,
  });

  const document =
    format === 'glb'
      ? await io.readBinary(bytes)
      : await io.readJSON({ json: JSON.parse(new TextDecoder('utf-8').decode(bytes)), resources: {} });

  const grid = voxelizeDocument(document, {
    resolution: options.resolution,
    solid: options.solid,
  });
  const glbBytes = await buildVoxelGlb(grid);
  const voxBytes = exportVoxelsToVox(grid);

  return {
    grid,
    glbBytes,
    voxBytes,
  };
}
