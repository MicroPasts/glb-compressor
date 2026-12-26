/**
 * @module worker-client
 * Manages a dedicated compression Web Worker with instant cancellation
 * (`terminate()`), transferable buffers, and transparent main-thread fallback.
 * Licensed under MIT.
 */

import { GlbPipelineError, compressGlb } from './pipeline.js';

/**
 * Resolves a relative path against `window.location.href` so the worker fetches
 * Draco WASM assets from the same base URL as the host page.
 * @param {string | undefined} path
 */
function resolveForWorker(path) {
  if (!path) return '';
  if (typeof window === 'undefined' || !window.location?.href) return path;
  try {
    return new URL(path, window.location.href).href;
  } catch {
    return path;
  }
}

export class CompressionWorkerClient {
  constructor() {
    this._worker = null;
    this._jobSeq = 0;
  }

  _canUseWorker(runtime) {
    if (typeof Worker === 'undefined') return false;
    // Custom non-cloneable hooks run on the main thread
    if (runtime.ktx2Encoder || runtime.dracoDecoder || runtime.dracoEncoder) {
      return false;
    }
    return true;
  }

  _spawnWorker() {
    try {
      return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    } catch {
      return null;
    }
  }

  /**
   * Compresses a GLB buffer in a Web Worker when available, falling back to
   * main-thread `compressGlb` transparently.
   *
   * @param {Uint8Array} bytes
   * @param {Record<string, unknown>} options
   * @param {{
   *   useWorker?: boolean,
   *   filename?: string,
   *   dracoDecoderPath?: string,
   *   dracoEncoderPath?: string,
   *   dracoDecoder?: unknown,
   *   dracoEncoder?: unknown,
   *   ktx2Encoder?: Function,
   *   signal?: AbortSignal,
   *   onProgress?: (update: { stage: string, percent: number, detail: string }) => void,
   * }} [runtime]
   */
  async compress(bytes, options, runtime = {}) {
    if (runtime.useWorker === false || !this._canUseWorker(runtime)) {
      return compressGlb(bytes, options, runtime);
    }

    if (runtime.signal?.aborted) {
      throw new DOMException('Compression aborted', 'AbortError');
    }

    if (!this._worker) {
      this._worker = this._spawnWorker();
    }

    if (!this._worker) {
      return compressGlb(bytes, options, runtime);
    }

    const worker = this._worker;
    const jobId = ++this._jobSeq;

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        runtime.signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        cleanup();
        this.terminate();
        reject(new DOMException('Compression aborted', 'AbortError'));
      };

      const onError = (errEvent) => {
        cleanup();
        this.terminate();
        // Fall back to main thread if worker failed to load/execute
        compressGlb(bytes, options, runtime).then(resolve, reject);
        errEvent.preventDefault?.();
      };

      const onMessage = (event) => {
        const msg = event.data;
        if (!msg || msg.id !== jobId) return;

        if (msg.type === 'progress') {
          runtime.onProgress?.(msg.update);
          return;
        }

        if (msg.type === 'result') {
          cleanup();
          resolve({
            ...msg.result,
            outputBytes: new Uint8Array(msg.result.outputBytes),
          });
          return;
        }

        if (msg.type === 'error') {
          cleanup();
          if (msg.error?.name === 'AbortError') {
            reject(new DOMException(msg.error.message || 'Aborted', 'AbortError'));
          } else {
            reject(
              new GlbPipelineError(
                msg.error?.code || 'COMPRESSION_ERROR',
                msg.error?.message || 'Compression failed in worker.'
              )
            );
          }
        }
      };

      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      runtime.signal?.addEventListener('abort', onAbort, { once: true });

      const transferCopy = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      );

      worker.postMessage(
        {
          id: jobId,
          buffer: transferCopy,
          options,
          runtime: {
            filename: runtime.filename,
            dracoDecoderPath: resolveForWorker(runtime.dracoDecoderPath),
            dracoEncoderPath: resolveForWorker(runtime.dracoEncoderPath),
          },
        },
        [transferCopy]
      );
    });
  }

  /**
   * Immediately terminates the active worker thread (if any).
   */
  terminate() {
    if (this._worker) {
      this._worker.terminate();
      this._worker = null;
    }
  }
}
