import { describe, expect, it } from 'vitest';
import type { BrowserName, OsName } from '../src/index.js';
import { approximateDeviceMemory } from '../src/index.js';
import { consistentProfile, outcome, variant } from './fixtures.js';

const RULE = 'hw.device-memory-reported';

function withMemory(name: BrowserName, version: string, gib: number, os: OsName = 'windows') {
  return variant((d) => {
    d.browser = { name, version };
    d.os = os === 'windows' ? { name: 'windows', version: '11', build: '26300' } : { name: os, version: '16' };
    d.memory = { deviceMemoryGB: gib };
  });
}

describe('hw.device-memory-reported (D-009: the reported set depends on the browser version)', () => {
  it('passes 16 GiB on Edge 159 desktop (2, 4, 8, 16, 32 from Chromium 147)', () => {
    expect(consistentProfile().memory?.deviceMemoryGB).toBe(16);
    expect(outcome(RULE, consistentProfile()).status).toBe('passed');
  });

  it('fails 0.5 GiB on Edge 159, a value only browsers before 147 report, and suggests the clamped value', () => {
    const o = outcome(RULE, withMemory('edge', '159.0.4402.72', 0.5));
    expect(o.status).toBe('failed');
    expect(o.violations[0]).toMatchObject({ paths: ['memory.deviceMemoryGB'], fix: { 'memory.deviceMemoryGB': 2 } });
    expect(o.violations[0]?.message).toMatch(/one of 2, 4, 8, 16, 32, not 0\.5/);
  });

  it('switches ranges at Chrome 147', () => {
    expect(outcome(RULE, withMemory('chrome', '146.0.0.0', 0.25)).status).toBe('passed');
    expect(outcome(RULE, withMemory('chrome', '146', 16)).status).toBe('failed');
    expect(outcome(RULE, withMemory('chrome', '147', 16)).status).toBe('passed');
    expect(outcome(RULE, withMemory('chrome', '147', 0.25)).status).toBe('failed');
    const o = outcome(RULE, withMemory('chrome', '140.0.7339.80', 16));
    expect(o.violations[0]?.fix).toEqual({ 'memory.deviceMemoryGB': 8 });
  });

  it('uses the Android set (1, 2, 4, 8) on Android', () => {
    expect(outcome(RULE, withMemory('chrome', '159', 4, 'android')).status).toBe('passed');
    expect(outcome(RULE, withMemory('chrome', '159', 16, 'android')).violations[0]?.fix).toEqual({
      'memory.deviceMemoryGB': 8,
    });
  });

  it('does not apply where research has no data: Firefox and Safari (no API), Brave 1.x numbering, old Android', () => {
    expect(outcome(RULE, withMemory('firefox', '162.0.1', 3)).status).toBe('not-applicable');
    expect(outcome(RULE, withMemory('safari', '27.3', 3, 'macos')).status).toBe('not-applicable');
    expect(outcome(RULE, withMemory('brave', '1.101.67', 3)).status).toBe('not-applicable');
    expect(outcome(RULE, withMemory('chrome', '150', 3, 'android')).status).toBe('not-applicable');
  });
});

describe('approximateDeviceMemory (Device Memory spec rounding, then clamping)', () => {
  const desktop = [2, 4, 8, 16, 32];
  it('rounds to the nearest power of two with ties to the lower one, then clamps', () => {
    expect(approximateDeviceMemory(12, desktop)).toBe(8);
    expect(approximateDeviceMemory(13, desktop)).toBe(16);
    expect(approximateDeviceMemory(24, desktop)).toBe(16);
    expect(approximateDeviceMemory(64, desktop)).toBe(32);
    expect(approximateDeviceMemory(0.5, desktop)).toBe(2);
    expect(approximateDeviceMemory(0, desktop)).toBe(2);
  });
});
