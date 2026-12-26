import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  formatBytes,
  formatCount,
  sanitizeFilename,
  sanitizeUrl,
  toCompressedFilename,
} from '../src/sanitize.js';

describe('sanitize helpers', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<img src="x" onerror='alert(\`1\`)'> & test`)).toBe(
      '&lt;img src=&quot;x&quot; onerror=&#39;alert(&#96;1&#96;)&#39;&gt; &amp; test'
    );
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });

  it('validates safe URLs and blocks dangerous schemes', () => {
    expect(sanitizeUrl('https://museum.org/scans/bust.glb')).toBe('https://museum.org/scans/bust.glb');
    expect(sanitizeUrl('http://localhost:5173/model.glb')).toBe('http://localhost:5173/model.glb');
    expect(sanitizeUrl('./assets/amphora.glb')).toBe('./assets/amphora.glb');
    expect(sanitizeUrl('/draco/')).toBe('/draco/');
    expect(sanitizeUrl('blob:https://museum.org/1234-5678')).toBe(
      'blob:https://museum.org/1234-5678'
    );

    expect(sanitizeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeUrl('  JaVaScRiPt:alert(1)')).toBeNull();
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeUrl('//evil.example/payload.glb')).toBeNull();
    expect(sanitizeUrl('blob:https://museum.org/1234', { allowBlob: false })).toBeNull();
    expect(sanitizeUrl('./local.glb', { allowRelative: false })).toBeNull();
    expect(sanitizeUrl('')).toBeNull();
  });

  it('sanitizes filenames against traversal and illegal characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\scans\\Roman Bust: #1?.glb')).toBe('Roman_Bust_#1_.glb');
    expect(sanitizeFilename('...hidden.glb')).toBe('hidden.glb');
    expect(sanitizeFilename('')).toBe('model');
  });

  it('builds .compressed.glb download names cleanly', () => {
    expect(toCompressedFilename('amphora_scan.glb')).toBe('amphora_scan.compressed.glb');
    expect(toCompressedFilename('statue.GLTF')).toBe('statue.compressed.glb');
    expect(toCompressedFilename('statue.compressed.glb')).toBe('statue.compressed.glb');
    expect(toCompressedFilename('/uploads/my artifact.glb')).toBe('my_artifact.compressed.glb');
  });

  it('formats byte sizes and counts', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB');
    expect(formatCount(123456)).toBe('123,456');
  });
});
