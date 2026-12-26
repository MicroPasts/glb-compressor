/**
 * @module zip
 * Lightweight, zero-dependency ZIP archive builder (STORE mode, CRC-32)
 * for instant client-side batch `.glb` export.
 * GLB files are already Meshopt/Draco + WebP compressed, so STORE avoids
 * redundant CPU/RAM overhead while producing 100% standard ZIP archives.
 * Licensed under MIT.
 */

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

/**
 * Computes IEEE 802.3 CRC-32 for a byte array.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Converts a JS Date to DOS time & date packed fields.
 * @param {Date} date
 */
function toDosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Builds an uncompressed (STORE) ZIP archive Uint8Array from named byte entries.
 * Deduplicates identical filenames automatically (e.g. `model (2).compressed.glb`).
 *
 * @param {Array<{ name: string, data: Uint8Array }>} entries
 * @param {Date} [now]
 * @returns {Uint8Array}
 */
export function createZipArchive(entries, now = new Date()) {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = toDosDateTime(now);

  const usedNames = new Set();
  const records = entries.map((entry) => {
    let uniqueName = entry.name || 'file.glb';
    if (usedNames.has(uniqueName)) {
      const dotIdx = uniqueName.lastIndexOf('.');
      const stem = dotIdx > 0 ? uniqueName.slice(0, dotIdx) : uniqueName;
      const ext = dotIdx > 0 ? uniqueName.slice(dotIdx) : '';
      let counter = 2;
      while (usedNames.has(`${stem}_${counter}${ext}`)) counter++;
      uniqueName = `${stem}_${counter}${ext}`;
    }
    usedNames.add(uniqueName);

    const nameBytes = encoder.encode(uniqueName);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    return {
      nameBytes,
      data,
      crc: crc32(data),
      offset: 0,
    };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const rec of records) {
    rec.offset = localSize;
    localSize += 30 + rec.nameBytes.length + rec.data.length;
    centralSize += 46 + rec.nameBytes.length;
  }

  const totalSize = localSize + centralSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  // Local file headers + payloads
  for (const rec of records) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true); // Version needed (2.0)
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(pos + 8, 0, true); // Compression: 0 = STORE
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, rec.crc, true);
    view.setUint32(pos + 18, rec.data.length, true); // Compressed size
    view.setUint32(pos + 22, rec.data.length, true); // Uncompressed size
    view.setUint16(pos + 26, rec.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true); // Extra field length
    pos += 30;
    out.set(rec.nameBytes, pos);
    pos += rec.nameBytes.length;
    out.set(rec.data, pos);
    pos += rec.data.length;
  }

  const centralOffset = pos;

  // Central directory headers
  for (const rec of records) {
    view.setUint32(pos, 0x02014b50, true); // Central directory signature
    view.setUint16(pos + 4, 20, true); // Version made by
    view.setUint16(pos + 6, 20, true); // Version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 10, 0, true); // STORE
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, rec.crc, true);
    view.setUint32(pos + 20, rec.data.length, true);
    view.setUint32(pos + 24, rec.data.length, true);
    view.setUint16(pos + 28, rec.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true); // Extra length
    view.setUint16(pos + 32, 0, true); // Comment length
    view.setUint16(pos + 34, 0, true); // Disk number
    view.setUint16(pos + 36, 0, true); // Internal attrs
    view.setUint32(pos + 38, 0, true); // External attrs
    view.setUint32(pos + 42, rec.offset, true); // Relative offset of local header
    pos += 46;
    out.set(rec.nameBytes, pos);
    pos += rec.nameBytes.length;
  }

  // End of central directory record
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true); // Disk number
  view.setUint16(pos + 6, 0, true); // Start disk
  view.setUint16(pos + 8, records.length, true);
  view.setUint16(pos + 10, records.length, true);
  view.setUint32(pos + 12, centralSize, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true); // Comment length

  return out;
}
