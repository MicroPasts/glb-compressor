/**
 * @module glb-compressor
 * Thin public orchestrator (`GlbCompressor`) for client-side GLB upload,
 * inspection, Web Worker compression, batch `.zip` export, live comparison,
 * and download.
 * Licensed under MIT.
 */

import './style.css';
import {
  COMPRESSION_PRESETS,
  GlbPipelineError,
  applyPhotogrammetryCleanup,
  buildParadataSnippet,
  compressGlb,
  computeDeltaStats,
  computeMissingNormals,
  computeSha256Hex,
  convertSpecGlossToMetalRough,
  getPresetOptions,
  inspectGlb,
  normalizeCompressionOptions,
} from './pipeline.js';
import { PreviewViewer } from './preview-viewer.js';
import { CompressionWorkerClient } from './worker-client.js';
import { crc32, createZipArchive } from './zip.js';
import {
  exportDocumentToObj,
  exportDocumentToStl,
  exportGlbToObj,
  exportGlbToStl,
} from './exporters.js';
import {
  buildVoxelGlb,
  exportVoxelsToVox,
  voxelizeDocument,
  voxelizeGlb,
} from './voxelizer.js';
import {
  escapeHtml,
  formatBytes,
  sanitizeFilename,
  sanitizeUrl,
  toCompressedFilename,
} from './sanitize.js';
import { renderBatchQueue, renderMetricsSection, renderShell } from './template.js';
import {
  SUPPORTED_LOCALES,
  TRANSLATIONS,
  getLocaleDir,
  resolveLocale,
  t,
} from './i18n.js';

export {
  COMPRESSION_PRESETS,
  CompressionWorkerClient,
  GlbPipelineError,
  PreviewViewer,
  SUPPORTED_LOCALES,
  TRANSLATIONS,
  applyPhotogrammetryCleanup,
  buildParadataSnippet,
  buildVoxelGlb,
  compressGlb,
  computeDeltaStats,
  computeMissingNormals,
  computeSha256Hex,
  convertSpecGlossToMetalRough,
  crc32,
  createZipArchive,
  escapeHtml,
  exportDocumentToObj,
  exportDocumentToStl,
  exportGlbToObj,
  exportGlbToStl,
  exportVoxelsToVox,
  formatBytes,
  getLocaleDir,
  getPresetOptions,
  inspectGlb,
  normalizeCompressionOptions,
  resolveLocale,
  sanitizeFilename,
  sanitizeUrl,
  t,
  toCompressedFilename,
  voxelizeDocument,
  voxelizeGlb,
};

const SHADING_CYCLE = ['pbr', 'clay', 'normals', 'vertices'];

export class GlbCompressor {
  /**
   * @param {HTMLElement | string} target
   * @param {{
   *   title?: string,
   *   theme?: 'light' | 'dark' | 'system',
   *   preset?: 'archival' | 'balanced' | 'web-fast' | 'custom',
   *   autoCompress?: boolean,
   *   useWorker?: boolean,
   *   dracoDecoderPath?: string,
   *   dracoEncoderPath?: string,
   *   dracoDecoder?: unknown,
   *   dracoEncoder?: unknown,
   *   ktx2Encoder?: Function,
   *   onInspect?: (stats: any) => void,
   *   onCompress?: (result: any) => void,
   *   onBatchComplete?: (items: any[]) => void,
   *   onError?: (error: Error) => void,
   *   onProgress?: (update: { stage: string, percent: number, detail: string }) => void,
   * }} [options]
   */
  constructor(target, options = {}) {
    const el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el || !(el instanceof HTMLElement)) {
      throw new Error('GlbCompressor requires a valid target HTMLElement or CSS selector.');
    }

    this.container = el;
    this.locale = resolveLocale(options.locale || 'en');
    this.config = {
      title: options.title || '',
      theme: options.theme || 'system',
      autoCompress: options.autoCompress !== false,
      useWorker: options.useWorker !== false,
      dracoDecoderPath: options.dracoDecoderPath || '',
      dracoEncoderPath: options.dracoEncoderPath || '',
      dracoDecoder: options.dracoDecoder,
      dracoEncoder: options.dracoEncoder,
      ktx2Encoder: options.ktx2Encoder,
      onInspect: options.onInspect,
      onCompress: options.onCompress,
      onBatchComplete: options.onBatchComplete,
      onLocaleChange: options.onLocaleChange,
      onError: options.onError,
      onProgress: options.onProgress,
    };

    this.compressionOptions = normalizeCompressionOptions({
      preset: options.preset || 'balanced',
    });

    this.destroyed = false;
    this._jobGen = 0;
    this._abortController = null;
    this._downloadUrl = null;
    this._zipDownloadUrl = null;
    this._sourceBytes = null;
    this._sourceFilename = 'artifact.glb';
    this._lastInspectedStats = null;
    this._lastResult = null;
    this._lastVoxelResult = null;
    this._batchItems = [];
    this._isDraggingCurtain = false;
    this._listeners = [];
    this._workerClient = new CompressionWorkerClient();

    const initialDark =
      this.config.theme === 'dark' ||
      (this.config.theme === 'system' &&
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-color-scheme: dark)').matches);

    this.container.innerHTML = renderShell({
      title: this.config.title,
      dark: initialDark,
      locale: this.locale,
    });

    this.rootEl = this.container.querySelector('.glb-compressor-root');
    this._cacheElements();
    this._syncControlsFromOptions();

    this.viewer = new PreviewViewer(this.els.canvasMount, {
      dracoDecoderPath: this.config.dracoDecoderPath,
    });

