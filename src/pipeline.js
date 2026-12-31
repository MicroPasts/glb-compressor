/**
 * @module pipeline
 * Client-side GLB/glTF inspection, compression, photogrammetry cleanup,
 * texture slot breakdown, target budget solver, and delta reporting engine.
 * Powered by @gltf-transform/core, @gltf-transform/extensions, @gltf-transform/functions,
 * and meshoptimizer.
 * Licensed under MIT.
 */

import { WebIO, getBounds } from '@gltf-transform/core';
import {
  ALL_EXTENSIONS,
  EXTTextureWebP,
  KHRMaterialsIOR,
  KHRMaterialsPBRSpecularGlossiness,
  KHRMaterialsSpecular,
  KHRTextureBasisu,
} from '@gltf-transform/extensions';
import {
  dedup,
  draco,
  meshopt,
  metalRough,
  prune,
  quantize,
  simplify,
  weld,
} from '@gltf-transform/functions';
import {
  MeshoptDecoder,
  MeshoptEncoder,
  MeshoptSimplifier,
} from 'meshoptimizer';
import { sanitizeUrl } from './sanitize.js';

export const GLB_MAGIC = 0x46546c67; // 'glTF' little-endian
export const GLB_VERSION_2 = 2;
export const GLB_CHUNK_JSON = 0x4e4f534a; // 'JSON'

export const PACKAGE_GENERATOR = '@micropasts/glb-compressor 0.2.0';

/**
 * Built-in compression presets tailored for cultural heritage & photogrammetry workflows.
 */
export const COMPRESSION_PRESETS = Object.freeze({
  archival: Object.freeze({
    preset: 'archival',
    label: 'Archival',
    description: 'Universal glTF 2.0 (zero required extensions), lossless geometry cleanup, high-res textures, and full paradata.',
    geometryCodec: 'none',
    dracoQuantizePosition: 14,
    dracoQuantizeNormal: 10,
    dracoQuantizeTexcoord: 12,
    weld: true,
    quantize: false,
    simplifyRatio: 1,
    simplifyError: 0.0005,
    textureMaxSize: 4096,
    normalTextureMaxSize: 0,
    textureFormat: 'keep',
    textureQuality: 0.92,
    preserveExtras: true,
    generateNormals: true,
    convertSpecGloss: true,
    centerToOrigin: false,
    placeOnFloor: false,
    normalizeScale: false,
    targetMaxBytes: 0,
    targetMaxTriangles: 0,
  }),
  balanced: Object.freeze({
    preset: 'balanced',
    label: 'Balanced (Universal)',
    description: 'Universal glTF 2.0 compatible with all viewers (Quick Look, Windows 3D, Blender, Web) + 2K JPEG textures.',
    geometryCodec: 'none',
    dracoQuantizePosition: 14,
    dracoQuantizeNormal: 10,
    dracoQuantizeTexcoord: 12,
    weld: true,
    quantize: false,
    simplifyRatio: 1,
    simplifyError: 0.001,
    textureMaxSize: 2048,
    normalTextureMaxSize: 0,
    textureFormat: 'jpeg',
    textureQuality: 0.85,
    preserveExtras: true,
    generateNormals: true,
    convertSpecGloss: true,
    centerToOrigin: false,
    placeOnFloor: false,
    normalizeScale: false,
    targetMaxBytes: 0,
    targetMaxTriangles: 0,
  }),
  'web-fast': Object.freeze({
    preset: 'web-fast',
    label: 'Web Fast',
    description: 'Smallest web size: Draco compression, 75% mesh simplification, and 1K WebP textures (EXT_texture_webp).',
    geometryCodec: 'draco',
    dracoQuantizePosition: 12,
    dracoQuantizeNormal: 8,
    dracoQuantizeTexcoord: 10,
    weld: true,
    quantize: true,
    simplifyRatio: 0.75,
    simplifyError: 0.005,
    textureMaxSize: 1024,
    normalTextureMaxSize: 1024,
    textureFormat: 'webp',
    textureQuality: 0.78,
    preserveExtras: false,
    generateNormals: true,
    convertSpecGloss: true,
    centerToOrigin: false,
    placeOnFloor: false,
    normalizeScale: false,
    targetMaxBytes: 0,
    targetMaxTriangles: 0,
  }),
});

export const DEFAULT_COMPRESSION_OPTIONS = Object.freeze({
  ...COMPRESSION_PRESETS.balanced,
});

const VALID_CODECS = new Set(['none', 'draco', 'meshopt']);
const VALID_TEXTURE_FORMATS = new Set(['keep', 'webp', 'jpeg', 'png', 'ktx2']);
const VALID_TEXTURE_SIZES = new Set([0, 512, 1024, 2048, 4096]);

/**
 * Error class for structured, user-displayable pipeline errors.
 */
