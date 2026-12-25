/**
 * Reads the file version from a Windows PE file's version resource without executing it.
 * (Running `chrome.exe --version` on Windows starts the browser, so detection never does that.)
 *
 * The VS_FIXEDFILEINFO signature (0xFEEF04BD) also occurs in machine code, so the block is located after the
 * UTF-16LE `VS_VERSION_INFO` key of the VS_VERSIONINFO header and checked for dwStrucVersion 0x00010000.
 */
const SIGNATURE = Buffer.from([0xbd, 0x04, 0xef, 0xfe]); // 0xFEEF04BD little-endian
const KEY = Buffer.from('VS_VERSION_INFO\0', 'utf16le');

export function readPeFileVersion(bytes: Uint8Array): string | undefined {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let k = buf.indexOf(KEY); k >= 0; k = buf.indexOf(KEY, k + 1)) {
    // Padding to a 32-bit boundary follows the key; the fixed block starts within a few bytes.
    const at = buf.indexOf(SIGNATURE, k + KEY.length);
    if (at < 0 || at - (k + KEY.length) > 8 || at + 24 > buf.length) continue;
    if (buf.readUInt32LE(at + 4) !== 0x00010000) continue;
    const ms = buf.readUInt32LE(at + 8);
    const ls = buf.readUInt32LE(at + 12);
    const parts = [ms >>> 16, ms & 0xffff, ls >>> 16, ls & 0xffff];
    if (parts.every((p) => p === 0)) continue;
    return parts.join('.');
  }
  return undefined;
}

/** Builds a minimal VS_VERSIONINFO header with its VS_FIXEDFILEINFO block, for tests. */
export function makeFixedFileInfo(version: string): Uint8Array {
  const [a = 0, b = 0, c = 0, d = 0] = version.split('.').map(Number);
  const header = Buffer.alloc(6); // wLength, wValueLength, wType
  const pad = Buffer.alloc((4 - ((header.length + KEY.length) % 4)) % 4);
  const fixed = Buffer.alloc(52);
  SIGNATURE.copy(fixed, 0);
  fixed.writeUInt32LE(0x00010000, 4);
  fixed.writeUInt32LE(((a << 16) | b) >>> 0, 8);
  fixed.writeUInt32LE(((c << 16) | d) >>> 0, 12);
  fixed.writeUInt32LE(((a << 16) | b) >>> 0, 16);
  fixed.writeUInt32LE(((c << 16) | d) >>> 0, 20);
  return new Uint8Array(Buffer.concat([header, KEY, pad, fixed]));
}
