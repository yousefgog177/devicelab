import { describe, expect, it } from 'vitest';
import * as surface from '../src/index.js';

describe('@devicelab/surface', () => {
  it('exports the helpers both engines use', () => {
    expect(surface.packageName).toBe('@devicelab/surface');
    for (const name of [
      'generateUserAgent',
      'toUserAgentOverride',
      'navigatorPlatform',
      'chromiumDeviceMemory',
      'cssPixels',
      'pinnedVersion',
      'majorOf',
      'DeviceLabError',
    ]) {
      expect(typeof (surface as Record<string, unknown>)[name], name).toBe('function');
    }
  });
});
