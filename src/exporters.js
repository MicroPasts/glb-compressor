/**
 * @module exporters
 * Client-side binary STL (.stl) and Wavefront OBJ (.obj) exporters operating
 * directly on glTF-Transform Documents or GLB binaries with full world-matrix
 * transform support (including Center/Floor/Scale cleanup).
 * Licensed under MIT.
 */

import { createConfiguredIO, peekExtensions, validateGltfInput } from './pipeline.js';

/**
 * Transforms a 3D point by a column-major 4x4 matrix.
 * @param {ArrayLike<number>} m
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {[number, number, number]}
 */
function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/**
 * Transforms a 3D normal vector by the upper-left 3x3 cofactor (inverse-transpose)
 * of a column-major 4x4 matrix, then normalizes it.
 * @param {ArrayLike<number>} m
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {[number, number, number]}
 */
function transformNormal(m, x, y, z) {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];

  // Cofactor matrix (transpose of adjugate = inverse-transpose * det)
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;

  const nx = c00 * x + c01 * y + c02 * z;
  const ny = c10 * x + c11 * y + c12 * z;
  const nz = c20 * x + c21 * y + c22 * z;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

/**
 * Extracts triangle index triples `[i0, i1, i2]` from a glTF Primitive.
 * Supports TRIANGLES (4), TRIANGLE_STRIP (5), and TRIANGLE_FAN (6).
 * @param {import('@gltf-transform/core').Primitive} prim
 * @returns {number[]}
 */
function extractTriangleIndices(prim) {
  const mode = prim.getMode();
  const indicesAcc = prim.getIndices();
  const posAcc = prim.getAttribute('POSITION');
  if (!posAcc) return [];

  const count = indicesAcc ? indicesAcc.getCount() : posAcc.getCount();
  const getIdx = indicesAcc ? (i) => indicesAcc.getScalar(i) : (i) => i;
  const out = [];

  if (mode === 4) {
    // TRIANGLES
    for (let i = 0; i + 2 < count; i += 3) {
      out.push(getIdx(i), getIdx(i + 1), getIdx(i + 2));
    }
  } else if (mode === 5) {
    // TRIANGLE_STRIP
    for (let i = 0; i + 2 < count; i++) {
      const a = getIdx(i);
      const b = getIdx(i + 1);
      const c = getIdx(i + 2);
      if (i % 2 === 0) out.push(a, b, c);
      else out.push(a, c, b);
    }
  } else if (mode === 6) {
    // TRIANGLE_FAN
    const first = getIdx(0);
    for (let i = 1; i + 1 < count; i++) {
      out.push(first, getIdx(i), getIdx(i + 1));
    }
  }

  return out;
}

const IDENTITY_MAT4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

/**
 * Collects all instantiated mesh primitives and their world transform matrices.
 * @param {import('@gltf-transform/core').Document} document
 */
function collectMeshInstances(document) {
  const root = document.getRoot();
  const instances = [];
  const meshNodes = root.listNodes().filter((n) => n.getMesh() !== null);

  if (meshNodes.length > 0) {
    for (const node of meshNodes) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const worldMatrix = node.getWorldMatrix();
      instances.push({
        name: node.getName() || mesh.getName() || `mesh_${instances.length}`,
        mesh,
        matrix: worldMatrix,
      });
    }
  } else {
    for (const mesh of root.listMeshes()) {
      instances.push({
        name: mesh.getName() || `mesh_${instances.length}`,
        mesh,
        matrix: IDENTITY_MAT4,
      });
    }
  }

  return instances;
}

/**
 * Exports a glTF-Transform `Document` to a binary STL (`Uint8Array`).
 * @param {import('@gltf-transform/core').Document} document
 * @returns {Uint8Array}
 */
export function exportDocumentToStl(document) {
  const instances = collectMeshInstances(document);
  const prepared = [];
  let totalTriangles = 0;

  for (const inst of instances) {
    for (const prim of inst.mesh.listPrimitives()) {
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const tris = extractTriangleIndices(prim);
      if (tris.length < 3) continue;
      prepared.push({ posAcc, tris, matrix: inst.matrix });
      totalTriangles += Math.floor(tris.length / 3);
    }
  }

  const byteLength = 84 + totalTriangles * 50;
  const out = new Uint8Array(byteLength);
  const view = new DataView(out.buffer);

  // 80-byte ASCII header
  const headerBytes = new TextEncoder().encode('Binary STL exported by @micropasts/glb-compressor');
  out.set(headerBytes.subarray(0, 80), 0);
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  const tmp = [0, 0, 0];

  for (const { posAcc, tris, matrix } of prepared) {
    for (let i = 0; i + 2 < tris.length; i += 3) {
      posAcc.getElement(tris[i], tmp);
      const v0 = transformPoint(matrix, tmp[0], tmp[1], tmp[2]);
      posAcc.getElement(tris[i + 1], tmp);
      const v1 = transformPoint(matrix, tmp[0], tmp[1], tmp[2]);
      posAcc.getElement(tris[i + 2], tmp);
      const v2 = transformPoint(matrix, tmp[0], tmp[1], tmp[2]);

      // Face normal via cross product (v1 - v0) x (v2 - v0)
      const ux = v1[0] - v0[0], uy = v1[1] - v0[1], uz = v1[2] - v0[2];
      const vx = v2[0] - v0[0], vy = v2[1] - v0[1], vz = v2[2] - v0[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-12) {
        nx /= len;
        ny /= len;
        nz /= len;
      } else {
        nx = 0;
        ny = 0;
        nz = 0;
      }

      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);

      view.setFloat32(offset + 12, v0[0], true);
      view.setFloat32(offset + 16, v0[1], true);
      view.setFloat32(offset + 20, v0[2], true);

      view.setFloat32(offset + 24, v1[0], true);
      view.setFloat32(offset + 28, v1[1], true);
      view.setFloat32(offset + 32, v1[2], true);

      view.setFloat32(offset + 36, v2[0], true);
      view.setFloat32(offset + 40, v2[1], true);
      view.setFloat32(offset + 44, v2[2], true);

      view.setUint16(offset + 48, 0, true);
      offset += 50;
    }
  }

  return out;
}

