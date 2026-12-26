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
    this.shadingMode = 'pbr'; // 'pbr' | 'clay' | 'normals'
    this.wireframe = false;
    this.rakingLight = false;
    this.autoRotate = false;

    this._clayMaterial = new THREE.MeshStandardMaterial({
      color: 0xd6d3d1,
      roughness: 0.68,
      metalness: 0.04,
    });
    this._clayMaterial.userData._sharedOverride = true;

    this._normalMaterial = new THREE.MeshNormalMaterial();
    this._normalMaterial.userData._sharedOverride = true;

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
   * Switches surface shading inspection mode (`'pbr'` | `'clay'` | `'normals'`).
   * @param {'pbr' | 'clay' | 'normals'} mode
   */
  setShadingMode(mode) {
    if (mode !== 'pbr' && mode !== 'clay' && mode !== 'normals') return;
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

  _applyShadingToGroup(group) {
    if (!group) return;
    group.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      if (!obj.userData._origMaterial) {
        obj.userData._origMaterial = obj.material;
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
    });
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
