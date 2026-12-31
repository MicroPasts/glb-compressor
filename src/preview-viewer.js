/**
 * @module preview-viewer
 * Single-context Three.js WebGL comparison viewport supporting split-curtain,
 * side-by-side, original-only, and compressed-only inspection with raking light,
 * wireframe, camera presets, ResizeObserver, and strict GPU resource disposal.
 * Licensed under MIT.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { sanitizeUrl } from './sanitize.js';

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'bumpMap',
  'alphaMap',
  'lightMap',
  'envMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularIntensityMap',
  'specularColorMap',
  'transmissionMap',
  'thicknessMap',
];

const LINEAR_TMP = new THREE.Color();

/**
 * Computes per-vertex linear RGB colors (`Float32Array` of length `vertexCount * 3`)
 * for a Three.js `BufferGeometry` + source material:
 * 1. Reuses embedded `COLOR_0` (`geometry.attributes.color`) if present.
 * 2. Samples the diffuse/baseColor texture (`material.map`) at `uv` coordinates
 *    (converting sRGB texels to linear RGB and multiplying by `material.color`).
 * 3. Uses non-white `material.color`, or falls back to a smooth spatial XYZ color
 *    gradient across the mesh bounding box so untextured vertices remain distinct.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {THREE.Material | THREE.Material[] | null | undefined} origMaterial
 * @returns {THREE.BufferAttribute | null}
 */
export function extractVertexColors(geometry, origMaterial) {
  const posAttr = geometry?.attributes?.position;
  if (!posAttr || posAttr.count <= 0) return null;

  const existingColor = geometry.attributes.color;
  if (existingColor && existingColor.count === posAttr.count) {
    return existingColor;
  }

  const count = posAttr.count;
  const colors = new Float32Array(count * 3);
  const mat = Array.isArray(origMaterial) ? origMaterial[0] : origMaterial;
  const tint = mat && mat.color && mat.color.isColor ? mat.color : null;
  const tintR = tint ? tint.r : 1;
  const tintG = tint ? tint.g : 1;
  const tintB = tint ? tint.b : 1;

  // 2. Sample albedo texture at UV coordinates when available in browser
  const map = mat?.map;
  const uvAttr = geometry.attributes.uv;
  if (map && map.image && uvAttr && uvAttr.count === count) {
    const sampled = sampleTexturePixels(map.image);
    if (sampled) {
      const { data, width, height } = sampled;
      const flipY = map.flipY !== false;
      const repeatX = map.repeat?.x ?? 1;
      const repeatY = map.repeat?.y ?? 1;
      const offsetX = map.offset?.x ?? 0;
      const offsetY = map.offset?.y ?? 0;
      const wrapS = map.wrapS ?? THREE.RepeatWrapping;
      const wrapT = map.wrapT ?? THREE.RepeatWrapping;

      const wrapCoord = (val, mode) => {
        if (mode === THREE.ClampToEdgeWrapping) {
          return Math.min(1, Math.max(0, val));
        }
        if (mode === THREE.MirroredRepeatWrapping) {
          const floored = Math.floor(val);
          const frac = val - floored;
          return Math.abs(floored) % 2 === 1 ? 1 - frac : frac;
        }
        const frac = val - Math.floor(val);
        return frac < 0 ? frac + 1 : frac;
      };

      for (let i = 0; i < count; i++) {
        const rawU = uvAttr.getX(i) * repeatX + offsetX;
        const rawV = uvAttr.getY(i) * repeatY + offsetY;
        const u = wrapCoord(rawU, wrapS);
        const vWrapped = wrapCoord(rawV, wrapT);
        const v = flipY ? 1 - vWrapped : vWrapped;

        const px = Math.min(width - 1, Math.max(0, Math.round(u * (width - 1))));
        const py = Math.min(height - 1, Math.max(0, Math.round(v * (height - 1))));
        const pIdx = (py * width + px) * 4;

        LINEAR_TMP.setRGB(
          data[pIdx] / 255,
          data[pIdx + 1] / 255,
          data[pIdx + 2] / 255,
          THREE.SRGBColorSpace
        );
        const o = i * 3;
        colors[o] = LINEAR_TMP.r * tintR;
        colors[o + 1] = LINEAR_TMP.g * tintG;
        colors[o + 2] = LINEAR_TMP.b * tintB;
      }

      return new THREE.BufferAttribute(colors, 3);
    }
  }

  // 3a. Solid non-white material tint
  const isDefaultWhite =
    Math.abs(tintR - 1) < 1e-3 && Math.abs(tintG - 1) < 1e-3 && Math.abs(tintB - 1) < 1e-3;
  if (tint && !isDefaultWhite) {
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      colors[o] = tintR;
      colors[o + 1] = tintG;
      colors[o + 2] = tintB;
    }
    return new THREE.BufferAttribute(colors, 3);
  }

  // 3b. Spatial XYZ color gradient fallback for untextured / uncolored geometry
  if (!geometry.boundingBox) {
    geometry.computeBoundingBox();
  }
  const box = geometry.boundingBox;
  const minX = box ? box.min.x : 0;
  const minY = box ? box.min.y : 0;
  const minZ = box ? box.min.z : 0;
  const spanX = box ? Math.max(box.max.x - minX, 1e-6) : 1;
  const spanY = box ? Math.max(box.max.y - minY, 1e-6) : 1;
  const spanZ = box ? Math.max(box.max.z - minZ, 1e-6) : 1;

  for (let i = 0; i < count; i++) {
    const nx = Math.min(1, Math.max(0, (posAttr.getX(i) - minX) / spanX));
    const ny = Math.min(1, Math.max(0, (posAttr.getY(i) - minY) / spanY));
    const nz = Math.min(1, Math.max(0, (posAttr.getZ(i) - minZ) / spanZ));
    LINEAR_TMP.setRGB(
      0.18 + 0.74 * nx,
      0.2 + 0.72 * ny,
      0.22 + 0.7 * nz,
      THREE.SRGBColorSpace
    );
    const o = i * 3;
    colors[o] = LINEAR_TMP.r;
    colors[o + 1] = LINEAR_TMP.g;
    colors[o + 2] = LINEAR_TMP.b;
  }

  return new THREE.BufferAttribute(colors, 3);
}

