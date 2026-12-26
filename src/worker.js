/**
 * @module worker
 * Dedicated Web Worker that executes GLB compression off the main thread.
 * Licensed under MIT.
 */

import { compressGlb } from './pipeline.js';

self.onmessage = async (event) => {
  const { id, buffer, options, runtime } = event.data || {};
  if (!id || !buffer) return;

  try {
    const input = new Uint8Array(buffer);
    const result = await compressGlb(input, options, {
      filename: runtime?.filename,
      dracoDecoderPath: runtime?.dracoDecoderPath,
      dracoEncoderPath: runtime?.dracoEncoderPath,
      onProgress: (update) => {
        self.postMessage({ type: 'progress', id, update });
      },
    });

    const outBuf = result.outputBytes.buffer.slice(
      result.outputBytes.byteOffset,
      result.outputBytes.byteOffset + result.outputBytes.byteLength
    );

    self.postMessage(
      {
        type: 'result',
        id,
        result: {
          ...result,
          outputBytes: outBuf,
        },
      },
      [outBuf]
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      error: {
        name: err?.name || 'Error',
        code: err?.code || 'WORKER_ERROR',
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
};
