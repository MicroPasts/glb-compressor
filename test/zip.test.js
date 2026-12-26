import { describe, expect, it } from 'vitest';
import { crc32, createZipArchive } from '../src/zip.js';

describe('ZIP archive builder', () => {
  it('computes standard IEEE CRC-32 checksums', () => {
    const data = new TextEncoder().encode('123456789');
    expect(crc32(data)).toBe(0xcbf43926);
  });

  it('builds a valid STORE ZIP archive with deduplicated filenames', () => {
    const a = new TextEncoder().encode('hello glb one');
    const b = new TextEncoder().encode('hello glb two');
    const zip = createZipArchive([
      { name: 'scan.compressed.glb', data: a },
      { name: 'scan.compressed.glb', data: b },
    ]);

    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // First local file header signature PK\x03\x04
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // End of central directory signature PK\x05\x06 at tail - 22
    const eocdOffset = zip.byteLength - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    // Entry count = 2
    expect(view.getUint16(eocdOffset + 8, true)).toBe(2);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2);

    // Check deduplicated name appears in archive bytes
    const text = new TextDecoder('utf-8', { fatal: false }).decode(zip);
    expect(text).toContain('scan.compressed.glb');
    expect(text).toContain('scan.compressed_2.glb');
    expect(text).toContain('hello glb one');
    expect(text).toContain('hello glb two');
  });
});