/**
 * Extracts RGBA pixel data from a loaded texture image (HTMLImageElement,
 * ImageBitmap, HTMLCanvasElement, or OffscreenCanvas), capping to 1024px
 * for fast per-vertex sampling.
 * @param {any} image
 * @returns {{ data: Uint8ClampedArray, width: number, height: number } | null}
 */
function sampleTexturePixels(image) {
  const srcW = image?.width || image?.naturalWidth || 0;
  const srcH = image?.height || image?.naturalHeight || 0;
  if (srcW <= 0 || srcH <= 0) return null;

  // Raw ImageData / DataTexture payload
  if (image.data && (image.data instanceof Uint8ClampedArray || image.data instanceof Uint8Array)) {
    return { data: image.data, width: srcW, height: srcH };
  }

  const maxDim = 1024;
  const scale = Math.max(srcW, srcH) > maxDim ? maxDim / Math.max(srcW, srcH) : 1;
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  try {
    let ctx2d = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      ctx2d = canvas.getContext('2d', { willReadFrequently: true });
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      ctx2d = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!ctx2d) return null;
    ctx2d.drawImage(image, 0, 0, width, height);
    const imgData = ctx2d.getImageData(0, 0, width, height);
    return { data: imgData.data, width, height };
  } catch {
    return null;
  }
}

/**
 * Recursively disposes geometries, materials, and textures on a Three.js subtree.
 * @param {THREE.Object3D | null} root
 */