/**
 * Exports a glTF-Transform `Document` to Wavefront OBJ UTF-8 text.
 * Preserves mesh object groups, vertex positions, UVs (`vt`), and normals (`vn`).
 * @param {import('@gltf-transform/core').Document} document
 * @returns {string}
 */
export function exportDocumentToObj(document) {
  const instances = collectMeshInstances(document);
  const lines = ['# Wavefront OBJ exported by @micropasts/glb-compressor'];

  let vOffset = 1;
  let vtOffset = 1;
  let vnOffset = 1;

  const tmp3 = [0, 0, 0];
  const tmp2 = [0, 0];

  for (const inst of instances) {
    const safeObjName = String(inst.name || 'object').replace(/\s+/g, '_');
    lines.push(`o ${safeObjName}`);

    for (const prim of inst.mesh.listPrimitives()) {
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const tris = extractTriangleIndices(prim);
      if (tris.length < 3) continue;

      const uvAcc = prim.getAttribute('TEXCOORD_0');
      const normAcc = prim.getAttribute('NORMAL');
      const vCount = posAcc.getCount();

      for (let i = 0; i < vCount; i++) {
        posAcc.getElement(i, tmp3);
        const [x, y, z] = transformPoint(inst.matrix, tmp3[0], tmp3[1], tmp3[2]);
        lines.push(`v ${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)}`);
      }

      if (uvAcc) {
        for (let i = 0; i < uvAcc.getCount(); i++) {
          uvAcc.getElement(i, tmp2);
          // Flip V from glTF top-left origin to OBJ bottom-left origin
          lines.push(`vt ${tmp2[0].toFixed(6)} ${(1 - tmp2[1]).toFixed(6)}`);
        }
      }

      if (normAcc) {
        for (let i = 0; i < normAcc.getCount(); i++) {
          normAcc.getElement(i, tmp3);
          const [nx, ny, nz] = transformNormal(inst.matrix, tmp3[0], tmp3[1], tmp3[2]);
          lines.push(`vn ${nx.toFixed(6)} ${ny.toFixed(6)} ${nz.toFixed(6)}`);
        }
      }

      const hasUv = Boolean(uvAcc);
      const hasNorm = Boolean(normAcc);

      for (let i = 0; i + 2 < tris.length; i += 3) {
        const a = tris[i];
        const b = tris[i + 1];
        const c = tris[i + 2];

        const fmt = (idx) => {
          const vi = vOffset + idx;
          if (hasUv && hasNorm) return `${vi}/${vtOffset + idx}/${vnOffset + idx}`;
          if (hasUv) return `${vi}/${vtOffset + idx}`;
          if (hasNorm) return `${vi}//${vnOffset + idx}`;
          return `${vi}`;
        };

        lines.push(`f ${fmt(a)} ${fmt(b)} ${fmt(c)}`);
      }

      vOffset += vCount;
      if (uvAcc) vtOffset += uvAcc.getCount();
      if (normAcc) vnOffset += normAcc.getCount();
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Decodes a GLB/glTF binary (including Meshopt or Draco) and exports it to binary STL.
 * @param {Uint8Array | ArrayBuffer} input
 * @param {{ dracoDecoder?: unknown, dracoDecoderPath?: string }} [config]
 * @returns {Promise<Uint8Array>}
 */
export async function exportGlbToStl(input, config = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { format } = validateGltfInput(bytes);
  const peek = peekExtensions(bytes, format);
  const needDracoDecoder =
    peek.extensionsUsed.includes('KHR_draco_mesh_compression') ||
    peek.extensionsRequired.includes('KHR_draco_mesh_compression');

  const { io } = await createConfiguredIO({
    dracoDecoder: config.dracoDecoder,
    dracoDecoderPath: config.dracoDecoderPath,
    needDracoDecoder,
  });

  const document =
    format === 'glb'
      ? await io.readBinary(bytes)
      : await io.readJSON({ json: JSON.parse(new TextDecoder('utf-8').decode(bytes)), resources: {} });

  return exportDocumentToStl(document);
}

/**
 * Decodes a GLB/glTF binary (including Meshopt or Draco) and exports it to Wavefront OBJ text.
 * @param {Uint8Array | ArrayBuffer} input
 * @param {{ dracoDecoder?: unknown, dracoDecoderPath?: string }} [config]
 * @returns {Promise<string>}
 */
export async function exportGlbToObj(input, config = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { format } = validateGltfInput(bytes);
  const peek = peekExtensions(bytes, format);
  const needDracoDecoder =
    peek.extensionsUsed.includes('KHR_draco_mesh_compression') ||
    peek.extensionsRequired.includes('KHR_draco_mesh_compression');

  const { io } = await createConfiguredIO({
    dracoDecoder: config.dracoDecoder,
    dracoDecoderPath: config.dracoDecoderPath,
    needDracoDecoder,
  });

  const document =
    format === 'glb'
      ? await io.readBinary(bytes)
      : await io.readJSON({ json: JSON.parse(new TextDecoder('utf-8').decode(bytes)), resources: {} });

  return exportDocumentToObj(document);
}
