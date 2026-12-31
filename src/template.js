/**
 * @module template
 * Accessible, localized (LTR & RTL) Tailwind CSS v4 HTML templates for the GLB Compressor UI.
 * All dynamic strings are escaped via `escapeHtml`.
 * Licensed under MIT.
 */

import { escapeHtml, formatBytes, formatCount } from './sanitize.js';
import { COMPRESSION_PRESETS } from './pipeline.js';
import { SUPPORTED_LOCALES, getLocaleDir, resolveLocale, t } from './i18n.js';

const PRESET_I18N_KEYS = Object.freeze({
  archival: 'presetArchival',
  balanced: 'presetBalanced',
  'web-fast': 'presetWebFast',
  custom: 'presetCustom',
});

/**
 * Renders the main component shell with an ISO language switcher and full i18n hooks.
 * @param {{ title?: string, dark?: boolean, locale?: string }} [opts]
 * @returns {string}
 */
export function renderShell(opts = {}) {
  const locale = resolveLocale(opts.locale);
  const dir = getLocaleDir(locale);
  const tr = (key, vars) => escapeHtml(t(locale, key, vars));
  const title = opts.title ? escapeHtml(opts.title) : tr('appTitle');
  const darkClass = opts.dark ? 'dark' : '';
  const themePressed = opts.dark ? 'true' : 'false';

  const localeOptions = SUPPORTED_LOCALES.map(
    (loc) =>
      `<option value="${escapeHtml(loc.code)}"${loc.code === locale ? ' selected' : ''}>${escapeHtml(loc.iso)} · ${escapeHtml(loc.nativeName)}</option>`
  ).join('');

  const presetButtons = Object.values(COMPRESSION_PRESETS)
    .map((p) => {
      const i18nKey = PRESET_I18N_KEYS[p.preset] || 'presetBalanced';
      return `
      <button
        type="button"
        data-preset="${escapeHtml(p.preset)}"
        data-i18n="${i18nKey}"
        aria-pressed="${p.preset === 'balanced' ? 'true' : 'false'}"
        title="${escapeHtml(p.description)}"
        class="glb-preset-btn px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer
          border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-700 dark:text-slate-200
          hover:border-teal-500 dark:hover:border-teal-400
          aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white aria-[pressed=true]:border-teal-700
          dark:aria-[pressed=true]:bg-teal-600 dark:aria-[pressed=true]:border-teal-500"
      >
        ${tr(i18nKey)}
      </button>`;
    })
    .join('');

  return `
  <div class="glb-compressor-root ${darkClass} text-slate-900 dark:text-slate-100" dir="${dir}" lang="${escapeHtml(locale)}" tabindex="-1">
    <div class="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
      <!-- Top Bar -->
      <header class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-8 h-8 rounded-lg bg-teal-700 dark:bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-xs" aria-hidden="true">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 2L3 7l9 5 9-5-9-5z"/>
              <path d="M3 17l9 5 9-5"/>
              <path d="M3 12l9 5 9-5"/>
            </svg>
          </div>
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-tight truncate"${opts.title ? '' : ' data-i18n="appTitle"'}>${title}</h2>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate" data-i18n="subtitle">${tr('subtitle')}</p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <span class="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/60">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            <span data-i18n="localWorkerBadge">${tr('localWorkerBadge')}</span>
          </span>
          <!-- ISO Language Switcher -->
          <select
            data-action="select-locale"
            aria-label="${tr('languageLabel')}"
            class="px-2 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-teal-500 dark:hover:border-teal-400 transition-colors cursor-pointer"
          >
            ${localeOptions}
          </select>
          <button
            type="button"
            data-action="toggle-theme"
            aria-pressed="${themePressed}"
            aria-label="Toggle dark mode"
            class="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
          >
            <span data-theme-label>${opts.dark ? tr('themeLight') : tr('themeDark')}</span>
          </button>
        </div>
      </header>

      <!-- Main Workspace Grid -->
      <div class="grid grid-cols-1 lg:grid-cols-12">
        <!-- Left Controls Sidebar -->
        <aside class="lg:col-span-4 border-b lg:border-b-0 lg:border-e border-slate-200 dark:border-slate-800 p-4 space-y-4 bg-slate-50/40 dark:bg-slate-900/30">
          <!-- Upload Dropzone -->
          <div
            data-dropzone
            class="rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900/70 p-4 text-center transition-colors hover:border-teal-500 dark:hover:border-teal-400"
          >
            <input
              type="file"
              data-file-input
              multiple
              accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
              class="sr-only"
              aria-label="${tr('chooseFiles')}"
            />
            <div class="mx-auto w-9 h-9 rounded-full bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center mb-2" aria-hidden="true">
              <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="17 8 12 3 7 8"/>
                <line x1="12" y1="3" x2="12" y2="15"/>
              </svg>
            </div>
            <p class="text-xs font-medium text-slate-700 dark:text-slate-200" data-i18n="dropPrompt">${tr('dropPrompt')}</p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5" data-i18n="dropSub">${tr('dropSub')}</p>
            <button
              type="button"
              data-action="pick-file"
              data-i18n="chooseFiles"
              class="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white transition-colors cursor-pointer"
            >${tr('chooseFiles')}</button>
            <div data-file-badge class="hidden mt-3 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-700 dark:text-slate-200 truncate"></div>
          </div>

          <!-- Inline Error Alert -->
          <div
            data-error-banner
            role="alert"
            class="hidden rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/50 px-3 py-2.5 text-xs text-red-800 dark:text-red-200"
          ></div>

          <!-- Non-fatal Warnings -->
          <div
            data-warnings-banner
            class="hidden rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200 space-y-1"
          ></div>

          <!-- Preset Selector -->
          <section class="space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400" data-i18n="profileLabel">${tr('profileLabel')}</span>
              <span data-preset-desc class="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[190px]">${tr('presetBalanced')}</span>
            </div>
            <div class="grid grid-cols-3 gap-1.5">
              ${presetButtons}
            </div>
          </section>

          <!-- Collapsible Advanced Knobs -->
          <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 overflow-hidden">
            <button
              type="button"
              data-action="toggle-advanced"
              aria-expanded="true"
              class="w-full flex items-center justify-between px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
            >
              <span data-i18n="paramsHeading">${tr('paramsHeading')}</span>
              <svg data-advanced-chevron class="w-4 h-4 transition-transform rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            </button>
            <div data-advanced-panel class="px-3 pb-3 pt-1 space-y-3 border-t border-slate-100 dark:border-slate-800 text-xs">
              <!-- Geometry Codec -->
              <div class="space-y-1">
                <label class="block text-[11px] font-medium text-slate-600 dark:text-slate-300" data-i18n="geometryCodec">${tr('geometryCodec')}</label>
                <select data-opt="geometryCodec" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs">
                  <option value="none" selected data-i18n="codecNone">${tr('codecNone')}</option>
                  <option value="draco" data-i18n="codecDraco">${tr('codecDraco')}</option>
                  <option value="meshopt" data-i18n="codecMeshopt">${tr('codecMeshopt')}</option>
                </select>
              </div>

              <!-- Draco Quantization Bits -->
              <div data-draco-opts class="hidden grid grid-cols-3 gap-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
                <label class="space-y-0.5">
                  <span class="block text-[10px] text-slate-500 dark:text-slate-400" data-i18n="posBits">${tr('posBits')}</span>
                  <input type="number" data-opt="dracoQuantizePosition" min="8" max="16" value="14" class="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-xs" />
                </label>
                <label class="space-y-0.5">
                  <span class="block text-[10px] text-slate-500 dark:text-slate-400" data-i18n="normBits">${tr('normBits')}</span>
                  <input type="number" data-opt="dracoQuantizeNormal" min="6" max="16" value="10" class="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-xs" />
                </label>
                <label class="space-y-0.5">
                  <span class="block text-[10px] text-slate-500 dark:text-slate-400" data-i18n="uvBits">${tr('uvBits')}</span>
                  <input type="number" data-opt="dracoQuantizeTexcoord" min="8" max="16" value="12" class="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-xs" />
                </label>
              </div>

              <!-- Weld & Quantize -->
              <div class="grid grid-cols-2 gap-2">
                <label class="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" data-opt="weld" checked class="rounded border-slate-300 dark:border-slate-600" />
                  <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="weldVertices">${tr('weldVertices')}</span>
                </label>
                <label class="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" data-opt="quantize" class="rounded border-slate-300 dark:border-slate-600" />
                  <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="quantize">${tr('quantize')}</span>
                </label>
              </div>

              <!-- Mesh Decimation / Simplify -->
              <div class="space-y-1">
                <div class="flex items-center justify-between text-[11px]">
                  <label class="font-medium text-slate-600 dark:text-slate-300" data-i18n="simplifyRatio">${tr('simplifyRatio')}</label>
                  <span data-val-label="simplifyRatio" class="font-mono text-slate-500 dark:text-slate-400">100%</span>
                </div>
                <input type="range" data-opt="simplifyRatio" min="0.1" max="1" step="0.05" value="1" class="w-full" />
              </div>

              <!-- Texture Max Resolution, Normal Map Cap & Format -->
              <div class="grid grid-cols-2 gap-2">
                <div class="space-y-1">
                  <label class="block text-[11px] font-medium text-slate-600 dark:text-slate-300" data-i18n="albedoMaxRes">${tr('albedoMaxRes')}</label>
                  <select data-opt="textureMaxSize" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs">
                    <option value="0" data-i18n="originalRes">${tr('originalRes')}</option>
                    <option value="4096">4096 px</option>
                    <option value="2048" selected>2048 px</option>
                    <option value="1024">1024 px</option>
                    <option value="512">512 px</option>
                  </select>
                </div>
                <div class="space-y-1">
                  <label class="block text-[11px] font-medium text-slate-600 dark:text-slate-300" data-i18n="normalCap">${tr('normalCap')}</label>
                  <select data-opt="normalTextureMaxSize" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs">
                    <option value="0" selected data-i18n="sameAsAlbedo">${tr('sameAsAlbedo')}</option>
                    <option value="2048">2048 px</option>
                    <option value="1024">1024 px</option>
                    <option value="512">512 px</option>
                  </select>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div class="space-y-1">
                  <label class="block text-[11px] font-medium text-slate-600 dark:text-slate-300" data-i18n="textureFormat">${tr('textureFormat')}</label>
                  <select data-opt="textureFormat" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs">
                    <option value="jpeg" selected>JPEG</option>
                    <option value="webp">WebP</option>
                    <option value="png">PNG</option>
                    <option value="keep" data-i18n="keepOriginal">${tr('keepOriginal')}</option>
                    <option value="ktx2">KTX2 / BasisU</option>
                  </select>
                </div>
                <div class="space-y-1">
                  <div class="flex items-center justify-between text-[11px]">
                    <label class="font-medium text-slate-600 dark:text-slate-300" data-i18n="quality">${tr('quality')}</label>
                    <span data-val-label="textureQuality" class="font-mono text-slate-500 dark:text-slate-400">85%</span>
                  </div>
                  <input type="range" data-opt="textureQuality" min="0.2" max="1" step="0.05" value="0.85" class="w-full mt-1" />
                </div>
              </div>

              <!-- Target Budgets -->
              <div class="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <span class="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400" data-i18n="targetBudgetHeading">${tr('targetBudgetHeading')}</span>
                <div class="grid grid-cols-2 gap-2">
                  <select data-opt="targetMaxBytes" aria-label="Target max file size" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs">
                    <option value="0" selected data-i18n="sizeOff">${tr('sizeOff')}</option>
                    <option value="2097152" data-i18n="underMb" data-i18n-n="2">${tr('underMb', { n: 2 })}</option>
                    <option value="5242880" data-i18n="underMb" data-i18n-n="5">${tr('underMb', { n: 5 })}</option>
                    <option value="10485760" data-i18n="underMb" data-i18n-n="10">${tr('underMb', { n: 10 })}</option>
                    <option value="26214400" data-i18n="underMb" data-i18n-n="25">${tr('underMb', { n: 25 })}</option>
                  </select>
                  <select data-opt="targetMaxTriangles" aria-label="Target max triangle count" class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs">
                    <option value="0" selected data-i18n="trisOff">${tr('trisOff')}</option>
                    <option value="25000" data-i18n="maxTrisK" data-i18n-n="25">${tr('maxTrisK', { n: 25 })}</option>
                    <option value="50000" data-i18n="maxTrisK" data-i18n-n="50">${tr('maxTrisK', { n: 50 })}</option>
                    <option value="100000" data-i18n="maxTrisK" data-i18n-n="100">${tr('maxTrisK', { n: 100 })}</option>
                    <option value="250000" data-i18n="maxTrisK" data-i18n-n="250">${tr('maxTrisK', { n: 250 })}</option>
                  </select>
                </div>
              </div>

              <!-- Photogrammetry Spatial Cleanup & Viewer Compatibility -->
              <div class="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <span class="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400" data-i18n="scanCleanupHeading">${tr('scanCleanupHeading')}</span>
                <div class="grid grid-cols-1 gap-1.5">
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" data-opt="generateNormals" checked class="rounded border-slate-300 dark:border-slate-600" />
                    <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="generateNormals">${tr('generateNormals')}</span>
                  </label>
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" data-opt="convertSpecGloss" checked class="rounded border-slate-300 dark:border-slate-600" />
                    <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="convertSpecGloss">${tr('convertSpecGloss')}</span>
                  </label>
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" data-opt="centerToOrigin" class="rounded border-slate-300 dark:border-slate-600" />
                    <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="centerOrigin">${tr('centerOrigin')}</span>
                  </label>
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" data-opt="placeOnFloor" class="rounded border-slate-300 dark:border-slate-600" />
                    <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="placeOnFloor">${tr('placeOnFloor')}</span>
                  </label>
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" data-opt="normalizeScale" class="rounded border-slate-300 dark:border-slate-600" />
                    <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="normalizeScale">${tr('normalizeScale')}</span>
                  </label>
                </div>
              </div>

              <!-- Preserve Extras / Paradata -->
              <label class="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 cursor-pointer">
                <span class="text-[11px] font-medium text-slate-700 dark:text-slate-200" data-i18n="preserveExtras">${tr('preserveExtras')}</span>
                <input type="checkbox" data-opt="preserveExtras" checked class="rounded border-slate-300 dark:border-slate-600" />
              </label>
            </div>
          </section>

          <!-- Compress / Cancel Actions -->
          <div class="space-y-2">
            <div class="flex gap-2">
              <button
                type="button"
                data-action="compress"
                data-i18n="compressBtn"
                disabled
                class="flex-1 px-3 py-2 rounded-xl text-xs font-semibold bg-teal-700 hover:bg-teal-800 disabled:opacity-45 disabled:cursor-not-allowed text-white transition-colors cursor-pointer shadow-xs"
              >${tr('compressBtn')}</button>
              <button
                type="button"
                data-action="cancel"
                data-i18n="cancelBtn"
                class="hidden px-3 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
              >${tr('cancelBtn')}</button>
            </div>
            <!-- Progress Indicator -->
            <div data-progress-wrap class="hidden space-y-1" aria-live="polite">
              <div class="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
                <span data-progress-text>${tr('working')}</span>
                <span data-progress-pct class="font-mono">0%</span>
              </div>
              <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div data-progress-bar class="h-full bg-teal-600 dark:bg-teal-400 transition-all duration-150" style="width: 0%"></div>
              </div>
            </div>
          </div>

          <!-- Batch Queue Panel -->
          <section data-batch-panel class="hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-3 space-y-2"></section>

          <!-- Voxel Generator Panel -->
          <section class="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 overflow-hidden">
            <button
              type="button"
              data-action="toggle-voxel"
              aria-expanded="false"
              class="w-full flex items-center justify-between px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
            >
              <span data-i18n="voxelHeading">${tr('voxelHeading')}</span>
              <svg data-voxel-chevron class="w-4 h-4 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            </button>
            <div data-voxel-panel class="hidden px-3 pb-3 pt-2 space-y-2.5 border-t border-slate-100 dark:border-slate-800 text-xs">
              <div class="grid grid-cols-2 gap-2 items-center">
                <label class="text-[11px] font-medium text-slate-600 dark:text-slate-300" data-i18n="voxelResolution">${tr('voxelResolution')}</label>
                <select data-voxel-res class="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs">
                  <option value="16">16³</option>
                  <option value="32" selected>32³</option>
                  <option value="48">48³</option>
                  <option value="64">64³</option>
                  <option value="96">96³</option>
                </select>
              </div>
              <label class="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" data-voxel-solid class="rounded border-slate-300 dark:border-slate-600" />
                <span class="text-[11px] text-slate-700 dark:text-slate-200" data-i18n="voxelSolid">${tr('voxelSolid')}</span>
              </label>
              <button
                type="button"
                data-action="generate-voxels"
                data-i18n="voxelGenerate"
                disabled
                class="w-full px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-700 hover:bg-indigo-800 disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
              >${tr('voxelGenerate')}</button>
              <div data-voxel-stats class="hidden text-[11px] font-mono text-slate-600 dark:text-slate-300 text-center"></div>
              <div class="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-action="download-vox"
                  data-i18n="voxelDownloadVox"
                  disabled
                  class="px-2 py-1.5 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >${tr('voxelDownloadVox')}</button>
                <button
                  type="button"
                  data-action="download-voxel-glb"
                  data-i18n="voxelDownloadGlb"
                  disabled
                  class="px-2 py-1.5 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >${tr('voxelDownloadGlb')}</button>
              </div>
            </div>
          </section>
        </aside>

        <!-- Right Comparison Viewport & Metrics -->
        <main class="lg:col-span-8 flex flex-col">
          <!-- 3D Viewport Toolbar -->
          <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 text-[11px]">
            <!-- Comparison Mode -->
            <div class="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5" role="group" aria-label="Comparison view mode">
              <button type="button" data-compare-mode="curtain" data-i18n="compareSplit" aria-pressed="true" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white">${tr('compareSplit')}</button>
              <button type="button" data-compare-mode="side-by-side" data-i18n="compareSideBySide" aria-pressed="false" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white">${tr('compareSideBySide')}</button>
              <button type="button" data-compare-mode="original" data-i18n="compareOriginal" aria-pressed="false" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white">${tr('compareOriginal')}</button>
              <button type="button" data-compare-mode="compressed" data-i18n="compareCompressed" aria-pressed="false" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white">${tr('compareCompressed')}</button>
            </div>

            <!-- Shading Mode -->
            <div class="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5" role="group" aria-label="Surface shading mode">
              <button type="button" data-shading-mode="pbr" data-i18n="shadingShaded" aria-pressed="true" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-slate-900 aria-[pressed=true]:text-white dark:aria-[pressed=true]:bg-slate-100 dark:aria-[pressed=true]:text-slate-900">${tr('shadingShaded')}</button>
              <button type="button" data-shading-mode="clay" data-i18n="shadingClay" aria-pressed="false" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-slate-900 aria-[pressed=true]:text-white dark:aria-[pressed=true]:bg-slate-100 dark:aria-[pressed=true]:text-slate-900">${tr('shadingClay')}</button>
              <button type="button" data-shading-mode="normals" data-i18n="shadingNormals" aria-pressed="false" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-slate-900 aria-[pressed=true]:text-white dark:aria-[pressed=true]:bg-slate-100 dark:aria-[pressed=true]:text-slate-900">${tr('shadingNormals')}</button>
              <button type="button" data-shading-mode="vertices" data-i18n="shadingVertices" aria-pressed="false" class="px-2 py-1 rounded-md font-medium cursor-pointer aria-[pressed=true]:bg-slate-900 aria-[pressed=true]:text-white dark:aria-[pressed=true]:bg-slate-100 dark:aria-[pressed=true]:text-slate-900">${tr('shadingVertices')}</button>
            </div>

            <!-- Camera & Inspection Controls -->
            <div class="flex flex-wrap items-center gap-1">
              <button type="button" data-cam-preset="front" data-i18n="camFront" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer">${tr('camFront')}</button>
              <button type="button" data-cam-preset="top" data-i18n="camTop" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer">${tr('camTop')}</button>
              <button type="button" data-cam-preset="side" data-i18n="camSide" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer">${tr('camSide')}</button>
              <button type="button" data-cam-preset="reset" data-i18n="camReset" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer">${tr('camReset')}</button>
              <span class="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-0.5" aria-hidden="true"></span>
              <button type="button" data-toggle="wireframe" data-i18n="toggleWireframe" aria-pressed="false" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white aria-[pressed=true]:border-teal-700">${tr('toggleWireframe')}</button>
              <button type="button" data-toggle="raking" data-i18n="toggleRaking" aria-pressed="false" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer aria-[pressed=true]:bg-amber-600 aria-[pressed=true]:text-white aria-[pressed=true]:border-amber-600">${tr('toggleRaking')}</button>
              <button type="button" data-toggle="rotate" data-i18n="toggleRotate" aria-pressed="false" class="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer aria-[pressed=true]:bg-teal-700 aria-[pressed=true]:text-white aria-[pressed=true]:border-teal-700">${tr('toggleRotate')}</button>
            </div>
          </div>

          <!-- 3D Comparison Canvas Stage (kept LTR so WebGL scissor left/right matches labels) -->
          <div data-viewport-stage dir="ltr" class="glb-viewport-surface relative h-[340px] sm:h-[400px] w-full select-none overflow-hidden">
            <div data-canvas-mount class="absolute inset-0"></div>

            <!-- Empty State Overlay -->
            <div data-empty-overlay dir="${dir}" class="absolute inset-0 flex flex-col items-center justify-center p-6 text-center pointer-events-none">
              <div class="rounded-2xl bg-white/80 dark:bg-slate-900/80 backdrop-blur-xs border border-slate-200/80 dark:border-slate-700/80 px-5 py-4 max-w-xs shadow-xs">
                <p class="text-xs font-semibold text-slate-700 dark:text-slate-200" data-i18n="emptyTitle">${tr('emptyTitle')}</p>
                <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-1" data-i18n="emptyDesc">${tr('emptyDesc')}</p>
              </div>
            </div>

            <!-- Split Curtain Divider -->
            <div
              data-curtain-divider
              role="slider"
              tabindex="0"
              aria-label="Comparison split curtain position"
              aria-valuemin="2"
              aria-valuemax="98"
              aria-valuenow="50"
              class="glb-curtain-divider hidden"
              style="left: 50%;"
            >
              <div class="glb-curtain-handle" aria-hidden="true">
                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="8 7 3 12 8 17"/>
                  <polyline points="16 7 21 12 16 17"/>
                </svg>
              </div>
            </div>

            <!-- Viewport Corner Labels -->
            <span data-label-left data-i18n="labelOriginal" class="hidden pointer-events-none absolute bottom-3 left-3 z-10 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-900/75 text-white backdrop-blur-xs">${tr('labelOriginal')}</span>
            <span data-label-right data-i18n="labelCompressed" class="hidden pointer-events-none absolute bottom-3 right-3 z-10 px-2 py-0.5 rounded-md text-[11px] font-medium bg-teal-800/85 text-white backdrop-blur-xs">${tr('labelCompressed')}</span>
          </div>

          <!-- Metrics & Export Footer -->
          <div class="p-4 space-y-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
            <!-- Summary Delta Cards + Table + Texture Breakdown -->
            <div data-metrics-container>
              <p class="text-xs text-slate-500 dark:text-slate-400" data-i18n="metricsPlaceholder">${tr('metricsPlaceholder')}</p>
            </div>

            <!-- Download Actions -->
            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div class="text-[11px] text-slate-500 dark:text-slate-400">
                <span data-i18n="shortcutsLabel">${tr('shortcutsLabel')}</span>
                <kbd class="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">R</kbd> <span data-i18n="shortcutReset">${tr('shortcutReset')}</span> ·
                <kbd class="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">W</kbd> <span data-i18n="shortcutWireframe">${tr('shortcutWireframe')}</span> ·
                <kbd class="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">M</kbd> <span data-i18n="shortcutShading">${tr('shortcutShading')}</span> ·
                <kbd class="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">Space</kbd> <span data-i18n="shortcutRotate">${tr('shortcutRotate')}</span>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-action="download-zip"
                  data-i18n="downloadBatchZip"
                  class="hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-700 hover:bg-teal-800 text-white transition-colors cursor-pointer shadow-xs"
                >${tr('downloadBatchZip')}</button>
                <button
                  type="button"
                  data-action="download-stl"
                  data-i18n="downloadStl"
                  disabled
                  title="Export mesh as binary .stl"
                  class="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >${tr('downloadStl')}</button>
                <button
                  type="button"
                  data-action="download-obj"
                  data-i18n="downloadObj"
                  disabled
                  title="Export mesh as Wavefront .obj"
                  class="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >${tr('downloadObj')}</button>
                <button
                  type="button"
                  data-action="download"
                  disabled
                  class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer shadow-xs"
                >
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="7 10 12 15 17 10"/>
                    <line x1="12" y1="15" x2="12" y2="3"/>
                  </svg>
                  <span data-download-label>${tr('downloadDefault')}</span>
                </button>
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  </div>`;
}