export function disposeObject3D(root) {
  if (!root) return;
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  root.traverse((obj) => {
    if (obj.geometry) {
      geometries.add(obj.geometry);
    }
    const sources = [];
    if (obj.material) sources.push(obj.material);
    if (obj.userData?._origMaterial) sources.push(obj.userData._origMaterial);

    for (const matOrArr of sources) {
      const mats = Array.isArray(matOrArr) ? matOrArr : [matOrArr];
      for (const mat of mats) {
        if (!mat || mat.userData?._sharedOverride) continue;
        materials.add(mat);
        for (const slot of TEXTURE_SLOTS) {
          const tex = mat[slot];
          if (tex && typeof tex.dispose === 'function') {
            textures.add(tex);
          }
        }
      }
    }
    if (obj.userData?._origMaterial) {
      delete obj.userData._origMaterial;
    }
    if (obj.userData?._vertexPoints) {
      delete obj.userData._vertexPoints;
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}

/**
 * Creates a standardized museum lighting rig inside a scene.
 * @param {THREE.Scene} scene
 */
function createLightingRig(scene) {
  const hemi = new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.05);
  hemi.position.set(0, 10, 0);

  const key = new THREE.DirectionalLight(0xffffff, 1.35);
  key.position.set(4, 7, 5);

  const fill = new THREE.DirectionalLight(0xdbeafe, 0.55);
  fill.position.set(-5, 3, -4);

  // Low-angle raking light for inspecting surface micro-relief and decimation artifacts
  const raking = new THREE.DirectionalLight(0xfff7ed, 0);
  raking.position.set(8, 0.9, 1.5);

  scene.add(hemi, key, fill, raking);
  return { hemi, key, fill, raking };
}

export class PreviewViewer {
  /**
   * @param {HTMLElement} container
   * @param {{
   *   dracoDecoderPath?: string,
   *   background?: string | null,
   *   maxPixelRatio?: number,
   * }} [options]
   */
  constructor(container, options = {}) {
    this.container = container;
    this.options = options;
    this.destroyed = false;

    this.compareMode = 'curtain'; // 'curtain' | 'side-by-side' | 'original' | 'compressed'
    this.curtainRatio = 0.5;
    this.shadingMode = 'pbr'; // 'pbr' | 'clay' | 'normals' | 'vertices'
    this.wireframe = false;
    this.rakingLight = false;
    this.autoRotate = false;

    const pixelRatio = Math.min(window.devicePixelRatio || 1, options.maxPixelRatio || 2);

    this._clayMaterial = new THREE.MeshStandardMaterial({
      color: 0xd6d3d1,
      roughness: 0.68,
      metalness: 0.04,
    });
    this._clayMaterial.userData._sharedOverride = true;

    this._normalMaterial = new THREE.MeshNormalMaterial();
    this._normalMaterial.userData._sharedOverride = true;

    this._vertexPointsMaterial = new THREE.PointsMaterial({
      size: Math.max(3, Math.round(2.5 * pixelRatio)),
      sizeAttenuation: false,
      vertexColors: true,
    });
    this._vertexPointsMaterial.userData._sharedOverride = true;

    this._hiddenMeshMaterial = new THREE.MeshBasicMaterial({ visible: false });
    this._hiddenMeshMaterial.userData._sharedOverride = true;

    this._vertexWireframeMaterial = new THREE.MeshBasicMaterial({
      color: 0x64748b,
      wireframe: true,
      transparent: true,
      opacity: 0.22,
    });
    this._vertexWireframeMaterial.userData._sharedOverride = true;

    this.originalGroup = null;
    this.compressedGroup = null;
    this.boundsCenter = new THREE.Vector3();
    this.boundsRadius = 1;

    this._rafId = 0;
    this._width = Math.max(1, container.clientWidth || 640);
    this._height = Math.max(1, container.clientHeight || 420);

    // Two synchronized scenes rendered through a single WebGL context
    this.originalScene = new THREE.Scene();
    this.compressedScene = new THREE.Scene();
    this.originalLights = createLightingRig(this.originalScene);
    this.compressedLights = createLightingRig(this.compressedScene);

    this.camera = new THREE.PerspectiveCamera(45, this._width / this._height, 0.01, 1000);
    this.camera.position.set(0, 0.7, 2.8);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, options.maxPixelRatio || 2));
    this.renderer.setSize(this._width, this._height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.className = 'glb-comp-canvas';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 1.6;

    // Loader setup
    this.loader = new GLTFLoader();
    this.dracoLoader = null;
    this._configureLoaders(options.dracoDecoderPath);

    // Responsive ResizeObserver
    this._resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => this.resize())
        : null;
    if (this._resizeObserver) {
      this._resizeObserver.observe(container);
    }

    this._animate = this._animate.bind(this);
    this._rafId = requestAnimationFrame(this._animate);
  }

  /**
   * Configures GLTFLoader with Meshopt and optional Draco decoder path.
   * @param {string | undefined} dracoDecoderPath
   */
  _configureLoaders(dracoDecoderPath) {
    MeshoptDecoder.ready.then(() => {
      if (!this.destroyed) {
        this.loader.setMeshoptDecoder(MeshoptDecoder);
      }
    });

    if (dracoDecoderPath) {
      const safePath = sanitizeUrl(dracoDecoderPath, { allowBlob: false, allowRelative: true });
      if (safePath) {
        const normalized = safePath.endsWith('/') ? safePath : `${safePath}/`;
        this.dracoLoader = new DRACOLoader();
        this.dracoLoader.setDecoderPath(normalized);
        this.loader.setDRACOLoader(this.dracoLoader);
      }
    }
  }

  /**
   * Parses a binary GLB/glTF buffer into a Three.js Group.
   * @param {Uint8Array | ArrayBuffer} input
   * @returns {Promise<THREE.Group>}
   */
  async _parseBuffer(input) {
    await MeshoptDecoder.ready;
    this.loader.setMeshoptDecoder(MeshoptDecoder);
    const arrayBuffer =
      input instanceof Uint8Array
        ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
        : input.slice(0);

    return new Promise((resolve, reject) => {
      this.loader.parse(
        arrayBuffer,
        '',
        (gltf) => resolve(gltf.scene),
        (err) => reject(err instanceof Error ? err : new Error(String(err)))
      );
    });
  }

  /**
   * Loads the original (before) model into the viewer and frames the camera.
   * @param {Uint8Array | ArrayBuffer} bytes
   */
  async loadOriginal(bytes) {
    if (this.destroyed) return;
    const group = await this._parseBuffer(bytes);
    if (this.destroyed) {
      disposeObject3D(group);
      return;
    }

    this.clearOriginal();
    this.originalGroup = group;
    this._applyShadingToGroup(this.originalGroup);
    this.originalScene.add(this.originalGroup);
    this.fitCameraToModel();
  }

  /**
   * Loads the compressed (after) model into the comparison scene.
   * @param {Uint8Array | ArrayBuffer} bytes
   */
  async loadCompressed(bytes) {
    if (this.destroyed) return;
    const group = await this._parseBuffer(bytes);
    if (this.destroyed) {
      disposeObject3D(group);
      return;
    }

    this.clearCompressed();
    this.compressedGroup = group;
    this._applyShadingToGroup(this.compressedGroup);
    this.compressedScene.add(this.compressedGroup);
    if (!this.originalGroup) {
      this.fitCameraToModel();
    }
  }

  clearOriginal() {
    if (this.originalGroup) {
      this.originalScene.remove(this.originalGroup);
      disposeObject3D(this.originalGroup);
      this.originalGroup = null;
    }
  }

  clearCompressed() {
    if (this.compressedGroup) {
      this.compressedScene.remove(this.compressedGroup);
      disposeObject3D(this.compressedGroup);
      this.compressedGroup = null;
    }
  }

  clearAll() {
    this.clearOriginal();
    this.clearCompressed();
  }

  /**
   * Fits camera & OrbitControls target to the bounding sphere of the active model.
   */
  fitCameraToModel() {
    const targetGroup = this.originalGroup || this.compressedGroup;
    if (!targetGroup) return;

    const box = new THREE.Box3().setFromObject(targetGroup);
    if (box.isEmpty()) return;

    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);

    this.boundsCenter.copy(sphere.center);
    this.boundsRadius = Math.max(sphere.radius, 0.001);

    this.setCameraPreset('front');
  }

  /**
   * Moves the camera to a standard orthographic-style inspection angle.
   * @param {'front' | 'top' | 'side' | 'reset'} preset
   */
  setCameraPreset(preset) {
    const r = this.boundsRadius;
    const c = this.boundsCenter;
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = (r / Math.sin(fovRad / 2)) * 1.15;

    this.camera.near = Math.max(0.001, dist / 200);
    this.camera.far = Math.max(100, dist * 20);
    this.camera.updateProjectionMatrix();

    if (preset === 'top') {
      this.camera.position.set(c.x, c.y + dist, c.z + 0.001 * r);
    } else if (preset === 'side') {
      this.camera.position.set(c.x + dist, c.y + dist * 0.12, c.z);
    } else {
      // 'front' or 'reset'
      this.camera.position.set(c.x, c.y + dist * 0.16, c.z + dist);
    }

    this.controls.target.copy(c);
    this.controls.minDistance = r * 0.25;
    this.controls.maxDistance = r * 12;
    this.controls.update();
  }

  /**
   * @param {'curtain' | 'side-by-side' | 'original' | 'compressed'} mode
   */
  setCompareMode(mode) {
    this.compareMode = mode;
  }

  /**
   * @param {number} ratio 0..1 horizontal split ratio
   */
  setCurtainRatio(ratio) {
    this.curtainRatio = Math.min(0.98, Math.max(0.02, Number(ratio) || 0.5));
  }

  /**
   * Switches surface shading inspection mode (`'pbr'` | `'clay'` | `'normals'` | `'vertices'`).
   * @param {'pbr' | 'clay' | 'normals' | 'vertices'} mode
   */
  setShadingMode(mode) {
    if (mode !== 'pbr' && mode !== 'clay' && mode !== 'normals' && mode !== 'vertices') return;
    this.shadingMode = mode;
    this._applyShadingToGroup(this.originalGroup);
    this._applyShadingToGroup(this.compressedGroup);
  }

  /**
   * @param {boolean} enabled
   */
  setWireframe(enabled) {
    this.wireframe = Boolean(enabled);
    this._clayMaterial.wireframe = this.wireframe;
    this._normalMaterial.wireframe = this.wireframe;
    this._applyShadingToGroup(this.originalGroup);
    this._applyShadingToGroup(this.compressedGroup);
  }

  /**
   * Lazily builds and caches a child `THREE.Points` colored-vertex cloud on a mesh.
   * @param {THREE.Mesh} mesh
   * @returns {THREE.Points | null}
   */
  _getOrCreateVertexPoints(mesh) {
    if (mesh.userData._vertexPoints) {
      return mesh.userData._vertexPoints;
    }
    const posAttr = mesh.geometry?.attributes?.position;
    if (!posAttr || posAttr.count <= 0) return null;

    const colorAttr = extractVertexColors(mesh.geometry, mesh.userData._origMaterial || mesh.material);
    if (!colorAttr) return null;

    const pointsGeo = new THREE.BufferGeometry();
    pointsGeo.setAttribute('position', posAttr);
    pointsGeo.setAttribute('color', colorAttr);
    if (mesh.geometry.boundingSphere) {
      pointsGeo.boundingSphere = mesh.geometry.boundingSphere.clone();
    }

    const points = new THREE.Points(pointsGeo, this._vertexPointsMaterial);
    points.userData._vertexOverlay = true;
    points.frustumCulled = mesh.frustumCulled;
    mesh.add(points);
    mesh.userData._vertexPoints = points;
    return points;
  }

  _applyShadingToGroup(group) {
    if (!group) return;
    const meshes = [];
    group.traverse((obj) => {
      if (obj.isMesh && obj.material && !obj.userData?._vertexOverlay) {
        meshes.push(obj);
      }
    });

    for (const obj of meshes) {
      if (!obj.userData._origMaterial) {
        obj.userData._origMaterial = obj.material;
      }

      if (this.shadingMode === 'vertices') {
        const points = this._getOrCreateVertexPoints(obj);
        if (points) points.visible = true;
        obj.material = this.wireframe ? this._vertexWireframeMaterial : this._hiddenMeshMaterial;
        continue;
      }

      if (obj.userData._vertexPoints) {
        obj.userData._vertexPoints.visible = false;
      }

      if (this.shadingMode === 'clay') {
        this._clayMaterial.wireframe = this.wireframe;
        obj.material = this._clayMaterial;
      } else if (this.shadingMode === 'normals') {
        this._normalMaterial.wireframe = this.wireframe;
        obj.material = this._normalMaterial;
      } else {
        obj.material = obj.userData._origMaterial;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (mat && 'wireframe' in mat) {
            mat.wireframe = this.wireframe;
          }
        }
      }
    }
  }

  /**
   * Toggles raking light mode for inspecting surface micro-topography.
   * @param {boolean} enabled
   */
  setRakingLight(enabled) {
    this.rakingLight = Boolean(enabled);
    for (const rig of [this.originalLights, this.compressedLights]) {
      if (this.rakingLight) {
        rig.hemi.intensity = 0.18;
        rig.key.intensity = 0.12;
        rig.fill.intensity = 0.08;
        rig.raking.intensity = 2.6;
      } else {
        rig.hemi.intensity = 1.05;
        rig.key.intensity = 1.35;
        rig.fill.intensity = 0.55;
        rig.raking.intensity = 0;
      }
    }
  }

  /**
   * @param {boolean} enabled
   */
  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
    this.controls.autoRotate = this.autoRotate;
  }

  resize() {
    if (this.destroyed) return;
    const width = Math.max(1, this.container.clientWidth || 1);
    const height = Math.max(1, this.container.clientHeight || 1);
    if (width === this._width && height === this._height) return;
    this._width = width;
    this._height = height;
    this.renderer.setSize(width, height, false);
  }

  _animate() {
    if (this.destroyed) return;
    this._rafId = requestAnimationFrame(this._animate);
    this.controls.update();
    this._renderFrame();
  }

  _renderFrame() {
    const w = this._width;
    const h = this._height;
    if (w <= 0 || h <= 0) return;

    const hasBoth = Boolean(this.originalGroup && this.compressedGroup);

    if (!hasBoth || this.compareMode === 'original' || this.compareMode === 'compressed') {
      const activeScene =
        this.compareMode === 'compressed' && this.compressedGroup
          ? this.compressedScene
          : this.originalGroup
            ? this.originalScene
            : this.compressedScene;

      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, w, h);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.render(activeScene, this.camera);
      return;
    }

    if (this.compareMode === 'side-by-side') {
      const halfW = Math.floor(w / 2);
      this.renderer.setScissorTest(true);
      this.camera.aspect = Math.max(1, halfW) / h;
      this.camera.updateProjectionMatrix();

      // Left: Original
      this.renderer.setViewport(0, 0, halfW, h);
      this.renderer.setScissor(0, 0, halfW, h);
      this.renderer.render(this.originalScene, this.camera);

      // Right: Compressed
      const rightW = w - halfW;
      this.renderer.setViewport(halfW, 0, rightW, h);
      this.renderer.setScissor(halfW, 0, rightW, h);
      this.renderer.render(this.compressedScene, this.camera);
      return;
    }

    // Default: 'curtain' (pixel-aligned split-screen)
    const splitX = Math.round(w * this.curtainRatio);
    this.renderer.setScissorTest(true);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setViewport(0, 0, w, h);

    // Left of curtain: Original
    this.renderer.setScissor(0, 0, splitX, h);
    this.renderer.render(this.originalScene, this.camera);

    // Right of curtain: Compressed
    this.renderer.setScissor(splitX, 0, w - splitX, h);
    this.renderer.render(this.compressedScene, this.camera);
  }

  /**
   * Releases all GPU buffers, textures, observers, and the WebGL context.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    this.clearAll();
    this._clayMaterial.dispose();
    this._normalMaterial.dispose();
    this._vertexPointsMaterial.dispose();
    this._hiddenMeshMaterial.dispose();
    this._vertexWireframeMaterial.dispose();
    this.controls.dispose();
    if (this.dracoLoader) {
      this.dracoLoader.dispose();
      this.dracoLoader = null;
    }

    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) {
      this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
    }
  }
}
