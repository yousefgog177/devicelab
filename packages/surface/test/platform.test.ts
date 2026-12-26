import { describe, expect, it } from 'vitest';
import { chromiumDeviceMemory, cssPixels, navigatorPlatform } from '../src/index.js';

describe('navigatorPlatform', () => {
  it('gives the Chromium value per OS and architecture', () => {
    expect(navigatorPlatform({ name: 'windows', arch: 'arm64' })).toBe('Win32');
    expect(navigatorPlatform({ name: 'macos', arch: 'arm64' })).toBe('MacIntel');
    expect(navigatorPlatform({ name: 'linux' })).toBe('Linux x86_64');
    expect(navigatorPlatform({ name: 'linux', arch: 'arm64' })).toBe('Linux aarch64');
    expect(navigatorPlatform({ name: 'android', arch: 'arm64' })).toBe('Linux armv81');
    expect(navigatorPlatform({ name: 'android', arch: 'x64' })).toBe('Linux x86_64');
  });
});

describe('chromiumDeviceMemory', () => {
  it('rounds to a power of two and clamps to the Chromium 159 range (D-009)', () => {
    expect(chromiumDeviceMemory(12, 'windows')).toBe(16);
    expect(chromiumDeviceMemory(64, 'windows')).toBe(32);
    expect(chromiumDeviceMemory(0.5, 'linux')).toBe(2);
    expect(chromiumDeviceMemory(12, 'android')).toBe(8);
    expect(chromiumDeviceMemory(0.25, 'android')).toBe(1);
  });
});

describe('cssPixels', () => {
  it('encloses the device-pixel size at the scale factor', () => {
    expect(cssPixels(2560, 1.25)).toBe(2048);
    expect(cssPixels(1366, 1.5)).toBe(911);
    expect(cssPixels(1920, 1)).toBe(1920);
  });
});