/**
 * Renders the localized batch queue summary and per-file list.
 * @param {Array<any>} items
 * @param {string} [locale='en']
 */
export function renderBatchQueue(items, locale = 'en') {
  if (!items || items.length < 2) return '';
  const tr = (key, vars) => escapeHtml(t(locale, key, vars));

  const doneItems = items.filter((it) => it.status === 'done');
  const totalBefore = doneItems.reduce((sum, it) => sum + (it.beforeBytes || 0), 0);
  const totalAfter = doneItems.reduce((sum, it) => sum + (it.afterBytes || 0), 0);
  const totalPct = totalBefore > 0 ? ((totalBefore - totalAfter) / totalBefore) * 100 : 0;

  const listHtml = items
    .map((item, idx) => {
      const badge =
        item.status === 'done'
          ? `<span class="text-emerald-700 dark:text-emerald-400 font-mono">-${Math.max(0, item.reductionPct).toFixed(0)}%</span>`
          : item.status === 'running'
            ? `<span class="text-teal-700 dark:text-teal-400">${tr('batchRunning')}</span>`
            : item.status === 'error'
              ? `<span class="text-red-600 dark:text-red-400" title="${escapeHtml(item.error || '')}">${tr('batchError')}</span>`
              : `<span class="text-slate-400">${tr('batchQueued')}</span>`;

      const clickable = item.status === 'done' ? `data-batch-preview="${idx}"` : '';
      return `
        <button
          type="button"
          ${clickable}
          class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-start text-[11px] border border-slate-100 dark:border-slate-800 ${item.status === 'done' ? 'hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer' : 'cursor-default opacity-80'}"
        >
          <span class="truncate font-medium text-slate-700 dark:text-slate-200">${escapeHtml(item.filename)}</span>
          <span class="shrink-0 flex items-center gap-1.5">
            ${item.afterBytes ? `<span class="font-mono text-[10px] text-slate-500">${escapeHtml(formatBytes(item.afterBytes))}</span>` : ''}
            ${badge}
          </span>
        </button>`;
    })
    .join('');

  return `
    <div class="flex items-center justify-between gap-2">
      <span class="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
        ${tr('batchQueueTitle', { done: doneItems.length, total: items.length })}
      </span>
      ${
        doneItems.length > 0
          ? `<span class="text-[11px] font-mono text-emerald-700 dark:text-emerald-400">${tr('batchSaved', { size: formatBytes(Math.max(0, totalBefore - totalAfter)), pct: totalPct.toFixed(1) })}</span>`
          : ''
      }
    </div>
    <div class="space-y-1 max-h-44 overflow-y-auto">${listHtml}</div>
  `;
}

