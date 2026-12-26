# @micropasts/glb-compressor

An interactive, framework-agnostic, **100% client-side** browser **GLB Upload / Inspect / Compress / Compare / Download** tool designed for museums, photogrammetry pipelines, and cultural heritage repositories.

Sensitive 3D heritage scans never leave the institution's browser — all geometry optimization, texture resizing/transcoding, WebGL comparison, and SHA-256 paradata generation execute locally.

## Features

- **Multi-Language UI & RTL Support:** Built-in ISO 639-1 language switcher (`EN`, `ES`, `FR`, `DE`, `IT`, `JA` 日本語, `AR` العربية with automatic `dir="rtl"` layout) via `src/i18n.js` and `compressor.setLocale('ja' | 'ar' | ...)`.
- **Data Sovereignty & Non-Blocking Worker:** Zero server uploads; runs `@gltf-transform`, `meshoptimizer`, and `OffscreenCanvas` texture encoding in a dedicated Web Worker (`src/worker.js`) with transparent main-thread fallback.
- **Batch Queue & `.zip` / STL / OBJ / Voxel Export:** Drop multiple `.glb` scans to compress sequentially with per-file deltas, click-to-preview in 3D, one-click `.zip` export (`src/zip.js`), binary **`.stl`** / Wavefront **`.obj`** export (`src/exporters.js`), and interactive **Voxelization** (`src/voxelizer.js`) with live 3D comparison plus **MagicaVoxel `.vox`** and face-culled **`.voxels.glb`** downloads.
- **Modular Architecture:**
  - `src/index.js` — `GlbCompressor` orchestrator, single & batch drag-and-drop, `AbortController` + generation guards, download URL lifecycle, and `destroy()`.
  - `src/pipeline.js` — `@gltf-transform/core` + `@gltf-transform/functions` + `meshoptimizer` inspection & compression engine (Meshopt, Draco, weld, quantize, simplify, separate albedo vs. normal/PBR texture caps, target size/triangle budget auto-tuning, photogrammetry Center/Floor/Scale cleanup, and `extras` toggle).
  - `src/preview-viewer.js` — Single-context Three.js WebGL comparison viewport with split-curtain and side-by-side modes, **Shaded / Clay / Normals** inspection shaders, `OrbitControls`, bounding-sphere camera fit, Front/Top/Side presets, wireframe, raking light, `ResizeObserver`, and strict GPU disposal.
  - `src/template.js` & `src/style.css` — Scoped Tailwind CSS v4 (`.dark` / light-mode) accessible UI (`aria-pressed`, `aria-expanded`, `role="alert"`) with per-texture slot breakdown.
  - `src/sanitize.js` — `escapeHtml`, strict URL validation, and safe `.compressed.glb` filename helpers.

## Installation

```bash
npm install @micropasts/glb-compressor
```

## Usage Examples

### Vanilla ESM

```js
import { GlbCompressor } from '@micropasts/glb-compressor';
import '@micropasts/glb-compressor/style.css';

const compressor = new GlbCompressor('#app', {
  preset: 'balanced', // 'archival' | 'balanced' | 'web-fast'
  theme: 'system',    // 'light' | 'dark' | 'system'
  dracoDecoderPath: '/draco/',
  dracoEncoderPath: '/draco/',
  onCompress: (result) => {
    console.log(`Saved ${result.delta.sizeReductionPct.toFixed(1)}%`);
  },
});

// Programmatic API
// await compressor.compressFile(file);
// await compressor.compressUrl('/scans/amphora.glb');
// compressor.destroy();
```

### UMD (Script Tag)

```html
<link rel="stylesheet" href="./dist/glb-compressor.css" />
<div id="app"></div>
<script src="./dist/glb-compressor.umd.cjs"></script>
<script>
  const app = new window.GlbCompressor.GlbCompressor('#app', {
    preset: 'archival',
  });
</script>
```

### React

```jsx
import { useEffect, useRef } from 'react';
import { GlbCompressor } from '@micropasts/glb-compressor';
import '@micropasts/glb-compressor/style.css';

export function HeritageCompressor({ onCompress }) {
  const containerRef = useRef(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const instance = new GlbCompressor(containerRef.current, {
      preset: 'balanced',
      onCompress,
    });
    return () => instance.destroy();
  }, [onCompress]);

  return <div ref={containerRef} />;
}
```

### Vue 3

```vue
<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { GlbCompressor } from '@micropasts/glb-compressor';
import '@micropasts/glb-compressor/style.css';

const rootEl = ref(null);
let instance = null;

onMounted(() => {
  instance = new GlbCompressor(rootEl.value, { preset: 'balanced' });
});

onBeforeUnmount(() => {
  instance?.destroy();
});
</script>

<template>
  <div ref="rootEl" />
</template>
```

## Draco & KTX2 Self-Hosting

- **Meshopt & Simplification:** Bundled via `meshoptimizer` and work out-of-the-box with zero external WASM hosting.
- **Draco (`KHR_draco_mesh_compression`):** To decode Draco-compressed input `.glb` files or encode with Draco, host `draco_decoder.js` + `draco_decoder.wasm` (and `draco_encoder.js` + `draco_encoder.wasm`) locally and pass `dracoDecoderPath` / `dracoEncoderPath` (e.g. `'/draco/'`). If Draco encoding is selected without an encoder configured, the pipeline gracefully falls back to Meshopt and surfaces an inline notice.
- **KTX2 / Basis Universal (`KHR_texture_basisu`):** Pass a custom async `ktx2Encoder({ image, mimeType, width, height, maxSize, quality }) => Uint8Array` function if you have a local Basis Universal / `toktx` WASM encoder.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `R` | Reset camera to bounding-sphere fit |
| `W` | Toggle wireframe overlay |
| `M` | Cycle shading mode (Shaded → Clay → Normals) |
| `Space` | Play / pause turntable auto-rotate |
| `←` / `→` | Adjust split-curtain position (when divider focused) |

## Development & GitHub Pages Build

```bash
npm install
npm test            # Run Vitest unit tests
npm run dev         # Start local demo server
npm run build:lib   # Build ESM & UMD library in dist/
npm run build:docs  # Build static GitHub Pages demo in docs/
```

## AI-Assistance Disclosure

Portions of the initial architecture, code scaffolding, unit tests, and documentation in this repository were developed with AI coding assistance and reviewed/verified by maintainers.

## License

Licensed under the **MIT License**. See [LICENSE](./LICENSE) for details.