export class GlbPipelineError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown} [cause]
   */
  constructor(code, message, cause) {
    super(message);
    this.name = 'GlbPipelineError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * Clamp a numeric value within [min, max].
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/**
 * Returns the option object for a named preset, defaulting to `balanced`.
 * @param {string} presetName
 */
export function getPresetOptions(presetName) {
  if (presetName && Object.prototype.hasOwnProperty.call(COMPRESSION_PRESETS, presetName)) {
    return { ...COMPRESSION_PRESETS[presetName] };
  }
  return { ...DEFAULT_COMPRESSION_OPTIONS };
}

/**
 * Normalizes and validates compression options, merging over the selected preset.
 * @param {Record<string, unknown>} [rawOptions]
 */
export function normalizeCompressionOptions(rawOptions = {}) {
  const input = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
  const presetKey =
    typeof input.preset === 'string' &&
    (input.preset === 'custom' || Object.prototype.hasOwnProperty.call(COMPRESSION_PRESETS, input.preset))
      ? input.preset
      : 'balanced';

  const base =
    presetKey === 'custom'
      ? { ...DEFAULT_COMPRESSION_OPTIONS, preset: 'custom' }
      : { ...COMPRESSION_PRESETS[presetKey] };

  const geometryCodec = VALID_CODECS.has(input.geometryCodec)
    ? input.geometryCodec
    : base.geometryCodec;

  const textureFormat = VALID_TEXTURE_FORMATS.has(input.textureFormat)
    ? input.textureFormat
    : base.textureFormat;

  const rawMaxSize = input.textureMaxSize !== undefined ? Number(input.textureMaxSize) : base.textureMaxSize;
  const textureMaxSize = VALID_TEXTURE_SIZES.has(rawMaxSize)
    ? rawMaxSize
    : rawMaxSize > 0
      ? Math.round(clampNumber(rawMaxSize, 64, 8192, base.textureMaxSize))
      : 0;

  const rawNormalMaxSize =
    input.normalTextureMaxSize !== undefined
      ? Number(input.normalTextureMaxSize)
      : base.normalTextureMaxSize;
  const normalTextureMaxSize = VALID_TEXTURE_SIZES.has(rawNormalMaxSize)
    ? rawNormalMaxSize
    : rawNormalMaxSize > 0
      ? Math.round(clampNumber(rawNormalMaxSize, 64, 8192, 0))
      : 0;

  const rawTargetBytes =
    input.targetMaxBytes !== undefined ? Number(input.targetMaxBytes) : base.targetMaxBytes;
  const targetMaxBytes =
    Number.isFinite(rawTargetBytes) && rawTargetBytes > 0 ? Math.round(rawTargetBytes) : 0;

  const rawTargetTris =
    input.targetMaxTriangles !== undefined
      ? Number(input.targetMaxTriangles)
      : base.targetMaxTriangles;
  const targetMaxTriangles =
    Number.isFinite(rawTargetTris) && rawTargetTris > 0 ? Math.round(rawTargetTris) : 0;

  return {
    preset: presetKey,
    geometryCodec,
    dracoQuantizePosition: Math.round(
      clampNumber(input.dracoQuantizePosition, 8, 16, base.dracoQuantizePosition)
    ),
    dracoQuantizeNormal: Math.round(
      clampNumber(input.dracoQuantizeNormal, 6, 16, base.dracoQuantizeNormal)
    ),
    dracoQuantizeTexcoord: Math.round(
      clampNumber(input.dracoQuantizeTexcoord, 8, 16, base.dracoQuantizeTexcoord)
    ),
    weld: input.weld !== undefined ? Boolean(input.weld) : base.weld,
    quantize: input.quantize !== undefined ? Boolean(input.quantize) : base.quantize,
    simplifyRatio: clampNumber(input.simplifyRatio, 0.05, 1, base.simplifyRatio),
    simplifyError: clampNumber(input.simplifyError, 0.0001, 0.1, base.simplifyError),
    textureMaxSize,
    normalTextureMaxSize,
    textureFormat,
    textureQuality: clampNumber(input.textureQuality, 0.1, 1, base.textureQuality),
    preserveExtras:
      input.preserveExtras !== undefined ? Boolean(input.preserveExtras) : base.preserveExtras,
    generateNormals:
      input.generateNormals !== undefined ? Boolean(input.generateNormals) : base.generateNormals,
    convertSpecGloss:
      input.convertSpecGloss !== undefined
        ? Boolean(input.convertSpecGloss)
        : base.convertSpecGloss,
    centerToOrigin:
      input.centerToOrigin !== undefined ? Boolean(input.centerToOrigin) : base.centerToOrigin,
    placeOnFloor:
      input.placeOnFloor !== undefined ? Boolean(input.placeOnFloor) : base.placeOnFloor,
    normalizeScale:
      input.normalizeScale !== undefined ? Boolean(input.normalizeScale) : base.normalizeScale,
    targetMaxBytes,
    targetMaxTriangles,
  };
}

/**
 * Validates a binary buffer's GLB v2 header or detects JSON `.gltf` payloads.
 * Throws a structured `GlbPipelineError` on invalid or truncated inputs.
 *
 * @param {Uint8Array} bytes
 * @param {string} [filename='']
 * @returns {{ format: 'glb' | 'gltf', byteLength: number }}
 */
export function validateGltfInput(bytes, filename = '') {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new GlbPipelineError('EMPTY_INPUT', 'The provided file is empty.');
  }

  if (bytes.byteLength >= 12) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    if (magic === GLB_MAGIC) {
      const version = view.getUint32(4, true);
      if (version !== GLB_VERSION_2) {
        throw new GlbPipelineError(
          'UNSUPPORTED_GLB_VERSION',
          `Unsupported GLB version (${version}). Only glTF 2.0 (.glb) is supported.`
        );
      }
      const declaredLength = view.getUint32(8, true);
      if (declaredLength < 20 || declaredLength > bytes.byteLength) {
        throw new GlbPipelineError(
          'TRUNCATED_GLB',
          `Corrupted or truncated GLB binary (header declares ${declaredLength} bytes, received ${bytes.byteLength} bytes).`
        );
      }
      if (bytes.byteLength < 20) {
        throw new GlbPipelineError('TRUNCATED_GLB', 'GLB file is missing its JSON chunk header.');
      }
      const chunk0Length = view.getUint32(12, true);
      const chunk0Type = view.getUint32(16, true);
      if (chunk0Type !== GLB_CHUNK_JSON || 20 + chunk0Length > bytes.byteLength) {
        throw new GlbPipelineError(
          'CORRUPTED_GLB_CHUNK',
          'GLB file has an invalid or truncated JSON chunk.'
        );
      }
      return { format: 'glb', byteLength: bytes.byteLength };
    }
  }

  const firstNonWs = bytes.find((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
  if (firstNonWs === 0x7b /* '{' */) {
    try {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && parsed.asset && typeof parsed.asset.version === 'string') {
        return { format: 'gltf', byteLength: bytes.byteLength };
      }
    } catch {
      // Fall through to invalid binary error
    }
  }

  const label = filename ? `"${filename}"` : 'The selected file';
  throw new GlbPipelineError(
    'INVALID_GLB',
    `${label} is not a valid glTF 2.0 / GLB file (missing "glTF" binary header).`
  );
}

/**
 * Throws an AbortError if the provided AbortSignal has been aborted.
 * @param {AbortSignal | undefined} signal
 */
function checkAbort(signal) {
  if (signal?.aborted) {
    throw new DOMException('Compression aborted', 'AbortError');
  }
}

// Cache loaded Draco WASM modules per base path
const dracoModuleCache = new Map();

/**
 * Resolves Vite-bundled lazy Draco JS/WASM URLs relative to this module so
 * Draco encoding/decoding works out of the box even without a custom
 * `dracoEncoderPath` / `dracoDecoderPath`. Returns `null` in UMD/non-ESM builds
 * where `import.meta.url` is unavailable.
 *
 * @param {'decoder' | 'encoder'} kind
 * @returns {{ scriptUrl: string, wasmUrl: string } | null}
 */
function getBundledDracoUrls(kind) {
  try {
    if (!import.meta?.url) return null;
    if (kind === 'encoder') {
      return {
        scriptUrl: new URL('./draco/draco_encoder.js', import.meta.url).href,
        wasmUrl: new URL('./draco/draco_encoder.wasm', import.meta.url).href,
      };
    }
    return {
      scriptUrl: new URL('./draco/draco_decoder.js', import.meta.url).href,
      wasmUrl: new URL('./draco/draco_decoder.wasm', import.meta.url).href,
    };
  } catch {
    return null;
  }
}

/**
 * Checks whether a byte buffer starts with the 4-byte WebAssembly binary magic (`\0asm`).
 * Guards against dev servers / SPA hosts that return an HTML 404 page with HTTP 200.
 * @param {Uint8Array} bytes
 */
