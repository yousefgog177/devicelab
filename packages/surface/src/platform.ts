/**
 * Values a browser presents for an OS and device that both engines derive the same way: full mode sends them to the
 * browser (CDP overrides, the screen size of the device metrics), lite mode installs them in its windows.
 */
import type { Arch, OsName } from './types.js';

/** `navigator.platform` of a Chromium-family browser on an OS and architecture (x64 when the arch is not given). */
export function navigatorPlatform(os: { name: OsName; arch?: Arch | undefined }): string {
  switch (os.name) {
    case 'windows':
      return 'Win32';
    case 'macos':
      return 'MacIntel';
    case 'android':
      return os.arch === 'x64' ? 'Linux x86_64' : 'Linux armv81';
    default:
      return os.arch === 'arm64' ? 'Linux aarch64' : 'Linux x86_64';
  }
}

/** Device Memory spec rounding plus the Chromium 159 clamp (desktop 2–32 GiB, Android 1–8 GiB; D-009). */
export function chromiumDeviceMemory(gb: number, os: OsName): number {
  const p = 2 ** Math.round(Math.log2(Math.max(gb, 0.25)));
  const [lo, hi] = os === 'android' ? [1, 8] : [2, 32];
  return Math.min(hi, Math.max(lo, p));
}

/** Chromium's screen size for a device-pixel size at a scale factor (gfx::ScaleToEnclosingRect at the origin). */
export function cssPixels(devicePx: number, scaleFactor: number): number {
  return Math.ceil(devicePx / scaleFactor - 1e-9);
}
