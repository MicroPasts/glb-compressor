/**
 * @module sanitize
 * Strict HTML escaping, URL validation, and safe filename helpers.
 * Licensed under MIT.
 */

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
});

const HTML_ESCAPE_RE = /[&<>"'`]/g;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const UNSAFE_FILENAME_RE = /[<>:"/\\|?*]+/g;
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Escapes unsafe HTML characters for safe interpolation into templates.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Validates and normalizes a URL for safe loading or linking.
 * Blocks `javascript:`, `data:`, `vbscript:`, and protocol-relative URLs.
 *
 * @param {unknown} rawUrl
 * @param {{ allowBlob?: boolean, allowRelative?: boolean }} [options]
 * @returns {string | null}
 */
export function sanitizeUrl(rawUrl, { allowBlob = true, allowRelative = true } = {}) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.replace(CONTROL_CHARS_RE, '').trim();
  if (!trimmed) return null;

  // Reject protocol-relative URLs (e.g., //evil.example/file.glb)
  if (trimmed.startsWith('//')) return null;

  // Detect explicit scheme (e.g. https:, javascript:, blob:, data:)
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    const protocol = `${schemeMatch[1].toLowerCase()}:`;
    if (protocol === 'blob:') {
      if (!allowBlob) return null;
      try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'blob:' ? parsed.href : null;
      } catch {
        return null;
      }
    }
    if (!ALLOWED_PROTOCOLS.has(protocol)) return null;
    try {
      const parsed = new URL(trimmed);
      return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
    } catch {
      return null;
    }
  }

  if (!allowRelative) return null;

  // Relative path: ensure it cannot be misinterpreted as a scheme or traversal abuse
  try {
    const base = 'https://local.invalid/';
    const resolved = new URL(trimmed, base);
    if (!ALLOWED_PROTOCOLS.has(resolved.protocol)) return null;
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Sanitizes a user-supplied filename to remove path traversal and illegal characters.
 * @param {unknown} rawName
 * @param {string} [fallback='model']
 * @returns {string}
 */
export function sanitizeFilename(rawName, fallback = 'model') {
  if (typeof rawName !== 'string') return fallback;

  // Take only the last path segment if a path was supplied
  const basename = rawName.split(/[\\/]/).pop() || '';
  const cleaned = basename
    .replace(CONTROL_CHARS_RE, '')
    .replace(UNSAFE_FILENAME_RE, '_')
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);

  return cleaned || fallback;
}

/**
 * Produces a safe `<stem>.compressed.glb` download filename from an input filename.
 * @param {unknown} originalName
 * @param {string} [suffix='.compressed.glb']
 * @returns {string}
 */
export function toCompressedFilename(originalName, suffix = '.compressed.glb') {
  const safe = sanitizeFilename(originalName, 'artifact');
  const stem = safe
    .replace(/\.compressed\.glb$/i, '')
    .replace(/\.(glb|gltf)$/i, '')
    .replace(/\.+$/, '');
  const finalStem = stem || 'artifact';
  return `${finalStem}${suffix}`;
}

/**
 * Formats a byte count into a concise human-readable string.
 * @param {number} bytes
 * @param {number} [decimals=2]
 * @returns {string}
 */
export function formatBytes(bytes, decimals = 2) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${idx === 0 ? Math.round(value) : value.toFixed(decimals)} ${units[idx]}`;
}

/**
 * Formats an integer count with locale grouping.
 * @param {number} value
 * @returns {string}
 */
export function formatCount(value) {
  if (!Number.isFinite(value)) return '0';
  return Math.round(value).toLocaleString('en-US');
}