function isValidWasmBinary(bytes) {
  return (
    bytes instanceof Uint8Array &&
    bytes.byteLength >= 8 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}

/**
 * Instantiates an Emscripten Draco factory (either Promise-returning or legacy
 * `onModuleLoaded`/self-thenable) without triggering an infinite Promise microtask
 * loop when `Module.then` resolves to `Module` itself.
 *
 * @param {Function} factory
 * @param {string} locateBase
 * @param {Uint8Array | null} wasmBinary
 * @param {string | null} wasmUrl
 * @param {'decoder' | 'encoder'} kind
 * @returns {Promise<any>}
 */
function instantiateDracoFactory(factory, locateBase, wasmBinary, wasmUrl, kind) {
  const requiredExport = kind === 'encoder' ? 'ExpertEncoder' : 'Decoder';

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Timed out initializing Draco WASM module.'));
      }
    }, 15000);

    const finish = (mod) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (mod && typeof mod === 'object' && 'then' in mod) {
        try {
          delete mod.then;
        } catch {
          // ignore if non-configurable
        }
      }
      resolve(mod);
    };

    try {
      const moduleOpts = {
        locateFile: (file) =>
          file.endsWith('.wasm') && wasmUrl ? wasmUrl : `${locateBase}${file}`,
        onModuleLoaded: (mod) => finish(mod),
      };
      if (wasmBinary) {
        moduleOpts.wasmBinary = wasmBinary;
      }
      const result = factory(moduleOpts);

      if (result && typeof result.then === 'function') {
        result.then(
          (mod) => finish(mod || result),
          (err) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(err);
            }
          }
        );
      } else if (result && typeof result[requiredExport] === 'function') {
        // Only settle synchronously if the Emscripten exports are already bound;
        // otherwise wait for `onModuleLoaded` after async WASM instantiation.
        finish(result);
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

/**
 * Evaluates a fetched Draco UMD/global script inside a module Web Worker without
 * requiring `'unsafe-eval'` CSP when `blob:` dynamic `import()` is allowed,
 * falling back to `new Function` otherwise.
 *
 * @param {string} code
 * @param {string} factoryName
 * @returns {Promise<Function | null>}
 */
async function evaluateDracoScriptInWorker(code, factoryName) {
  if (typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function') {
    const esmSource = `${code}\nexport default (typeof ${factoryName} === 'function' ? ${factoryName} : globalThis.${factoryName});`;
    const blobUrl = URL.createObjectURL(new Blob([esmSource], { type: 'text/javascript' }));
    try {
      const ns = await import(/* @vite-ignore */ blobUrl);
      if (typeof ns?.default === 'function') {
        return ns.default;
      }
    } catch {
      // Fall through to Function evaluator if blob: dynamic import is disallowed
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  const runner = new Function(
    'self',
    `${code}; return typeof ${factoryName} === 'function' ? ${factoryName} : self.${factoryName};`
  );
  const factory = runner(globalThis);
  return typeof factory === 'function' ? factory : null;
}

/**
 * Decodes a Vite-inlined `data:...;base64,...` URL into raw bytes without
 * depending on `fetch('data:...')` or CSP `connect-src`.
 * @param {string} dataUrl
 * @returns {Uint8Array | null}
 */
function decodeBase64DataUrl(dataUrl) {
  const marker = ';base64,';
  const idx = dataUrl.indexOf(marker);
  if (idx === -1 || typeof atob !== 'function') return null;
  const bin = atob(dataUrl.slice(idx + marker.length));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Loads a Draco decoder or encoder from explicit script + WASM URLs.
 * Works in both main-thread DOM and module Web Worker environments.
 *
 * @param {{ scriptUrl: string, wasmUrl: string, locateBase?: string, kind: 'decoder' | 'encoder', trustedBundled?: boolean }} params
 * @returns {Promise<{ module: unknown | null, error: string | null }>}
 */
async function loadDracoModuleFromUrls({
  scriptUrl,
  wasmUrl,
  locateBase,
  kind,
  trustedBundled = false,
}) {
  if (!scriptUrl) {
    return { module: null, error: 'Missing Draco script URL.' };
  }

  const isTrustedScriptData = trustedBundled && scriptUrl.startsWith('data:');
  const isTrustedWasmData = trustedBundled && Boolean(wasmUrl && wasmUrl.startsWith('data:'));

  if (!isTrustedScriptData && typeof globalThis.fetch !== 'function') {
    return { module: null, error: 'Fetch API unavailable.' };
  }

  const safeScript = isTrustedScriptData
    ? scriptUrl
    : sanitizeUrl(scriptUrl, { allowBlob: false, allowRelative: true });
  const safeWasm = isTrustedWasmData
    ? wasmUrl
    : wasmUrl
      ? sanitizeUrl(wasmUrl, { allowBlob: false, allowRelative: true })
      : null;
  if (!safeScript) {
    return { module: null, error: `Blocked or unsupported Draco script URL "${scriptUrl}".` };
  }

  const resolvedBase =
    locateBase ||
    (isTrustedScriptData ? '' : safeScript.slice(0, safeScript.lastIndexOf('/') + 1));
  const cacheKey = `${kind}:${isTrustedScriptData ? 'bundled-data' : safeScript}:${isTrustedWasmData ? 'bundled-wasm' : safeWasm || ''}`;
  if (dracoModuleCache.has(cacheKey)) {
    return dracoModuleCache.get(cacheKey);
  }

  const factoryName = kind === 'decoder' ? 'DracoDecoderModule' : 'DracoEncoderModule';

  const promise = (async () => {
    let wasmBinary = null;
    if (safeWasm) {
      try {
        if (isTrustedWasmData) {
          const rawBytes = decodeBase64DataUrl(safeWasm);
          if (rawBytes && isValidWasmBinary(rawBytes)) {
            wasmBinary = rawBytes;
          }
        } else {
          const wasmRes = await fetch(safeWasm);
          if (wasmRes.ok) {
            const rawBytes = new Uint8Array(await wasmRes.arrayBuffer());
            if (isValidWasmBinary(rawBytes)) {
              wasmBinary = rawBytes;
            }
          }
        }
      } catch {
        // Optional: pure-JS Draco builds do not need a separate .wasm file
      }
    }

    if (typeof globalThis[factoryName] === 'function') {
      const mod = await instantiateDracoFactory(
        globalThis[factoryName],
        resolvedBase,
        wasmBinary,
        isTrustedWasmData ? null : safeWasm,
        kind
      );
      return { module: mod, error: null };
    }

    if (isTrustedScriptData) {
      const rawBytes = decodeBase64DataUrl(safeScript);
      if (!rawBytes) {
        throw new Error('Failed to decode bundled Draco script data URL.');
      }
      const code = new TextDecoder('utf-8').decode(rawBytes);
      const factory = await evaluateDracoScriptInWorker(code, factoryName);
      if (typeof factory === 'function') {
        globalThis[factoryName] = factory;
      }
    } else if (typeof document !== 'undefined') {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = safeScript;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`Failed to load ${safeScript}`));
        document.head.appendChild(script);
      });
    } else {
      const res = await fetch(safeScript);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${safeScript}`);
      const contentType = res.headers?.get?.('content-type') || '';
      const code = await res.text();
      if (contentType.includes('text/html') || /^\s*</.test(code)) {
        throw new Error(`Received HTML instead of JavaScript from ${safeScript}`);
      }
      const factory = await evaluateDracoScriptInWorker(code, factoryName);
      if (typeof factory === 'function') {
        globalThis[factoryName] = factory;
      }
    }

    if (typeof globalThis[factoryName] !== 'function') {
      throw new Error(`Loaded ${isTrustedScriptData ? 'bundled Draco script' : safeScript} but ${factoryName} was not defined.`);
    }

    const mod = await instantiateDracoFactory(
      globalThis[factoryName],
      resolvedBase,
      wasmBinary,
      isTrustedWasmData ? null : safeWasm,
      kind
    );
    return { module: mod, error: null };
  })().catch((err) => {
    dracoModuleCache.delete(cacheKey);
    return {
      module: null,
      error: err instanceof Error ? err.message : String(err),
    };
  });

  dracoModuleCache.set(cacheKey, promise);
  return promise;
}

/**
 * Dynamically loads a browser Draco decoder or encoder JS/WASM bundle from a configured base directory.
 *
 * @param {string} basePath
 * @param {'decoder' | 'encoder'} kind
 * @returns {Promise<{ module: unknown | null, error: string | null }>}
 */
async function loadDracoModuleFromPath(basePath, kind) {
  if (!basePath) {
    return { module: null, error: null };
  }
  const safeBase = sanitizeUrl(basePath, { allowBlob: false, allowRelative: true });
  if (!safeBase) {
    return { module: null, error: `Unsupported URL "${basePath}".` };
  }
  const normalizedBase = safeBase.endsWith('/') ? safeBase : `${safeBase}/`;
  const scriptFile = kind === 'decoder' ? 'draco_decoder.js' : 'draco_encoder.js';
  const wasmFile = kind === 'decoder' ? 'draco_decoder.wasm' : 'draco_encoder.wasm';
  return loadDracoModuleFromUrls({
    scriptUrl: `${normalizedBase}${scriptFile}`,
    wasmUrl: `${normalizedBase}${wasmFile}`,
    locateBase: normalizedBase,
    kind,
  });
}

/**
 * Creates a configured `@gltf-transform/core` `WebIO` instance with Meshopt and optional Draco.
 */
export async function createConfiguredIO(config = {}) {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);

  const dependencies = {
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  };

  let hasDracoDecoder = false;
  let hasDracoEncoder = false;
  let dracoEncoderError = null;

  if (config.dracoDecoder) {
    dependencies['draco3d.decoder'] = await config.dracoDecoder;
    hasDracoDecoder = true;
  } else if (config.needDracoDecoder) {
    let loaded = null;
    if (config.dracoDecoderPath) {
      const res = await loadDracoModuleFromPath(config.dracoDecoderPath, 'decoder');
      if (res.module) loaded = res.module;
    }
    if (!loaded) {
      const bundled = getBundledDracoUrls('decoder');
      if (bundled) {
        const res = await loadDracoModuleFromUrls({
          ...bundled,
          kind: 'decoder',
          trustedBundled: true,
        });
        if (res.module) loaded = res.module;
      }
    }
    if (loaded) {
      dependencies['draco3d.decoder'] = loaded;
      hasDracoDecoder = true;
    }
  }

  if (config.dracoEncoder) {
    const enc = await config.dracoEncoder;
    if (enc && typeof enc.ExpertEncoder === 'function') {
      dependencies['draco3d.encoder'] = enc;
      hasDracoEncoder = true;
    }
  } else if (config.needDracoEncoder) {
    let loaded = null;
    if (config.dracoEncoderPath) {
      const res = await loadDracoModuleFromPath(config.dracoEncoderPath, 'encoder');
      if (res.module && typeof res.module.ExpertEncoder === 'function') {
        loaded = res.module;
      } else if (res.error) {
        dracoEncoderError = res.error;
      }
    }
    if (!loaded) {
      const bundled = getBundledDracoUrls('encoder');
      if (bundled) {
        const res = await loadDracoModuleFromUrls({
          ...bundled,
          kind: 'encoder',
          trustedBundled: true,
        });
        if (res.module && typeof res.module.ExpertEncoder === 'function') {
          loaded = res.module;
          dracoEncoderError = null;
        } else if (!dracoEncoderError && res.error) {
          dracoEncoderError = res.error;
        }
      }
    }
    if (loaded) {
      dependencies['draco3d.encoder'] = loaded;
      hasDracoEncoder = true;
    }
  }

  const io = new WebIO().registerExtensions(ALL_EXTENSIONS).registerDependencies(dependencies);

  return { io, hasDracoDecoder, hasDracoEncoder, dracoEncoderError };
}

/**
 * Peeks into the JSON chunk of a GLB (or JSON `.gltf`) to detect required extensions
 * before decoding, so Draco decoder WASM is only fetched when needed.
 */
export function peekExtensions(bytes, format) {
  try {
    let jsonText = '';
    if (format === 'glb') {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const chunk0Length = view.getUint32(12, true);
      const slice = bytes.subarray(20, 20 + chunk0Length);
      jsonText = new TextDecoder('utf-8').decode(slice);
    } else {
      jsonText = new TextDecoder('utf-8').decode(bytes);
    }
    const json = JSON.parse(jsonText);
    return {
      extensionsUsed: Array.isArray(json.extensionsUsed) ? json.extensionsUsed : [],
      extensionsRequired: Array.isArray(json.extensionsRequired) ? json.extensionsRequired : [],
    };
  } catch {
    return { extensionsUsed: [], extensionsRequired: [] };
  }
}

/**
 * Builds a Map<Texture, Set<string>> recording which material slots use each texture.
 * @param {import('@gltf-transform/core').Document} document
 */
function mapTextureSlots(document) {
  const slotMap = new Map();
  const addSlot = (tex, slot) => {
    if (!tex) return;
    let set = slotMap.get(tex);
    if (!set) {
      set = new Set();
      slotMap.set(tex, set);
    }
    set.add(slot);
  };

  for (const mat of document.getRoot().listMaterials()) {
    addSlot(mat.getBaseColorTexture(), 'baseColor');
    addSlot(mat.getNormalTexture(), 'normal');
    addSlot(mat.getMetallicRoughnessTexture(), 'metallicRoughness');
    addSlot(mat.getOcclusionTexture(), 'occlusion');
    addSlot(mat.getEmissiveTexture(), 'emissive');

    const specGloss = mat.getExtension('KHR_materials_pbrSpecularGlossiness');
    if (specGloss) {
      addSlot(specGloss.getDiffuseTexture?.(), 'diffuse');
      addSlot(specGloss.getSpecularGlossinessTexture?.(), 'specularGlossiness');
    }

    const specular = mat.getExtension('KHR_materials_specular');
    if (specular) {
      addSlot(specular.getSpecularTexture?.(), 'specular');
      addSlot(specular.getSpecularColorTexture?.(), 'specularColor');
    }
  }

  return slotMap;
}

/**
 * Estimates GPU VRAM usage in bytes for a glTF Document's geometry and textures.
 */
export function estimateVramBytes(document) {
  const root = document.getRoot();
  let vram = 0;

  for (const accessor of root.listAccessors()) {
    vram += accessor.getByteLength();
  }

  for (const texture of root.listTextures()) {
    const size = texture.getSize();
    const mime = texture.getMimeType();
    if (size && size[0] > 0 && size[1] > 0) {
      const pixels = size[0] * size[1];
      if (mime === 'image/ktx2') {
        vram += Math.round(pixels * 1.33);
      } else {
        vram += Math.round(pixels * 4 * 1.33);
      }
    } else {
      const img = texture.getImage();
      if (img) vram += img.byteLength * 4;
    }
  }

  return vram;
}

function countPrimitiveTriangles(prim) {
  const mode = prim.getMode();
  const indices = prim.getIndices();
  const position = prim.getAttribute('POSITION');
  const count = indices ? indices.getCount() : position ? position.getCount() : 0;

  if (count <= 0) return 0;
  if (mode === 4) return Math.floor(count / 3);
  if (mode === 5 || mode === 6) return Math.max(0, count - 2);
  return 0;
}

/**
 * Inspects a parsed glTF-Transform `Document` and returns structured scene statistics,
 * including per-texture slot and byte-share breakdown.
 */
export function inspectDocument(document, byteSize = 0) {
  const root = document.getRoot();
  const meshes = root.listMeshes();
  const nodes = root.listNodes();
  const materials = root.listMaterials();
  const textures = root.listTextures();
  const animations = root.listAnimations();
  const skins = root.listSkins();
  const slotMap = mapTextureSlots(document);

  let drawCalls = 0;
  let triangleCount = 0;
  let vertexCount = 0;
  let missingNormalsCount = 0;

  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      const mode = prim.getMode();
      if (
        (mode === 4 || mode === 5 || mode === 6) &&
        prim.getAttribute('POSITION') &&
        !prim.getAttribute('NORMAL')
      ) {
        missingNormalsCount += 1;
      }
    }
  }

  const meshNodes = nodes.filter((n) => n.getMesh() !== null);
  if (meshNodes.length > 0) {
    for (const node of meshNodes) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      for (const prim of mesh.listPrimitives()) {
        drawCalls += 1;
        triangleCount += countPrimitiveTriangles(prim);
        const pos = prim.getAttribute('POSITION');
        if (pos) vertexCount += pos.getCount();
      }
    }
  } else {
    for (const mesh of meshes) {
      for (const prim of mesh.listPrimitives()) {
        drawCalls += 1;
        triangleCount += countPrimitiveTriangles(prim);
        const pos = prim.getAttribute('POSITION');
        if (pos) vertexCount += pos.getCount();
      }
    }
  }

  let maxTextureDimension = 0;
  let textureBytesTotal = 0;
  const textureDetails = textures.map((tex, index) => {
    const size = tex.getSize();
    const width = size ? size[0] : 0;
    const height = size ? size[1] : 0;
    maxTextureDimension = Math.max(maxTextureDimension, width, height);
    const img = tex.getImage();
    const imgBytes = img ? img.byteLength : 0;
    textureBytesTotal += imgBytes;
    const slots = Array.from(slotMap.get(tex) || ['other']);
    return {
      name: tex.getName() || `texture_${index}`,
      mimeType: tex.getMimeType() || 'unknown',
      width,
      height,
      byteSize: imgBytes,
      sharePct: byteSize > 0 ? Number(((imgBytes / byteSize) * 100).toFixed(1)) : 0,
      slots,
    };
  });

  const extensionsUsed = root.listExtensionsUsed().map((ext) => ext.extensionName);

  let hasExtras = Object.keys(root.getExtras() || {}).length > 0;
  if (!hasExtras) {
    const collections = [
      ...root.listScenes(),
      ...nodes,
      ...meshes,
      ...materials,
      ...textures,
    ];
    hasExtras = collections.some((prop) => Object.keys(prop.getExtras() || {}).length > 0);
  }

  return {
    byteSize,
    meshCount: meshes.length,
    drawCalls,
    triangleCount,
    vertexCount,
    materialCount: materials.length,
    textureCount: textures.length,
    textureBytesTotal,
    textureSharePct: byteSize > 0 ? Number(((textureBytesTotal / byteSize) * 100).toFixed(1)) : 0,
    maxTextureDimension,
    textures: textureDetails,
    animationCount: animations.length,
    skinCount: skins.length,
    estimatedVramBytes: estimateVramBytes(document),
    extensionsUsed,
    hasDraco: extensionsUsed.includes('KHR_draco_mesh_compression'),
    hasMeshopt: extensionsUsed.includes('EXT_meshopt_compression'),
    hasKtx2: extensionsUsed.includes('KHR_texture_basisu'),
    hasSpecGloss: extensionsUsed.includes('KHR_materials_pbrSpecularGlossiness'),
    missingNormalsCount,
    hasMissingNormals: missingNormalsCount > 0,
    hasExtras,
  };
}

/**
 * Computes before/after comparison deltas between two inspection snapshots.
 */
export function computeDeltaStats(before, after) {
  const bytesSaved = before.byteSize - after.byteSize;
  const sizeReductionPct =
    before.byteSize > 0 ? (bytesSaved / before.byteSize) * 100 : 0;

  const trianglesDelta = after.triangleCount - before.triangleCount;
  const trianglesReductionPct =
    before.triangleCount > 0
      ? ((before.triangleCount - after.triangleCount) / before.triangleCount) * 100
      : 0;

  const vramSaved = before.estimatedVramBytes - after.estimatedVramBytes;
  const vramReductionPct =
    before.estimatedVramBytes > 0 ? (vramSaved / before.estimatedVramBytes) * 100 : 0;

  return {
    bytesSaved,
    sizeReductionPct,
    trianglesDelta,
    trianglesReductionPct,
    verticesDelta: after.vertexCount - before.vertexCount,
    drawCallsDelta: after.drawCalls - before.drawCalls,
    vramSaved,
    vramReductionPct,
  };
}

/**
 * Applies optional photogrammetry spatial cleanup transforms:
 * - `normalizeScale`: scales scene so largest bounding-box axis is 1.0 unit (1m)
 * - `centerToOrigin`: centers X/Z (and Y unless `placeOnFloor` is enabled) at 0
 * - `placeOnFloor`: translates Y so the lowest point rests at Y = 0
 *
 * Wraps each scene's root children in a single transform node so internal node
 * hierarchies, skins, and animations remain intact.
 *
 * @param {import('@gltf-transform/core').Document} document
 * @param {{ centerToOrigin?: boolean, placeOnFloor?: boolean, normalizeScale?: boolean }} options
 */
export function applyPhotogrammetryCleanup(document, options) {
  if (!options.centerToOrigin && !options.placeOnFloor && !options.normalizeScale) {
    return false;
  }

  let transformed = false;
  const scenes = document.getRoot().listScenes();

  for (const scene of scenes) {
    const children = scene.listChildren();
    if (children.length === 0) continue;

    const bounds = getBounds(scene);
    const min = bounds.min;
    const max = bounds.max;
    if (
      !Number.isFinite(min[0]) ||
      !Number.isFinite(max[0]) ||
      !Number.isFinite(min[1]) ||
      !Number.isFinite(max[1]) ||
      !Number.isFinite(min[2]) ||
      !Number.isFinite(max[2])
    ) {
      continue;
    }

    const sizeX = max[0] - min[0];
    const sizeY = max[1] - min[1];
    const sizeZ = max[2] - min[2];
    const maxDim = Math.max(sizeX, sizeY, sizeZ);

    const scale = options.normalizeScale && maxDim > 1e-6 ? 1 / maxDim : 1;

    const centerX = (min[0] + max[0]) * 0.5;
    const centerY = (min[1] + max[1]) * 0.5;
    const centerZ = (min[2] + max[2]) * 0.5;

    const tx = options.centerToOrigin ? -centerX * scale : 0;
    const ty = options.placeOnFloor
      ? -min[1] * scale
      : options.centerToOrigin
        ? -centerY * scale
        : 0;
    const tz = options.centerToOrigin ? -centerZ * scale : 0;

    const isIdentity =
      Math.abs(scale - 1) < 1e-6 &&
      Math.abs(tx) < 1e-6 &&
      Math.abs(ty) < 1e-6 &&
      Math.abs(tz) < 1e-6;
    if (isIdentity) continue;

    const wrapper = document
      .createNode('PhotogrammetryNormalizedRoot')
      .setTranslation([tx, ty, tz])
      .setScale([scale, scale, scale]);

    for (const child of children) {
      scene.removeChild(child);
      wrapper.addChild(child);
    }
    scene.addChild(wrapper);
    transformed = true;
  }

  return transformed;
}

/**
 * Computes smooth, area-weighted vertex normals for triangle primitives that
 * lack a `NORMAL` attribute (`NO_NORMALS`), preserving existing vertex indexing
 * and leaving primitives that already have `NORMAL` attributes untouched.
 *
 * @param {import('@gltf-transform/core').Document} document
 * @returns {{ primitivesRepaired: number, verticesComputed: number }}
 */
export function computeMissingNormals(document) {
  let primitivesRepaired = 0;
  let verticesComputed = 0;
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  const c = [0, 0, 0];

  const accumulateTriangle = (posAcc, accum, vertexCount, ia, ib, ic) => {
    if (
      ia < 0 || ia >= vertexCount ||
      ib < 0 || ib >= vertexCount ||
      ic < 0 || ic >= vertexCount
    ) {
      return;
    }
    posAcc.getElement(ia, a);
    posAcc.getElement(ib, b);
    posAcc.getElement(ic, c);

    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];

    // Unnormalized cross product weights each face normal by 2 * triangle area
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;

    const oa = ia * 3;
    accum[oa] += nx;
    accum[oa + 1] += ny;
    accum[oa + 2] += nz;

    const ob = ib * 3;
    accum[ob] += nx;
    accum[ob + 1] += ny;
    accum[ob + 2] += nz;

    const oc = ic * 3;
    accum[oc] += nx;
    accum[oc + 1] += ny;
    accum[oc + 2] += nz;
  };

  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const mode = prim.getMode();
      if (mode !== 4 && mode !== 5 && mode !== 6) continue;
      if (prim.getAttribute('NORMAL')) continue;

      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const vertexCount = posAcc.getCount();
      if (vertexCount <= 0) continue;

      const indicesAcc = prim.getIndices();
      const indexCount = indicesAcc ? indicesAcc.getCount() : vertexCount;
      const getIdx = indicesAcc ? (i) => indicesAcc.getScalar(i) : (i) => i;
      const accum = new Float32Array(vertexCount * 3);

      if (mode === 4) {
        // TRIANGLES
        for (let i = 0; i + 2 < indexCount; i += 3) {
          accumulateTriangle(posAcc, accum, vertexCount, getIdx(i), getIdx(i + 1), getIdx(i + 2));
        }
      } else if (mode === 5) {
        // TRIANGLE_STRIP
        for (let i = 0; i + 2 < indexCount; i++) {
          const i0 = getIdx(i);
          const i1 = getIdx(i + 1);
          const i2 = getIdx(i + 2);
          if (i % 2 === 0) {
            accumulateTriangle(posAcc, accum, vertexCount, i0, i1, i2);
          } else {
            accumulateTriangle(posAcc, accum, vertexCount, i1, i0, i2);
          }
        }
      } else if (mode === 6) {
        // TRIANGLE_FAN
        const first = getIdx(0);
        for (let i = 1; i + 1 < indexCount; i++) {
          accumulateTriangle(posAcc, accum, vertexCount, first, getIdx(i), getIdx(i + 1));
        }
      }

      for (let v = 0; v < vertexCount; v++) {
        const o = v * 3;
        const nx = accum[o];
        const ny = accum[o + 1];
        const nz = accum[o + 2];
        const len = Math.hypot(nx, ny, nz);
        if (len > 1e-12) {
          accum[o] = nx / len;
          accum[o + 1] = ny / len;
          accum[o + 2] = nz / len;
        } else {
          // Valid unit fallback for degenerate/isolated vertices
          accum[o] = 0;
          accum[o + 1] = 1;
          accum[o + 2] = 0;
        }
      }

      const targetBuffer =
        posAcc.getBuffer() ||
        document.getRoot().listBuffers()[0] ||
        document.createBuffer();
      const normalAcc = document
        .createAccessor()
        .setType('VEC3')
        .setArray(accum)
        .setBuffer(targetBuffer);
      prim.setAttribute('NORMAL', normalAcc);

      primitivesRepaired += 1;
      verticesComputed += vertexCount;
    }
  }

  return { primitivesRepaired, verticesComputed };
}

/**
 * Converts deprecated `KHR_materials_pbrSpecularGlossiness` materials to
 * standard metallic-roughness PBR (plus optional `KHR_materials_specular` /
 * `KHR_materials_ior`) so diffuse textures render in modern viewers such as
 * Three.js, `<model-viewer>`, Quick Look, and Blender.
 *
 * Uses `@gltf-transform/functions`'s `metalRough()` transform with a graceful
 * property-level fallback if pixel-level `specularGlossinessTexture` rewriting
 * is unavailable in the runtime environment.
 *
 * @param {import('@gltf-transform/core').Document} document
 * @param {string[]} [warnings]
 * @returns {Promise<{ materialsConverted: number }>}
 */
export async function convertSpecGlossToMetalRough(document, warnings = []) {
  const root = document.getRoot();
  const hasExt = root
    .listExtensionsUsed()
    .some((ext) => ext.extensionName === 'KHR_materials_pbrSpecularGlossiness');
  if (!hasExt) {
    return { materialsConverted: 0 };
  }

  const materials = root.listMaterials();
  const materialsConverted = materials.filter((mat) =>
    Boolean(mat.getExtension('KHR_materials_pbrSpecularGlossiness'))
  ).length;

  try {
    await document.transform(metalRough());
    return { materialsConverted };
  } catch (err) {
    // Fallback: migrate diffuse textures/factors and scalar specular/glossiness
    // without requiring OffscreenCanvas/sharp pixel rewriting.
    const iorExtension = document.createExtension(KHRMaterialsIOR);
    const specExtension = document.createExtension(KHRMaterialsSpecular);
    const specGlossExtension = document.createExtension(KHRMaterialsPBRSpecularGlossiness);
    const orphanedTextures = new Set();
    let skippedSgTexture = false;

    for (const material of materials) {
      const specGloss = material.getExtension('KHR_materials_pbrSpecularGlossiness');
      if (!specGloss) continue;

      const sgTex = specGloss.getSpecularGlossinessTexture();
      if (sgTex) {
        skippedSgTexture = true;
        orphanedTextures.add(sgTex);
      }
      orphanedTextures.add(material.getBaseColorTexture());
      orphanedTextures.add(material.getMetallicRoughnessTexture());

      const specular = specExtension
        .createSpecular()
        .setSpecularFactor(1)
        .setSpecularColorFactor(specGloss.getSpecularFactor());

      material
        .setBaseColorFactor(specGloss.getDiffuseFactor())
        .setMetallicFactor(0)
        .setRoughnessFactor(1 - specGloss.getGlossinessFactor())
        .setExtension('KHR_materials_ior', iorExtension.createIOR().setIOR(1000))
        .setExtension('KHR_materials_specular', specular);

      const diffuseTexture = specGloss.getDiffuseTexture();
      if (diffuseTexture) {
        material.setBaseColorTexture(diffuseTexture);
        const diffuseInfo = specGloss.getDiffuseTextureInfo();
        const baseInfo = material.getBaseColorTextureInfo();
        if (diffuseInfo && baseInfo) {
          baseInfo.copy(diffuseInfo);
        }
      }

      material.setExtension('KHR_materials_pbrSpecularGlossiness', null);
    }

    specGlossExtension.dispose();
    for (const tex of orphanedTextures) {
      if (tex && tex.listParents().length === 1) {
        tex.dispose();
      }
    }

    if (skippedSgTexture && Array.isArray(warnings)) {
      warnings.push(
        `Converted KHR_materials_pbrSpecularGlossiness diffuse textures to metallic-roughness PBR, but could not split specularGlossinessTexture in this environment (${err instanceof Error ? err.message : String(err)}).`
      );
    }

    return { materialsConverted };
  }
}

function stripDocumentExtras(document) {
  const root = document.getRoot();
  root.setExtras({});
  const asset = root.getAsset();
  if (asset && asset.extras) {
    delete asset.extras;
  }
  const allProps = [
    ...root.listScenes(),
    ...root.listNodes(),
    ...root.listMeshes(),
    ...root.listMaterials(),
    ...root.listTextures(),
    ...root.listAnimations(),
    ...root.listCameras(),
    ...root.listSkins(),
  ];
  for (const prop of allProps) {
    prop.setExtras({});
  }
}

/**
 * Re-encodes and/or resizes textures in browser/worker using OffscreenCanvas or Canvas.
 * Supports separate resolution caps for normal/PBR-data maps (`normalTextureMaxSize`).
 */
async function processTexturesInBrowser(document, options, ctx) {
  const textures = document.getRoot().listTextures();
  if (textures.length === 0) return;

  const needsResize = options.textureMaxSize > 0 || options.normalTextureMaxSize > 0;
  const needsReencode = options.textureFormat !== 'keep';
  if (!needsResize && !needsReencode) return;

  const slotMap = mapTextureSlots(document);

  if (options.textureFormat === 'ktx2') {
    if (typeof ctx.ktx2Encoder === 'function') {
      document.createExtension(KHRTextureBasisu).setRequired(true);
      for (const tex of textures) {
        checkAbort(ctx.signal);
        const image = tex.getImage();
        if (!image) continue;
        const size = tex.getSize() || [0, 0];
        const slots = Array.from(slotMap.get(tex) || ['other']);
        const isDataMap =
          slots.every(
            (s) =>
              s === 'normal' ||
              s === 'metallicRoughness' ||
              s === 'occlusion' ||
              s === 'specular' ||
              s === 'specularColor' ||
              s === 'specularGlossiness'
          );
        const cap =
          isDataMap && options.normalTextureMaxSize > 0
            ? options.normalTextureMaxSize
            : options.textureMaxSize;
        const encoded = await ctx.ktx2Encoder({
          image,
          mimeType: tex.getMimeType(),
          width: size[0],
          height: size[1],
          maxSize: cap,
          quality: options.textureQuality,
          name: tex.getName(),
          slots,
        });
        if (encoded instanceof Uint8Array && encoded.byteLength > 0) {
          tex.setImage(encoded).setMimeType('image/ktx2');
        }
      }
      return;
    }
    ctx.warnings.push(
      'KTX2/Basis Universal selected, but no local ktx2Encoder was configured; falling back to WebP.'
    );
  }

  const canUseCanvas =
    typeof createImageBitmap === 'function' &&
    (typeof OffscreenCanvas !== 'undefined' || typeof globalThis.document !== 'undefined');

  if (!canUseCanvas) {
    ctx.warnings.push(
      'Browser Canvas/ImageBitmap API unavailable in this environment; textures kept as-is.'
    );
    return;
  }

  const alphaTextures = new Set();
  for (const mat of document.getRoot().listMaterials()) {
    const specGloss = mat.getExtension('KHR_materials_pbrSpecularGlossiness');
    if (mat.getAlphaMode() !== 'OPAQUE') {
      const baseTex = mat.getBaseColorTexture();
      if (baseTex) alphaTextures.add(baseTex);
      const diffTex = specGloss?.getDiffuseTexture?.();
      if (diffTex) alphaTextures.add(diffTex);
    }
    // Preserve alpha channel on specularGlossinessTexture (alpha encodes glossiness)
    const sgTex = specGloss?.getSpecularGlossinessTexture?.();
    if (sgTex) alphaTextures.add(sgTex);
  }

  const requestedFormat =
    options.textureFormat === 'ktx2' ? 'webp' : options.textureFormat;

  for (const tex of textures) {
    checkAbort(ctx.signal);
    const rawImage = tex.getImage();
    const currentMime = tex.getMimeType() || 'image/png';
    if (!rawImage || currentMime === 'image/ktx2') continue;

    const slots = Array.from(slotMap.get(tex) || ['other']);
    const isDataMap =
      slots.every(
        (s) =>
          s === 'normal' ||
          s === 'metallicRoughness' ||
          s === 'occlusion' ||
          s === 'specular' ||
          s === 'specularColor' ||
          s === 'specularGlossiness'
      );
    const maxDim =
      isDataMap && options.normalTextureMaxSize > 0
        ? options.normalTextureMaxSize
        : options.textureMaxSize;

    let bitmap = null;
    try {
      const blob = new Blob([rawImage], { type: currentMime });
      bitmap = await createImageBitmap(blob);

      let targetW = bitmap.width;
      let targetH = bitmap.height;

      if (maxDim > 0 && Math.max(targetW, targetH) > maxDim) {
        const scale = maxDim / Math.max(targetW, targetH);
        targetW = Math.max(1, Math.round(targetW * scale));
        targetH = Math.max(1, Math.round(targetH * scale));
      }

      let targetMime = currentMime;
      if (requestedFormat === 'webp') {
        targetMime = 'image/webp';
      } else if (requestedFormat === 'jpeg') {
        // Keep PNG for transparent materials so output stays 100% core glTF 2.0
        targetMime = alphaTextures.has(tex) ? 'image/png' : 'image/jpeg';
      } else if (requestedFormat === 'png') {
        targetMime = 'image/png';
      }

      const resized = targetW !== bitmap.width || targetH !== bitmap.height;
      const formatChanged = targetMime !== currentMime;
      if (!resized && !formatChanged) continue;

      let outBlob;
      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(targetW, targetH);
        const ctx2d = canvas.getContext('2d');
        if (!ctx2d) continue;
        ctx2d.imageSmoothingEnabled = true;
        ctx2d.imageSmoothingQuality = 'high';
        ctx2d.drawImage(bitmap, 0, 0, targetW, targetH);
        outBlob = await canvas.convertToBlob({
          type: targetMime,
          quality: options.textureQuality,
        });
      } else {
        const canvas = globalThis.document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx2d = canvas.getContext('2d');
        if (!ctx2d) continue;
        ctx2d.imageSmoothingEnabled = true;
        ctx2d.imageSmoothingQuality = 'high';
        ctx2d.drawImage(bitmap, 0, 0, targetW, targetH);
        outBlob = await new Promise((resolve) =>
          canvas.toBlob(resolve, targetMime, options.textureQuality)
        );
      }

      if (!outBlob) continue;
      const outBytes = new Uint8Array(await outBlob.arrayBuffer());

      if (!resized && outBytes.byteLength >= rawImage.byteLength && !formatChanged) {
        continue;
      }

      tex.setImage(outBytes).setMimeType(outBlob.type || targetMime);
    } catch (err) {
      ctx.warnings.push(
        `Skipped texture "${tex.getName() || 'unnamed'}": ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  }
}

/**
 * Inspects a raw `.glb` or `.gltf` buffer without modifying it.
 */
export async function inspectGlb(input, config = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { format } = validateGltfInput(bytes, config.filename);
  checkAbort(config.signal);

  const peek = peekExtensions(bytes, format);
  const needDracoDecoder =
    peek.extensionsUsed.includes('KHR_draco_mesh_compression') ||
    peek.extensionsRequired.includes('KHR_draco_mesh_compression');

  const { io, hasDracoDecoder } = await createConfiguredIO({
    dracoDecoder: config.dracoDecoder,
    dracoDecoderPath: config.dracoDecoderPath,
    needDracoDecoder,
  });

  if (needDracoDecoder && !hasDracoDecoder) {
    throw new GlbPipelineError(
      'DRACO_DECODER_MISSING',
      'This GLB uses Draco mesh compression. Configure `dracoDecoderPath` (hosting draco_decoder.js + .wasm) to decode it.'
    );
  }

  checkAbort(config.signal);

  let document;
  try {
    if (format === 'glb') {
      document = await io.readBinary(bytes);
    } else {
      const json = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      document = await io.readJSON({ json, resources: {} });
    }
  } catch (err) {
    throw new GlbPipelineError(
      'PARSE_FAILED',
      `Failed to parse glTF/GLB binary: ${err instanceof Error ? err.message : String(err)}`,
      err
    );
  }

  return {
    document,
    stats: inspectDocument(document, bytes.byteLength),
    format,
  };
}

/**
 * Runs a single compression pass on a freshly parsed Document.
 */
async function runSinglePass(
  bytes,
  format,
  io,
  hasDracoEncoder,
  dracoEncoderError,
  options,
  runtime,
  report,
  warnings
) {
  let document;
  try {
    if (format === 'glb') {
      document = await io.readBinary(bytes);
    } else {
      const json = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      document = await io.readJSON({ json, resources: {} });
    }
  } catch (err) {
    throw new GlbPipelineError(
      'PARSE_FAILED',
      `Failed to parse glTF/GLB file: ${err instanceof Error ? err.message : String(err)}`,
      err
    );
  }

  const beforeStats = inspectDocument(document, bytes.byteLength);
  checkAbort(runtime.signal);

  for (const ext of document.getRoot().listExtensionsUsed()) {
    if (
      ext.extensionName === 'KHR_draco_mesh_compression' ||
      ext.extensionName === 'EXT_meshopt_compression'
    ) {
      ext.dispose();
    }
  }

  // Stage 1: Photogrammetry cleanup (center / floor / scale)
  if (options.centerToOrigin || options.placeOnFloor || options.normalizeScale) {
    report('cleanup-spatial', 24, 'Normalizing origin, floor alignment, and scale...');
    applyPhotogrammetryCleanup(document, options);
    checkAbort(runtime.signal);
  }

  // Stage 1b: Convert legacy KHR_materials_pbrSpecularGlossiness to metallic-roughness PBR
  if (options.convertSpecGloss && beforeStats.hasSpecGloss) {
    report('materials', 28, 'Converting specular-glossiness materials to metallic-roughness PBR...');
    await convertSpecGlossToMetalRough(document, warnings);
    checkAbort(runtime.signal);
  }

  // Stage 2: Deduplicate & prune unused resources
  report('cleanup', 32, 'Deduplicating accessors and pruning unused data...');
  await document.transform(dedup(), prune());
  checkAbort(runtime.signal);

  // Stage 3: Weld vertices
  if (options.weld) {
    report('weld', 44, 'Welding duplicate vertices...');
    await document.transform(weld());
    checkAbort(runtime.signal);
  }

  // Stage 4: Mesh simplification (explicit ratio or targetMaxTriangles)
  let effectiveSimplify = options.simplifyRatio;
  if (options.targetMaxTriangles > 0 && beforeStats.triangleCount > options.targetMaxTriangles) {
    const budgetRatio = Math.max(0.05, options.targetMaxTriangles / beforeStats.triangleCount);
    effectiveSimplify = Math.min(effectiveSimplify, budgetRatio);
  }

  if (effectiveSimplify < 0.999) {
    report('simplify', 56, `Simplifying mesh to ${Math.round(effectiveSimplify * 100)}%...`);
    await MeshoptSimplifier.ready;
    await document.transform(
      simplify({
        simplifier: MeshoptSimplifier,
        ratio: effectiveSimplify,
        error: options.simplifyError,
      })
    );
    checkAbort(runtime.signal);
  }

  // Stage 4b: Compute smooth vertex normals for triangle primitives missing NORMAL
  if (options.generateNormals) {
    const needsNormals = document
      .getRoot()
      .listMeshes()
      .some((m) =>
        m.listPrimitives().some((p) => {
          const mode = p.getMode();
          return (
            (mode === 4 || mode === 5 || mode === 6) &&
            p.getAttribute('POSITION') &&
            !p.getAttribute('NORMAL')
          );
        })
      );
    if (needsNormals) {
      report('normals', 62, 'Computing missing vertex normals...');
      computeMissingNormals(document);
      checkAbort(runtime.signal);
    }
  }

  // Stage 5: Textures
  report('textures', 68, 'Processing textures...');
  await processTexturesInBrowser(document, options, {
    ktx2Encoder: runtime.ktx2Encoder,
    signal: runtime.signal,
    warnings,
  });
  checkAbort(runtime.signal);

  // Ensure EXT_texture_webp is registered if any WebP textures exist, or removed if none remain
  const hasWebpTexture = document
    .getRoot()
    .listTextures()
    .some((tex) => tex.getMimeType() === 'image/webp');
  if (hasWebpTexture) {
    document.createExtension(EXTTextureWebP).setRequired(true);
  } else {
    for (const ext of document.getRoot().listExtensionsUsed()) {
      if (ext.extensionName === 'EXT_texture_webp') {
        ext.dispose();
      }
    }
  }

  // Stage 6: Metadata / extras
  if (!options.preserveExtras) {
    stripDocumentExtras(document);
  }

  // Stage 7: Geometry quantization & compression codec
  let effectiveCodec = options.geometryCodec;
  if (effectiveCodec === 'draco' && !hasDracoEncoder) {
    if (!warnings.some((w) => w.includes('Draco encoder'))) {
      warnings.push(
        dracoEncoderError
          ? `Draco encoder WASM failed to load (${dracoEncoderError}); fell back to Meshopt compression.`
          : 'Draco encoder WASM not configured at `dracoEncoderPath`; fell back to Meshopt compression.'
      );
    }
    effectiveCodec = 'meshopt';
  }

  if (effectiveCodec === 'draco') {
    report('encode-geometry', 82, 'Encoding geometry with Draco...');
    await document.transform(
      draco({
        method: 'edgebreaker',
        quantizePosition: options.dracoQuantizePosition,
        quantizeNormal: options.dracoQuantizeNormal,
        quantizeTexcoord: options.dracoQuantizeTexcoord,
      })
    );
  } else if (effectiveCodec === 'meshopt') {
    report('encode-geometry', 82, 'Quantizing & encoding geometry with Meshopt...');
    if (options.quantize) {
      await document.transform(quantize());
    }
    await document.transform(
      meshopt({
        encoder: MeshoptEncoder,
        level: 'medium',
      })
    );
  } else if (options.quantize) {
    report('encode-geometry', 82, 'Quantizing vertex attributes...');
    await document.transform(quantize());
  }
  checkAbort(runtime.signal);

  // Stage 8: Write final GLB
  report('write', 92, 'Packing compressed GLB binary...');
  const outputBytes = await io.writeBinary(document);
  checkAbort(runtime.signal);

  const afterStats = inspectDocument(document, outputBytes.byteLength);
  return { outputBytes, beforeStats, afterStats, effectiveCodec, effectiveSimplify };
}

/**
 * Full client-side GLB/glTF compression pipeline with optional target file size
 * and triangle budget auto-tuning.
 */
export async function compressGlb(input, rawOptions = {}, runtime = {}) {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const baseOptions = normalizeCompressionOptions(rawOptions);
  const warnings = [];
  const report = (stage, percent, detail) => {
    if (typeof runtime.onProgress === 'function') {
      runtime.onProgress({ stage, percent, detail });
    }
  };

  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  report('validate', 5, 'Validating GLB header...');
  const { format } = validateGltfInput(bytes, runtime.filename);
  checkAbort(runtime.signal);

  const peek = peekExtensions(bytes, format);
  const needDracoDecoder =
    peek.extensionsUsed.includes('KHR_draco_mesh_compression') ||
    peek.extensionsRequired.includes('KHR_draco_mesh_compression');
  const needDracoEncoder = baseOptions.geometryCodec === 'draco';

  report('decode', 15, 'Initializing decoders & parsing scene...');
  const { io, hasDracoDecoder, hasDracoEncoder, dracoEncoderError } = await createConfiguredIO({
    dracoDecoder: runtime.dracoDecoder,
    dracoEncoder: runtime.dracoEncoder,
    dracoDecoderPath: runtime.dracoDecoderPath,
    dracoEncoderPath: runtime.dracoEncoderPath,
    needDracoDecoder,
    needDracoEncoder,
  });

  if (needDracoDecoder && !hasDracoDecoder) {
    throw new GlbPipelineError(
      'DRACO_DECODER_MISSING',
      'Input GLB is Draco-compressed, but no Draco decoder WASM was found. Configure `dracoDecoderPath`.'
    );
  }

  checkAbort(runtime.signal);

  let passOptions = { ...baseOptions };
  let passCount = 1;
  let result = await runSinglePass(
    bytes,
    format,
    io,
    hasDracoEncoder,
    dracoEncoderError,
    passOptions,
    runtime,
    report,
    warnings
  );

  // Target file-size budget auto-tuning (up to 4 total passes)
  const MAX_BUDGET_PASSES = 4;
  const SIZE_STEPS = [2048, 1024, 512];

  while (
    baseOptions.targetMaxBytes > 0 &&
    result.outputBytes.byteLength > baseOptions.targetMaxBytes &&
    passCount < MAX_BUDGET_PASSES
  ) {
    checkAbort(runtime.signal);
    passCount += 1;

    // Step down texture size, texture quality, and simplify ratio progressively
    const currentCap = passOptions.textureMaxSize || 4096;
    const nextCap = SIZE_STEPS.find((s) => s < currentCap) || 512;
    const nextFormat = passOptions.textureFormat === 'keep' ? 'jpeg' : passOptions.textureFormat;
    const nextQuality = Math.max(0.55, Number((passOptions.textureQuality - 0.1).toFixed(2)));
    const nextSimplify = Math.max(0.15, Number((result.effectiveSimplify * 0.7).toFixed(2)));

    passOptions = {
      ...passOptions,
      textureMaxSize: nextCap,
      normalTextureMaxSize: passOptions.normalTextureMaxSize > 0
        ? Math.min(passOptions.normalTextureMaxSize, nextCap)
        : nextCap,
      textureFormat: nextFormat,
      textureQuality: nextQuality,
      simplifyRatio: nextSimplify,
      simplifyError: Math.min(0.02, passOptions.simplifyError * 2),
    };

    report(
      'budget-tune',
      20,
      `Target budget pass ${passCount}/${MAX_BUDGET_PASSES} (${Math.round(nextSimplify * 100)}% mesh, ${nextCap}px tex)...`
    );

    result = await runSinglePass(
      bytes,
      format,
      io,
      hasDracoEncoder,
      dracoEncoderError,
      passOptions,
      runtime,
      report,
      warnings
    );
  }

  const budgetMet =
    baseOptions.targetMaxBytes > 0
      ? result.outputBytes.byteLength <= baseOptions.targetMaxBytes
      : true;

  if (baseOptions.targetMaxBytes > 0 && !budgetMet) {
    warnings.push(
      `Could not reach target size budget after ${passCount} passes; output is ${result.outputBytes.byteLength} bytes.`
    );
  }

  const delta = computeDeltaStats(result.beforeStats, result.afterStats);
  const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  report('done', 100, 'Compression complete.');

  return {
    outputBytes: result.outputBytes,
    beforeStats: result.beforeStats,
    afterStats: result.afterStats,
    delta,
    options: {
      ...passOptions,
      effectiveCodec: result.effectiveCodec,
      simplifyRatio: result.effectiveSimplify,
    },
    budgetMet,
    budgetPasses: passCount,
    warnings,
    durationMs: Math.round(finishedAt - startedAt),
  };
}

/**
 * Computes a lowercase hexadecimal SHA-256 checksum for a Uint8Array.
 */
export async function computeSha256Hex(bytes) {
  if (!globalThis.crypto?.subtle?.digest) return null;
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Builds an IIIF / Linked Art compatible JSON-LD paradata snippet documenting the
 * heritage 3D derivative and compression provenance.
 */
export function buildParadataSnippet(params) {
  const timestamp = params.timestamp || new Date().toISOString();
  return {
    '@context': 'https://linked.art/ns/v1/linked-art.json',
    type: 'DigitalObject',
    _label: params.compressedFilename,
    format: 'model/gltf-binary',
    byte_size: params.afterStats.byteSize,
    ...(params.sha256 ? { checksum: { algorithm: 'SHA-256', value: params.sha256 } } : {}),
    identified_by: [
      {
        type: 'Name',
        content: params.compressedFilename,
      },
    ],
    created_by: {
      type: 'Creation',
      timespan: {
        type: 'TimeSpan',
        end_of_the_end: timestamp,
      },
      technique: [
        {
          type: 'Type',
          _label: `Client-side GLB compression (${params.options.preset || 'custom'})`,
        },
      ],
      used_specific_object: [
        {
          type: 'DigitalObject',
          _label: params.originalFilename,
          byte_size: params.beforeStats.byteSize,
          ...(params.originalSha256
            ? { checksum: { algorithm: 'SHA-256', value: params.originalSha256 } }
            : {}),
        },
      ],
      referred_to_by: [
        {
          type: 'LinguisticObject',
          _label: 'Compression paradata',
          content: JSON.stringify({
            generator: PACKAGE_GENERATOR,
            preset: params.options.preset,
            geometryCodec: params.options.effectiveCodec || params.options.geometryCodec,
            simplifyRatio: params.options.simplifyRatio,
            textureMaxSize: params.options.textureMaxSize,
            textureFormat: params.options.textureFormat,
            preserveExtras: params.options.preserveExtras,
            generateNormals: params.options.generateNormals,
            convertSpecGloss: params.options.convertSpecGloss,
            sizeReductionPct: Number(params.delta.sizeReductionPct.toFixed(2)),
            trianglesBefore: params.beforeStats.triangleCount,
            trianglesAfter: params.afterStats.triangleCount,
            extensionsUsed: params.afterStats.extensionsUsed,
          }),
        },
      ],
    },
  };
}