/**
 * Renders the localized before/after metrics summary cards, detailed delta table, and texture breakdown.
 */
export function renderMetricsSection(before, after, delta, durationMs = null, locale = 'en') {
  const tr = (key, vars) => escapeHtml(t(locale, key, vars));

  if (!before) {
    return `<p class="text-xs text-slate-500 dark:text-slate-400" data-i18n="metricsPlaceholder">${tr('metricsPlaceholder')}</p>`;
  }

  const reductionStr = delta
    ? `${delta.sizeReductionPct >= 0 ? '-' : '+'}${Math.abs(delta.sizeReductionPct).toFixed(1)}%`
    : '—';
  const reductionTone =
    delta && delta.sizeReductionPct > 0
      ? 'text-emerald-700 dark:text-emerald-400'
      : 'text-slate-700 dark:text-slate-200';

  const vramReductionStr = delta
    ? `${delta.vramReductionPct >= 0 ? '-' : '+'}${Math.abs(delta.vramReductionPct).toFixed(1)}%`
    : '—';

  const extBefore = before.extensionsUsed.length ? before.extensionsUsed.join(', ') : t(locale, 'none');
  const extAfter = after
    ? after.extensionsUsed.length
      ? after.extensionsUsed.join(', ')
      : t(locale, 'none')
    : '—';

  const maxResBefore = before.maxTextureDimension ? `${before.maxTextureDimension}px` : '—';
  const maxResAfter = after
    ? after.maxTextureDimension
      ? `${after.maxTextureDimension}px`
      : '—'
    : '—';

  const rows = [
    [t(locale, 'rowFileSize'), formatBytes(before.byteSize), after ? formatBytes(after.byteSize) : '—', reductionStr],
    [
      t(locale, 'rowTriangles'),
      formatCount(before.triangleCount),
      after ? formatCount(after.triangleCount) : '—',
      delta ? `${delta.trianglesReductionPct > 0 ? '-' : ''}${Math.abs(delta.trianglesReductionPct).toFixed(1)}%` : '—',
    ],
    [
      t(locale, 'rowVertices'),
      formatCount(before.vertexCount),
      after ? formatCount(after.vertexCount) : '—',
      delta ? `${delta.verticesDelta <= 0 ? '' : '+'}${formatCount(delta.verticesDelta)}` : '—',
    ],
    [
      t(locale, 'rowDrawCalls'),
      `${formatCount(before.drawCalls)} / ${formatCount(before.meshCount)}`,
      after ? `${formatCount(after.drawCalls)} / ${formatCount(after.meshCount)}` : '—',
      delta && delta.drawCallsDelta !== 0 ? `${delta.drawCallsDelta > 0 ? '+' : ''}${delta.drawCallsDelta}` : '0',
    ],
    [
      t(locale, 'rowTextures'),
      `${before.textureCount} (${maxResBefore})`,
      after ? `${after.textureCount} (${maxResAfter})` : '—',
      after ? `${formatBytes(after.textureBytesTotal)} (${after.textureSharePct || 0}%)` : `${before.textureSharePct || 0}%`,
    ],
    [
      t(locale, 'rowVram'),
      formatBytes(before.estimatedVramBytes),
      after ? formatBytes(after.estimatedVramBytes) : '—',
      vramReductionStr,
    ],
    [
      t(locale, 'rowAnimations'),
      `${before.animationCount} / ${before.skinCount}`,
      after ? `${after.animationCount} / ${after.skinCount}` : '—',
      '—',
    ],
    [
      t(locale, 'rowNormals'),
      escapeHtml(
        before.hasMissingNormals
          ? t(locale, 'normalsMissing', { n: before.missingNormalsCount })
          : t(locale, 'normalsOk')
      ),
      after
        ? escapeHtml(
            after.hasMissingNormals
              ? t(locale, 'normalsMissing', { n: after.missingNormalsCount })
              : t(locale, 'normalsOk')
          )
        : '—',
      before.hasMissingNormals && after && !after.hasMissingNormals
        ? escapeHtml(t(locale, 'normalsComputed'))
        : '—',
    ],
    [t(locale, 'rowExtensions'), escapeHtml(extBefore), escapeHtml(extAfter), durationMs !== null ? `${durationMs} ms` : '—'],
  ];

  const rowsHtml = rows
    .map(
      ([label, bVal, aVal, dVal]) => `
      <tr class="border-t border-slate-100 dark:border-slate-800/80">
        <th scope="row" class="py-1.5 pe-3 text-start font-medium text-slate-600 dark:text-slate-300">${escapeHtml(label)}</th>
        <td class="py-1.5 px-2 font-mono text-slate-700 dark:text-slate-300">${bVal}</td>
        <td class="py-1.5 px-2 font-mono font-medium text-slate-900 dark:text-slate-100">${aVal}</td>
        <td class="py-1.5 ps-2 text-end font-mono text-slate-600 dark:text-slate-400">${dVal}</td>
      </tr>`
    )
    .join('');

  const texList = after?.textures?.length ? after.textures : before.textures || [];
  let textureBreakdownHtml = '';
  if (texList.length > 0) {
    const texRows = texList
      .map((tex, idx) => {
        const prev = before.textures?.[idx];
        const resStr =
          prev && (prev.width !== tex.width || prev.height !== tex.height)
            ? `${prev.width}×${prev.height} → ${tex.width}×${tex.height}`
            : `${tex.width}×${tex.height}`;
        const slotBadges = (tex.slots || ['other'])
          .map(
            (s) =>
              `<span class="inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">${escapeHtml(s)}</span>`
          )
          .join(' ');
        const mimeShort = (tex.mimeType || '').replace('image/', '').toUpperCase() || '—';
        return `
          <tr class="border-t border-slate-100 dark:border-slate-800/80">
            <td class="py-1 pe-2 font-medium text-slate-700 dark:text-slate-200 truncate max-w-[140px]">${escapeHtml(tex.name)}</td>
            <td class="py-1 px-2">${slotBadges}</td>
            <td class="py-1 px-2 font-mono text-slate-600 dark:text-slate-300">${escapeHtml(resStr)}</td>
            <td class="py-1 px-2 font-mono text-slate-600 dark:text-slate-300">${escapeHtml(mimeShort)}</td>
            <td class="py-1 ps-2 text-end font-mono text-slate-700 dark:text-slate-200">${escapeHtml(formatBytes(tex.byteSize))} <span class="text-slate-400">(${tex.sharePct}%)</span></td>
          </tr>`;
      })
      .join('');

    textureBreakdownHtml = `
      <details class="mt-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 px-3 py-2">
        <summary class="text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
          ${tr('texBreakdownSummary', { count: texList.length, pct: (after || before).textureSharePct || 0 })}
        </summary>
        <div class="overflow-x-auto mt-2">
          <table class="w-full text-[11px] border-collapse">
            <thead>
              <tr class="text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[10px]">
                <th class="pb-1 pe-2 text-start font-semibold">${tr('colTexture')}</th>
                <th class="pb-1 px-2 text-start font-semibold">${tr('colSlot')}</th>
                <th class="pb-1 px-2 text-start font-semibold">${tr('colResolution')}</th>
                <th class="pb-1 px-2 text-start font-semibold">${tr('colFormat')}</th>
                <th class="pb-1 ps-2 text-end font-semibold">${tr('colSizePct')}</th>
              </tr>
            </thead>
            <tbody>${texRows}</tbody>
          </table>
        </div>
      </details>
    `;
  }

  return `
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">${tr('cardSizeReduction')}</div>
        <div class="text-base font-bold font-mono ${reductionTone}">${escapeHtml(reductionStr)}</div>
      </div>
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">${tr('cardOutputSize')}</div>
        <div class="text-base font-bold font-mono text-slate-900 dark:text-slate-100">${escapeHtml(after ? formatBytes(after.byteSize) : formatBytes(before.byteSize))}</div>
      </div>
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">${tr('cardTriangles')}</div>
        <div class="text-base font-bold font-mono text-slate-900 dark:text-slate-100">${escapeHtml(formatCount(after ? after.triangleCount : before.triangleCount))}</div>
      </div>
      <div class="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">${tr('cardEstVram')}</div>
        <div class="text-base font-bold font-mono text-slate-900 dark:text-slate-100">${escapeHtml(formatBytes(after ? after.estimatedVramBytes : before.estimatedVramBytes))}</div>
      </div>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full text-[11px] border-collapse">
        <thead>
          <tr class="text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[10px]">
            <th class="pb-1.5 pe-3 text-start font-semibold">${tr('colMetric')}</th>
            <th class="pb-1.5 px-2 text-start font-semibold">${tr('colBefore')}</th>
            <th class="pb-1.5 px-2 text-start font-semibold">${tr('colAfter')}</th>
            <th class="pb-1.5 ps-2 text-end font-semibold">${tr('colDelta')}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    ${textureBreakdownHtml}
  `;
}