    this._bindEvents();
  }

  _cacheElements() {
    const q = (sel) => this.rootEl.querySelector(sel);
    const qa = (sel) => Array.from(this.rootEl.querySelectorAll(sel));

    this.els = {
      dropzone: q('[data-dropzone]'),
      viewportStage: q('[data-viewport-stage]'),
      canvasMount: q('[data-canvas-mount]'),
      fileInput: q('[data-file-input]'),
      fileBadge: q('[data-file-badge]'),
      errorBanner: q('[data-error-banner]'),
      warningsBanner: q('[data-warnings-banner]'),
      presetDesc: q('[data-preset-desc]'),
      presetBtns: qa('[data-preset]'),
      advancedToggle: q('[data-action="toggle-advanced"]'),
      advancedPanel: q('[data-advanced-panel]'),
      advancedChevron: q('[data-advanced-chevron]'),
      dracoOpts: q('[data-draco-opts]'),
      optInputs: qa('[data-opt]'),
      compressBtn: q('[data-action="compress"]'),
      cancelBtn: q('[data-action="cancel"]'),
      progressWrap: q('[data-progress-wrap]'),
      progressText: q('[data-progress-text]'),
      progressPct: q('[data-progress-pct]'),
      progressBar: q('[data-progress-bar]'),
      batchPanel: q('[data-batch-panel]'),
      voxelToggle: q('[data-action="toggle-voxel"]'),
      voxelPanel: q('[data-voxel-panel]'),
      voxelChevron: q('[data-voxel-chevron]'),
      voxelResSelect: q('[data-voxel-res]'),
      voxelSolidCheck: q('[data-voxel-solid]'),
      voxelGenerateBtn: q('[data-action="generate-voxels"]'),
      voxelStats: q('[data-voxel-stats]'),
      downloadVoxBtn: q('[data-action="download-vox"]'),
      downloadVoxelGlbBtn: q('[data-action="download-voxel-glb"]'),
      emptyOverlay: q('[data-empty-overlay]'),
      curtainDivider: q('[data-curtain-divider]'),
      labelLeft: q('[data-label-left]'),
      labelRight: q('[data-label-right]'),
      compareModeBtns: qa('[data-compare-mode]'),
      shadingModeBtns: qa('[data-shading-mode]'),
      camPresetBtns: qa('[data-cam-preset]'),
      wireframeBtn: q('[data-toggle="wireframe"]'),
      rakingBtn: q('[data-toggle="raking"]'),
      rotateBtn: q('[data-toggle="rotate"]'),
      localeSelect: q('[data-action="select-locale"]'),
      themeBtn: q('[data-action="toggle-theme"]'),
      themeLabel: q('[data-theme-label]'),
      pickFileBtn: q('[data-action="pick-file"]'),
      metricsContainer: q('[data-metrics-container]'),
      downloadBtn: q('[data-action="download"]'),
      downloadStlBtn: q('[data-action="download-stl"]'),
      downloadObjBtn: q('[data-action="download-obj"]'),
      downloadZipBtn: q('[data-action="download-zip"]'),
      downloadLabel: q('[data-download-label]'),
    };
  }

  _on(target, event, handler, opts) {
    target.addEventListener(event, handler, opts);
    this._listeners.push(() => target.removeEventListener(event, handler, opts));
  }

  _bindEvents() {
    // File picker (single or multi-file batch)
    this._on(this.els.pickFileBtn, 'click', () => this.els.fileInput.click());
    this._on(this.els.fileInput, 'change', (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 1) {
        this.compressFile(files[0]).catch(() => {});
      } else if (files.length > 1) {
        this.compressBatch(files).catch(() => {});
      }
      e.target.value = '';
    });

    // Drag & drop on both dropzone and 3D viewport stage
    for (const zone of [this.els.dropzone, this.els.viewportStage]) {
      this._on(zone, 'dragover', (e) => {
        e.preventDefault();
        zone.classList.add('glb-drop-active');
      });
      this._on(zone, 'dragleave', () => {
        zone.classList.remove('glb-drop-active');
      });
      this._on(zone, 'drop', (e) => {
        e.preventDefault();
        zone.classList.remove('glb-drop-active');
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length === 1) {
          this.compressFile(files[0]).catch(() => {});
        } else if (files.length > 1) {
          this.compressBatch(files).catch(() => {});
        }
      });
    }

    // Batch item preview click delegation
    this._on(this.els.batchPanel, 'click', (e) => {
      const btn = e.target.closest?.('[data-batch-preview]');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-batch-preview'));
      const item = this._batchItems[idx];
      if (item && item.status === 'done') {
        this._previewBatchItem(item).catch(() => {});
      }
    });

    // Locale switcher
    if (this.els.localeSelect) {
      this._on(this.els.localeSelect, 'change', (e) => {
        this.setLocale(e.target.value);
      });
    }

    // Theme toggle
    this._on(this.els.themeBtn, 'click', () => {
      const isDark = this.rootEl.classList.contains('dark');
      this.setTheme(isDark ? 'light' : 'dark');
    });

    // Presets
    for (const btn of this.els.presetBtns) {
      this._on(btn, 'click', () => {
        const preset = btn.getAttribute('data-preset');
        if (preset) this.setPreset(preset);
      });
    }

    // Advanced collapsible toggle
    this._on(this.els.advancedToggle, 'click', () => {
      const expanded = this.els.advancedToggle.getAttribute('aria-expanded') === 'true';
      this.els.advancedToggle.setAttribute('aria-expanded', String(!expanded));
      this.els.advancedPanel.classList.toggle('hidden', expanded);
      this.els.advancedChevron.classList.toggle('rotate-180', !expanded);
    });

    // Voxel panel collapsible toggle & actions
    if (this.els.voxelToggle) {
      this._on(this.els.voxelToggle, 'click', () => {
        const expanded = this.els.voxelToggle.getAttribute('aria-expanded') === 'true';
        this.els.voxelToggle.setAttribute('aria-expanded', String(!expanded));
        this.els.voxelPanel.classList.toggle('hidden', expanded);
        this.els.voxelChevron.classList.toggle('rotate-180', !expanded);
      });
    }
    this._on(this.els.voxelGenerateBtn, 'click', () => {
      const resolution = Number(this.els.voxelResSelect?.value || 32);
      const solid = Boolean(this.els.voxelSolidCheck?.checked);
      this.generateVoxels({ resolution, solid }).catch(() => {});
    });
    this._on(this.els.downloadVoxBtn, 'click', () => this.downloadVox());
    this._on(this.els.downloadVoxelGlbBtn, 'click', () => this.downloadVoxelGlb());

    // Parameter controls
    for (const input of this.els.optInputs) {
      this._on(input, 'input', () => this._readOptionsFromControls());
      this._on(input, 'change', () => this._readOptionsFromControls());
    }

    // Compress & Cancel buttons
    this._on(this.els.compressBtn, 'click', () => {
      if (this._sourceBytes) {
        this.recompress().catch(() => {});
      }
    });
    this._on(this.els.cancelBtn, 'click', () => this.cancel());

    // Comparison view modes
    for (const btn of this.els.compareModeBtns) {
      this._on(btn, 'click', () => {
        const mode = btn.getAttribute('data-compare-mode');
        if (mode) this._setCompareMode(mode);
      });
    }

    // Shading modes (Shaded / Clay / Normals)
    for (const btn of this.els.shadingModeBtns) {
      this._on(btn, 'click', () => {
        const mode = btn.getAttribute('data-shading-mode');
        if (mode) this.setShadingMode(mode);
      });
    }

    // Camera presets
    for (const btn of this.els.camPresetBtns) {
      this._on(btn, 'click', () => {
        const preset = btn.getAttribute('data-cam-preset');
        if (preset) this.viewer.setCameraPreset(preset);
      });
    }

    // Inspection toggles
    this._on(this.els.wireframeBtn, 'click', () => this._toggleWireframe());
    this._on(this.els.rakingBtn, 'click', () => this._toggleRakingLight());
    this._on(this.els.rotateBtn, 'click', () => this._toggleAutoRotate());

    // Split curtain pointer & keyboard drag
    this._on(this.els.curtainDivider, 'pointerdown', (e) => {
      e.preventDefault();
      this._isDraggingCurtain = true;
      this.els.curtainDivider.setPointerCapture?.(e.pointerId);
    });
    this._on(window, 'pointermove', (e) => {
      if (!this._isDraggingCurtain) return;
      const rect = this.els.viewportStage.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = (e.clientX - rect.left) / rect.width;
      this._setCurtainRatio(ratio);
    });
    this._on(window, 'pointerup', () => {
      this._isDraggingCurtain = false;
    });
    this._on(this.els.curtainDivider, 'keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.02;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this._setCurtainRatio(this.viewer.curtainRatio - step);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this._setCurtainRatio(this.viewer.curtainRatio + step);
      }
    });

    // Download single, STL/OBJ, & batch zip
    this._on(this.els.downloadBtn, 'click', () => this.downloadCompressed());
    this._on(this.els.downloadStlBtn, 'click', () => this.downloadStl().catch(() => {}));
    this._on(this.els.downloadObjBtn, 'click', () => this.downloadObj().catch(() => {}));
    this._on(this.els.downloadZipBtn, 'click', () => this.downloadBatchZip());

    // Keyboard shortcuts (r = reset camera, w = wireframe, m = cycle shading, Space = auto-rotate)
    this._on(window, 'keydown', (e) => {
      if (this.destroyed) return;
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }
      if (active && active !== document.body && !this.rootEl.contains(active)) {
        return;
      }

      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.viewer.setCameraPreset('reset');
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        this._toggleWireframe();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        const nextIdx = (SHADING_CYCLE.indexOf(this.viewer.shadingMode) + 1) % SHADING_CYCLE.length;
        this.setShadingMode(SHADING_CYCLE[nextIdx]);
      } else if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        this._toggleAutoRotate();
      }
    });
  }

  _syncControlsFromOptions() {
    const opts = this.compressionOptions;
    for (const btn of this.els.presetBtns) {
      const isSelected = btn.getAttribute('data-preset') === opts.preset;
      btn.setAttribute('aria-pressed', String(isSelected));
    }

    const presetKeyMap = {
      archival: 'presetArchival',
      balanced: 'presetBalanced',
      'web-fast': 'presetWebFast',
      custom: 'presetCustom',
    };
    this.els.presetDesc.textContent = t(
      this.locale,
      presetKeyMap[opts.preset] || 'presetCustom'
    );

    for (const input of this.els.optInputs) {
      const key = input.getAttribute('data-opt');
      if (!key || !(key in opts)) continue;
      if (input.type === 'checkbox') {
        input.checked = Boolean(opts[key]);
      } else {
        input.value = String(opts[key]);
      }
    }

    this.els.dracoOpts.classList.toggle('hidden', opts.geometryCodec !== 'draco');
    this._updateRangeLabels();
  }

  _readOptionsFromControls() {
    const raw = { preset: 'custom' };
    const numericSelects = new Set([
      'textureMaxSize',
      'normalTextureMaxSize',
      'targetMaxBytes',
      'targetMaxTriangles',
    ]);

    for (const input of this.els.optInputs) {
      const key = input.getAttribute('data-opt');
      if (!key) continue;
      if (input.type === 'checkbox') {
        raw[key] = input.checked;
      } else if (input.type === 'range' || input.type === 'number' || numericSelects.has(key)) {
        raw[key] = Number(input.value);
      } else {
        raw[key] = input.value;
      }
    }

    this.compressionOptions = normalizeCompressionOptions(raw);
    for (const btn of this.els.presetBtns) {
      btn.setAttribute('aria-pressed', 'false');
    }
    this.els.presetDesc.textContent = t(this.locale, 'presetCustom');
    this.els.dracoOpts.classList.toggle(
      'hidden',
      this.compressionOptions.geometryCodec !== 'draco'
    );
    this._updateRangeLabels();
  }

  _updateRangeLabels() {
    const simpLabel = this.rootEl.querySelector('[data-val-label="simplifyRatio"]');
    if (simpLabel) {
      simpLabel.textContent = `${Math.round(this.compressionOptions.simplifyRatio * 100)}%`;
    }
    const qualLabel = this.rootEl.querySelector('[data-val-label="textureQuality"]');
    if (qualLabel) {
      qualLabel.textContent = `${Math.round(this.compressionOptions.textureQuality * 100)}%`;
    }
  }

  _setCompareMode(mode) {
    this.viewer.setCompareMode(mode);
    for (const btn of this.els.compareModeBtns) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-compare-mode') === mode));
    }
    this._updateViewportOverlays();
  }

  /**
   * Switches surface shading mode (`'pbr'` | `'clay'` | `'normals'` | `'vertices'`).
   * @param {'pbr' | 'clay' | 'normals' | 'vertices'} mode
   */
  setShadingMode(mode) {
    this.viewer.setShadingMode(mode);
    for (const btn of this.els.shadingModeBtns) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-shading-mode') === mode));
    }
  }

  _setCurtainRatio(ratio) {
    this.viewer.setCurtainRatio(ratio);
    const pct = Math.round(this.viewer.curtainRatio * 100);
    this.els.curtainDivider.style.left = `${pct}%`;
    this.els.curtainDivider.setAttribute('aria-valuenow', String(pct));
  }

  _updateViewportOverlays() {
    const hasOriginal = Boolean(this.viewer.originalGroup);
    const hasBoth = Boolean(this.viewer.originalGroup && this.viewer.compressedGroup);
    const mode = this.viewer.compareMode;

    this.els.emptyOverlay.classList.toggle('hidden', hasOriginal);
    this.els.curtainDivider.classList.toggle('hidden', !(hasBoth && mode === 'curtain'));

    const showBothLabels = hasBoth && (mode === 'curtain' || mode === 'side-by-side');
    this.els.labelLeft.classList.toggle(
      'hidden',
      !(showBothLabels || (hasOriginal && mode === 'original'))
    );
    this.els.labelRight.classList.toggle(
      'hidden',
      !(showBothLabels || (hasBoth && mode === 'compressed'))
    );
  }

  _toggleWireframe() {
    const next = !this.viewer.wireframe;
    this.viewer.setWireframe(next);
    this.els.wireframeBtn.setAttribute('aria-pressed', String(next));
  }

  _toggleRakingLight() {
    const next = !this.viewer.rakingLight;
    this.viewer.setRakingLight(next);
    this.els.rakingBtn.setAttribute('aria-pressed', String(next));
  }

  _toggleAutoRotate() {
    const next = !this.viewer.autoRotate;
    this.viewer.setAutoRotate(next);
    this.els.rotateBtn.setAttribute('aria-pressed', String(next));
  }

  _showError(message) {
    this.els.errorBanner.textContent = message;
    this.els.errorBanner.classList.remove('hidden');
  }

  _clearError() {
    this.els.errorBanner.textContent = '';
    this.els.errorBanner.classList.add('hidden');
  }

  _showWarnings(warnings) {
    if (!warnings || warnings.length === 0) {
      this.els.warningsBanner.innerHTML = '';
      this.els.warningsBanner.classList.add('hidden');
      return;
    }
    this.els.warningsBanner.innerHTML = warnings
      .map((w) => `<p>• ${escapeHtml(w)}</p>`)
      .join('');
    this.els.warningsBanner.classList.remove('hidden');
  }

  _setProgress(active, percent = 0, detail = '') {
    this.els.progressWrap.classList.toggle('hidden', !active);
    this.els.cancelBtn.classList.toggle('hidden', !active);
    this.els.compressBtn.disabled = active || !this._sourceBytes;
    if (active) {
      const clamped = Math.min(100, Math.max(0, Math.round(percent)));
      this.els.progressText.textContent = detail;
      this.els.progressPct.textContent = `${clamped}%`;
      this.els.progressBar.style.width = `${clamped}%`;
    }
  }

  _renderBatchUI() {
    const html = renderBatchQueue(this._batchItems, this.locale);
    this.els.batchPanel.innerHTML = html;
    this.els.batchPanel.classList.toggle('hidden', !html);
    const completed = this._batchItems.filter((it) => it.status === 'done');
    this.els.downloadZipBtn.classList.toggle('hidden', completed.length < 2);
  }

  _revokeDownloadUrls() {
    if (this._downloadUrl) {
      URL.revokeObjectURL(this._downloadUrl);
      this._downloadUrl = null;
    }
    if (this._zipDownloadUrl) {
      URL.revokeObjectURL(this._zipDownloadUrl);
      this._zipDownloadUrl = null;
    }
  }

  /**
   * Switches the UI language live (ISO 639-1 code, e.g. `'en'`, `'es'`, `'fr'`,
   * `'de'`, `'it'`, `'ja'`, `'ar'`) and applies RTL direction for Arabic without
   * reloading the active 3D WebGL scene.
   * @param {string} localeCode
   */
  setLocale(localeCode) {
    this.locale = resolveLocale(localeCode);
    const dir = getLocaleDir(this.locale);

    this.rootEl.setAttribute('dir', dir);
    this.rootEl.setAttribute('lang', this.locale);
    this.els.emptyOverlay?.setAttribute('dir', dir);
    if (this.els.localeSelect) {
      this.els.localeSelect.value = this.locale;
      this.els.localeSelect.setAttribute('aria-label', t(this.locale, 'languageLabel'));
    }

    // Update all static & option i18n nodes in place
    for (const node of this.rootEl.querySelectorAll('[data-i18n]')) {
      const key = node.getAttribute('data-i18n');
      if (!key) continue;
      const nAttr = node.getAttribute('data-i18n-n');
      node.textContent = t(this.locale, key, nAttr ? { n: nAttr } : undefined);
    }

    // Update dynamic UI text
    const isDark = this.rootEl.classList.contains('dark');
    this.els.themeLabel.textContent = t(this.locale, isDark ? 'themeLight' : 'themeDark');

    const presetKeyMap = {
      archival: 'presetArchival',
      balanced: 'presetBalanced',
      'web-fast': 'presetWebFast',
      custom: 'presetCustom',
    };
    this.els.presetDesc.textContent = t(
      this.locale,
      presetKeyMap[this.compressionOptions.preset] || 'presetCustom'
    );

    if (this._lastResult) {
      this.els.downloadLabel.textContent = t(this.locale, 'downloadNamed', {
        name: this._lastResult.compressedFilename,
      });
      this.els.metricsContainer.innerHTML = renderMetricsSection(
        this._lastResult.beforeStats,
        this._lastResult.afterStats,
        this._lastResult.delta,
        this._lastResult.durationMs,
        this.locale
      );
    } else {
      this.els.downloadLabel.textContent = t(this.locale, 'downloadDefault');
      this.els.metricsContainer.innerHTML = renderMetricsSection(
        this._lastInspectedStats,
        null,
        null,
        null,
        this.locale
      );
    }

    this._renderBatchUI();
    this._renderVoxelStats();
    this.config.onLocaleChange?.(this.locale);
  }

  /**
   * Switches between `'light'` and `'dark'` scoped theme.
   * @param {'light' | 'dark'} theme
   */
  setTheme(theme) {
    const isDark = theme === 'dark';
    this.rootEl.classList.toggle('dark', isDark);
    this.els.themeBtn.setAttribute('aria-pressed', String(isDark));
    this.els.themeLabel.textContent = t(this.locale, isDark ? 'themeLight' : 'themeDark');
  }

  /**
   * Applies a named compression preset (`'archival'`, `'balanced'`, `'web-fast'`).
   * @param {string} presetName
   */
  setPreset(presetName) {
    this.compressionOptions = getPresetOptions(presetName);
    this._syncControlsFromOptions();
  }

  /**
   * Cancels any in-flight compression or fetch job (and terminates active worker).
   */
  cancel() {
    this._jobGen += 1;
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
    this._workerClient.terminate();
    this._setProgress(false);
  }

  /**
   * Loads a single `File` or `Blob`, previews it, and compresses it.
   */
  async compressFile(fileOrBlob, overrideOptions) {
    if (this.destroyed) return null;
    if (!(fileOrBlob instanceof Blob)) {
      const err = new GlbPipelineError('INVALID_INPUT', 'Expected a File or Blob instance.');
      this._showError(err.message);
      this.config.onError?.(err);
      return null;
    }

    this.cancel();
    this._batchItems = [];
    this._renderBatchUI();

    const gen = ++this._jobGen;
    const controller = new AbortController();
    this._abortController = controller;

    this._clearError();
    this._showWarnings([]);

    const filename = sanitizeFilename(
      'name' in fileOrBlob && typeof fileOrBlob.name === 'string'
        ? fileOrBlob.name
        : 'artifact.glb',
      'artifact.glb'
    );

    try {
      this._setProgress(true, 4, `Reading ${filename}...`);
      const buffer = await fileOrBlob.arrayBuffer();
      if (this.destroyed || gen !== this._jobGen) return null;

      const bytes = new Uint8Array(buffer);
      this._sourceBytes = bytes;
      this._sourceFilename = filename;

      const inspected = await inspectGlb(bytes, {
        filename,
        dracoDecoder: this.config.dracoDecoder,
        dracoDecoderPath: this.config.dracoDecoderPath,
        signal: controller.signal,
      });
      if (this.destroyed || gen !== this._jobGen) return null;

      this._lastInspectedStats = inspected.stats;
      this.els.fileBadge.textContent = `${filename} (${formatBytes(bytes.byteLength)})`;
      this.els.fileBadge.classList.remove('hidden');
      this.els.compressBtn.disabled = false;
      this.els.downloadStlBtn.disabled = false;
      this.els.downloadObjBtn.disabled = false;
      this.els.voxelGenerateBtn.disabled = false;
      this._lastVoxelResult = null;
      this.els.downloadVoxBtn.disabled = true;
      this.els.downloadVoxelGlbBtn.disabled = true;
      this._renderVoxelStats();
      this.els.metricsContainer.innerHTML = renderMetricsSection(
        inspected.stats,
        null,
        null,
        null,
        this.locale
      );
      this.config.onInspect?.(inspected.stats);

      this.viewer.clearCompressed();
      await this.viewer.loadOriginal(bytes);
      if (this.destroyed || gen !== this._jobGen) return null;
      this._updateViewportOverlays();

      if (this.config.autoCompress || overrideOptions) {
        return await this._runCompression(gen, controller, overrideOptions);
      }

      this._setProgress(false);
      return null;
    } catch (err) {
      if (err?.name === 'AbortError' || this.destroyed || gen !== this._jobGen) {
        return null;
      }
      this._setProgress(false);
      const message = err instanceof Error ? err.message : String(err);
      this._showError(message);
      this.config.onError?.(err instanceof Error ? err : new Error(message));
      return null;
    }
  }

  /**
   * Compresses multiple `.glb` / `.gltf` files sequentially in a batch queue
   * and enables one-click `.zip` download of all compressed outputs.
   *
   * @param {Array<File | Blob>} files
   * @param {Record<string, unknown>} [overrideOptions]
   */
  async compressBatch(files, overrideOptions) {
    if (this.destroyed || !Array.isArray(files) || files.length === 0) return [];
    if (files.length === 1) {
      const single = await this.compressFile(files[0], overrideOptions);
      return single ? [single] : [];
    }

    this.cancel();
    const gen = ++this._jobGen;
    const controller = new AbortController();
    this._abortController = controller;
    this._clearError();
    this._showWarnings([]);

    const activeOptions = overrideOptions
      ? normalizeCompressionOptions({ ...this.compressionOptions, ...overrideOptions })
      : this.compressionOptions;

    this._batchItems = files.map((f, i) => ({
      file: f,
      filename: sanitizeFilename(
        'name' in f && typeof f.name === 'string' ? f.name : `artifact_${i + 1}.glb`,
        `artifact_${i + 1}.glb`
      ),
      status: 'queued',
      beforeBytes: f.size || 0,
      afterBytes: 0,
      reductionPct: 0,
      sourceBytes: null,
      result: null,
      error: null,
    }));

    this.els.fileBadge.textContent = t(this.locale, 'filesQueued', { count: files.length });
    this.els.fileBadge.classList.remove('hidden');
    this._renderBatchUI();

    for (let i = 0; i < this._batchItems.length; i++) {
      if (this.destroyed || gen !== this._jobGen) return [];
      const item = this._batchItems[i];
      item.status = 'running';
      this._renderBatchUI();

      try {
        const bytes = new Uint8Array(await item.file.arrayBuffer());
        if (this.destroyed || gen !== this._jobGen) return [];
        item.sourceBytes = bytes;
        item.beforeBytes = bytes.byteLength;

        const res = await this._workerClient.compress(bytes, activeOptions, {
          useWorker: this.config.useWorker,
          filename: item.filename,
          dracoDecoder: this.config.dracoDecoder,
          dracoEncoder: this.config.dracoEncoder,
          dracoDecoderPath: this.config.dracoDecoderPath,
          dracoEncoderPath: this.config.dracoEncoderPath,
          ktx2Encoder: this.config.ktx2Encoder,
          signal: controller.signal,
          onProgress: (update) => {
            if (this.destroyed || gen !== this._jobGen) return;
            const overall = ((i + update.percent / 100) / this._batchItems.length) * 100;
            this._setProgress(true, overall, `[${i + 1}/${this._batchItems.length}] ${item.filename}: ${update.detail}`);
            this.config.onProgress?.(update);
          },
        });

        if (this.destroyed || gen !== this._jobGen) return [];

        const compressedFilename = toCompressedFilename(item.filename);
        item.status = 'done';
        item.afterBytes = res.outputBytes.byteLength;
        item.reductionPct = res.delta.sizeReductionPct;
        item.result = {
          ...res,
          originalFilename: item.filename,
          compressedFilename,
        };
      } catch (err) {
        if (err?.name === 'AbortError' || this.destroyed || gen !== this._jobGen) {
          return [];
        }
        item.status = 'error';
        item.error = err instanceof Error ? err.message : String(err);
      }
      this._renderBatchUI();
    }

    this._setProgress(false);

    // Preview the first completed item in the 3D viewport
    const firstDone = this._batchItems.find((it) => it.status === 'done');
    if (firstDone) {
      await this._previewBatchItem(firstDone);
    }

    this.config.onBatchComplete?.(this._batchItems);
    return this._batchItems;
  }

  async _previewBatchItem(item) {
    if (this.destroyed || !item?.result || !item.sourceBytes) return;
    this._sourceBytes = item.sourceBytes;
    this._sourceFilename = item.filename;

    await this.viewer.loadOriginal(item.sourceBytes);
    await this.viewer.loadCompressed(item.result.outputBytes);
    if (this.destroyed) return;

    this._revokeDownloadUrls();
    const outputBlob = new Blob([item.result.outputBytes], { type: 'model/gltf-binary' });
    this._downloadUrl = URL.createObjectURL(outputBlob);

    this._lastResult = {
      ...item.result,
      blob: outputBlob,
      downloadUrl: this._downloadUrl,
    };

    this._showWarnings(item.result.warnings);
    this.els.metricsContainer.innerHTML = renderMetricsSection(
      item.result.beforeStats,
      item.result.afterStats,
      item.result.delta,
      item.result.durationMs,
      this.locale
    );
    this.els.compressBtn.disabled = false;
    this.els.downloadBtn.disabled = false;
    this.els.downloadStlBtn.disabled = false;
    this.els.downloadObjBtn.disabled = false;
    this.els.voxelGenerateBtn.disabled = false;
    this.els.downloadLabel.textContent = t(this.locale, 'downloadNamed', {
      name: item.result.compressedFilename,
    });
    this._updateViewportOverlays();
  }

  /**
   * Fetches a `.glb` / `.gltf` from a safe HTTP(S)/relative/blob URL and runs compression.
   */
  async compressUrl(rawUrl, overrideOptions) {
    if (this.destroyed) return null;
    const safeUrl = sanitizeUrl(rawUrl, { allowBlob: true, allowRelative: true });
    if (!safeUrl) {
      const err = new GlbPipelineError(
        'INVALID_URL',
        'Blocked invalid or unsafe URL. Only http(s), blob, or relative paths are allowed.'
      );
      this._showError(err.message);
      this.config.onError?.(err);
      return null;
    }

    this.cancel();
    const gen = ++this._jobGen;
    const controller = new AbortController();
    this._abortController = controller;
    this._clearError();

    try {
      this._setProgress(true, 5, 'Fetching remote GLB...');
      const res = await fetch(safeUrl, { signal: controller.signal });
      if (!res.ok) {
        throw new GlbPipelineError(
          'FETCH_FAILED',
          `Failed to load GLB from URL (HTTP ${res.status}).`
        );
      }
      const blob = await res.blob();
      if (this.destroyed || gen !== this._jobGen) return null;

      const urlPath = safeUrl.split('?')[0].split('#')[0];
      const inferredName = sanitizeFilename(urlPath.split('/').pop() || 'remote.glb', 'remote.glb');
      const file =
        typeof File !== 'undefined' ? new File([blob], inferredName, { type: blob.type }) : blob;
      return await this.compressFile(file, overrideOptions);
    } catch (err) {
      if (err?.name === 'AbortError' || this.destroyed || gen !== this._jobGen) {
        return null;
      }
      this._setProgress(false);
      const message = err instanceof Error ? err.message : String(err);
      this._showError(message);
      this.config.onError?.(err instanceof Error ? err : new Error(message));
      return null;
    }
  }

  /**
   * Re-runs compression on the currently loaded source model with current (or overridden) options.
   */
  async recompress(overrideOptions) {
    if (this.destroyed || !this._sourceBytes) return null;
    this.cancel();
    const gen = ++this._jobGen;
    const controller = new AbortController();
    this._abortController = controller;
    this._clearError();
    this._showWarnings([]);

    try {
      return await this._runCompression(gen, controller, overrideOptions);
    } catch (err) {
      if (err?.name === 'AbortError' || this.destroyed || gen !== this._jobGen) {
        return null;
      }
      this._setProgress(false);
      const message = err instanceof Error ? err.message : String(err);
      this._showError(message);
      this.config.onError?.(err instanceof Error ? err : new Error(message));
      return null;
    }
  }

  async _runCompression(gen, controller, overrideOptions) {
    const activeOptions = overrideOptions
      ? normalizeCompressionOptions({ ...this.compressionOptions, ...overrideOptions })
      : this.compressionOptions;

    const result = await this._workerClient.compress(this._sourceBytes, activeOptions, {
      useWorker: this.config.useWorker,
      filename: this._sourceFilename,
      dracoDecoder: this.config.dracoDecoder,
      dracoEncoder: this.config.dracoEncoder,
      dracoDecoderPath: this.config.dracoDecoderPath,
      dracoEncoderPath: this.config.dracoEncoderPath,
      ktx2Encoder: this.config.ktx2Encoder,
      signal: controller.signal,
      onProgress: (update) => {
        if (this.destroyed || gen !== this._jobGen) return;
        this._setProgress(true, update.percent, update.detail);
        this.config.onProgress?.(update);
      },
    });

    if (this.destroyed || gen !== this._jobGen) return null;

    await this.viewer.loadCompressed(result.outputBytes);
    if (this.destroyed || gen !== this._jobGen) return null;

    this._revokeDownloadUrls();
    const outputBlob = new Blob([result.outputBytes], { type: 'model/gltf-binary' });
    this._downloadUrl = URL.createObjectURL(outputBlob);

    const compressedFilename = toCompressedFilename(this._sourceFilename);
    this._lastResult = {
      ...result,
      originalFilename: this._sourceFilename,
      compressedFilename,
      blob: outputBlob,
      downloadUrl: this._downloadUrl,
    };

    this._showWarnings(result.warnings);
    this.els.metricsContainer.innerHTML = renderMetricsSection(
      result.beforeStats,
      result.afterStats,
      result.delta,
      result.durationMs,
      this.locale
    );
    this.els.downloadBtn.disabled = false;
    this.els.downloadStlBtn.disabled = false;
    this.els.downloadObjBtn.disabled = false;
    this.els.downloadLabel.textContent = t(this.locale, 'downloadNamed', {
      name: compressedFilename,
    });
    this._setProgress(false);
    this._updateViewportOverlays();

    this.config.onCompress?.(this._lastResult);
    return this._lastResult;
  }

  /**
   * Triggers a browser download of the last compressed `.glb`.
   */
  downloadCompressed() {
    if (!this._lastResult || !this._downloadUrl) return;
    const a = document.createElement('a');
    a.href = this._downloadUrl;
    a.download = this._lastResult.compressedFilename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /**
   * Exports the active compressed (or original) model as a binary `.stl` file
   * and triggers a browser download.
   */
  async downloadStl() {
    const bytes = this._lastResult?.outputBytes || this._sourceBytes;
    if (!bytes) return null;

    try {
      const stlBytes = await exportGlbToStl(bytes, {
        dracoDecoder: this.config.dracoDecoder,
        dracoDecoderPath: this.config.dracoDecoderPath,
      });
      const filename = toCompressedFilename(this._sourceFilename, '.stl');
      const blob = new Blob([stlBytes], { type: 'model/stl' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return stlBytes;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._showError(message);
      this.config.onError?.(err instanceof Error ? err : new Error(message));
      return null;
    }
  }

  /**
   * Exports the active compressed (or original) model as a Wavefront `.obj` file
   * and triggers a browser download.
   */
  async downloadObj() {
    const bytes = this._lastResult?.outputBytes || this._sourceBytes;
    if (!bytes) return null;

    try {
      const objText = await exportGlbToObj(bytes, {
        dracoDecoder: this.config.dracoDecoder,
        dracoDecoderPath: this.config.dracoDecoderPath,
      });
      const filename = toCompressedFilename(this._sourceFilename, '.obj');
      const blob = new Blob([objText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return objText;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._showError(message);
      this.config.onError?.(err instanceof Error ? err : new Error(message));
      return null;
    }
  }

  /**
   * Packages all completed batch items into a `.zip` archive and triggers download.
   */
  downloadBatchZip(zipName = 'compressed_scans.zip') {
    const entries = this._batchItems
      .filter((it) => it.status === 'done' && it.result?.outputBytes)
      .map((it) => ({
        name: it.result.compressedFilename,
        data: it.result.outputBytes,
      }));
    if (entries.length === 0) return;

    if (this._zipDownloadUrl) {
      URL.revokeObjectURL(this._zipDownloadUrl);
      this._zipDownloadUrl = null;
    }

    const zipBytes = createZipArchive(entries);
    const blob = new Blob([zipBytes], { type: 'application/zip' });
    this._zipDownloadUrl = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = this._zipDownloadUrl;
    a.download = sanitizeFilename(zipName, 'compressed_scans.zip');
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  _renderVoxelStats() {
    if (!this.els.voxelStats) return;
    if (!this._lastVoxelResult) {
      this.els.voxelStats.textContent = '';
      this.els.voxelStats.classList.add('hidden');
      return;
    }
    const { grid } = this._lastVoxelResult;
    this.els.voxelStats.textContent = t(this.locale, 'voxelStats', {
      count: grid.voxelCount.toLocaleString('en-US'),
      x: grid.dimX,
      y: grid.dimY,
      z: grid.dimZ,
    });
    this.els.voxelStats.classList.remove('hidden');
  }

  /**
   * Voxelizes the active model, previews the voxelized mesh in the right-hand
   * comparison viewport, and enables `.vox` and `.voxels.glb` downloads.
   *
   * @param {{ resolution?: number, solid?: boolean }} [opts]
   */
  async generateVoxels(opts = {}) {
    const bytes = this._lastResult?.outputBytes || this._sourceBytes;
    if (this.destroyed || !bytes) return null;

    this._clearError();
    this.els.voxelGenerateBtn.disabled = true;

    try {
      const voxelResult = await voxelizeGlb(bytes, {
        resolution: opts.resolution || Number(this.els.voxelResSelect?.value || 32),
        solid: opts.solid !== undefined ? opts.solid : Boolean(this.els.voxelSolidCheck?.checked),
        dracoDecoder: this.config.dracoDecoder,
        dracoDecoderPath: this.config.dracoDecoderPath,
      });
      if (this.destroyed) return null;

      this._lastVoxelResult = voxelResult;
      this.els.downloadVoxBtn.disabled = false;
      this.els.downloadVoxelGlbBtn.disabled = false;
      this._renderVoxelStats();

      // Preview the voxelized GLB live against the original scan
      await this.viewer.loadCompressed(voxelResult.glbBytes);
      if (!this.destroyed) {
        this._updateViewportOverlays();
      }
      return voxelResult;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._showError(message);
      this.config.onError?.(err instanceof Error ? err : new Error(message));
      return null;
    } finally {
      if (!this.destroyed) {
        this.els.voxelGenerateBtn.disabled = !this._sourceBytes;
      }
    }
  }

  /**
   * Triggers a browser download of the MagicaVoxel `.vox` file.
   */
  downloadVox() {
    if (!this._lastVoxelResult?.voxBytes) return;
    const filename = toCompressedFilename(this._sourceFilename, '.vox');
    const blob = new Blob([this._lastVoxelResult.voxBytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Triggers a browser download of the face-culled voxel `.voxels.glb` mesh.
   */
  downloadVoxelGlb() {
    if (!this._lastVoxelResult?.glbBytes) return;
    const filename = toCompressedFilename(this._sourceFilename, '.voxels.glb');
    const blob = new Blob([this._lastVoxelResult.glbBytes], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * Returns the most recent compression result object, if any.
   */
  getLastResult() {
    return this._lastResult;
  }

  /**
   * Cancels in-flight jobs, terminates workers, revokes object URLs, removes listeners,
   * and disposes WebGL resources.
   */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancel();
    this._revokeDownloadUrls();

    for (const off of this._listeners) {
      off();
    }
    this._listeners = [];

    if (this.viewer) {
      this.viewer.destroy();
      this.viewer = null;
    }

    this._sourceBytes = null;
    this._lastResult = null;
    this._lastVoxelResult = null;
    this._batchItems = [];
    this.container.innerHTML = '';
  }
}

export default GlbCompressor;
