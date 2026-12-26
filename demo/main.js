import { Document, WebIO } from '@gltf-transform/core';
import { GlbCompressor } from '../src/index.js';

const mountEl = document.getElementById('compressor-app');
const sampleBtn = document.getElementById('load-sample-btn');

const compressor = new GlbCompressor(mountEl, {
  preset: 'balanced',
  theme: 'light',
  locale: 'auto',
  autoCompress: true,
  useWorker: true,
  dracoDecoderPath: './draco/',
  dracoEncoderPath: './draco/',
});

/**
 * Generates a realistic, high-poly textured terracotta amphora `.glb` in-memory
 * (with embedded museum paradata in `extras`) so users can test the full
 * inspect → compress → split-curtain → raking-light → download flow immediately.
 */
async function buildSampleAmphoraGlb() {
  const doc = new Document();
  const buffer = doc.createBuffer();

  // Lathe profile for a classical terracotta vessel
  const radialSegs = 96;
  const heightSegs = 64;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let y = 0; y <= heightSegs; y++) {
    const v = y / heightSegs;
    const height = (v - 0.5) * 2.2;
    // Classical amphora silhouette with fluted surface relief
    let radius =
      0.24 +
      0.38 * Math.sin(v * Math.PI * 0.92) +
      0.14 * Math.sin(v * Math.PI * 2.4 - 0.4) * (1 - v * 0.35);
    if (v > 0.88) radius += (v - 0.88) * 0.65; // flared rim
    if (v < 0.06) radius = 0.24 * (v / 0.06) + 0.08; // foot ring

    for (let x = 0; x <= radialSegs; x++) {
      const u = x / radialSegs;
      const theta = u * Math.PI * 2;
      // Subtle photogrammetry-like surface relief & wheel-thrown ridges
      const relief =
        0.006 * Math.sin(v * 90) +
        0.005 * Math.cos(theta * 24) * Math.sin(v * Math.PI);
      const r = Math.max(0.02, radius + relief);

      const px = Math.cos(theta) * r;
      const pz = Math.sin(theta) * r;
      positions.push(px, height, pz);

      const nx = Math.cos(theta);
      const nz = Math.sin(theta);
      normals.push(nx, 0.12 * Math.cos(v * Math.PI), nz);
      uvs.push(u, v);
    }
  }

  for (let y = 0; y < heightSegs; y++) {
    for (let x = 0; x < radialSegs; x++) {
      const a = y * (radialSegs + 1) + x;
      const b = a + radialSegs + 1;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, b, d, b, c, d);
    }
  }

  // Generate a 1024x1024 procedural terracotta patina texture (PNG)
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 1024);
  grad.addColorStop(0, '#9a4f34');
  grad.addColorStop(0.45, '#b86845');
  grad.addColorStop(0.75, '#8f472d');
  grad.addColorStop(1, '#5d3224');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 1024);

  // Decorative bands and mineral speckles
  ctx.fillStyle = 'rgba(42, 24, 18, 0.42)';
  ctx.fillRect(0, 260, 1024, 34);
  ctx.fillRect(0, 310, 1024, 14);
  ctx.fillRect(0, 680, 1024, 24);
  for (let i = 0; i < 4000; i++) {
    const sx = (i * 197) % 1024;
    const sy = (i * 353) % 1024;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(235, 200, 165, 0.14)' : 'rgba(35, 20, 15, 0.12)';
    ctx.fillRect(sx, sy, 3, 2);
  }

  const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());

  const texture = doc
    .createTexture('terracotta_albedo')
    .setImage(pngBytes)
    .setMimeType('image/png');

  const material = doc
    .createMaterial('TerracottaPatina')
    .setBaseColorTexture(texture)
    .setRoughnessFactor(0.78)
    .setMetallicFactor(0.02);

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))
    .setMaterial(material);

  const mesh = doc.createMesh('AmphoraBody').addPrimitive(prim);
  const node = doc.createNode('AmphoraNode').setMesh(mesh);
  const scene = doc.createScene('HeritageScan').addChild(node);
  doc.getRoot().setDefaultScene(scene).setExtras({
    accessionNumber: 'MP-DEMO-0042',
    captureMethod: 'Photogrammetry (synthetic demo scan)',
    institution: 'MicroPasts Demo Archive',
  });

  const io = new WebIO();
  const glbBytes = await io.writeBinary(doc);
  return new File([glbBytes], 'roman_amphora_scan.glb', { type: 'model/gltf-binary' });
}

sampleBtn?.addEventListener('click', async () => {
  sampleBtn.disabled = true;
  const orig = sampleBtn.textContent;
  sampleBtn.textContent = 'Generating Sample GLB...';
  try {
    const sampleFile = await buildSampleAmphoraGlb();
    await compressor.compressFile(sampleFile);
  } finally {
    sampleBtn.disabled = false;
    sampleBtn.textContent = orig;
  }
});

// Clean up if hot-reloaded
if (import.meta.hot) {
  import.meta.hot.dispose(() => compressor.destroy());
}
