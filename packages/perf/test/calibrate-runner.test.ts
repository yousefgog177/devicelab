/** Unit tests of the calibration runner's pure parts (no browser is started here; see calibrate-e2e.test.ts). */
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  browserNameOf,
  DEFAULT_CALIBRATION_SCALE,
  defaultRecordPath,
  describeHost,
  QUICK_CALIBRATION,
  runCalibration,
} from '../src/calibrate-runner.js';
import { weakerPolicy } from '../src/calibrated-rate.js';
import { validateAgainstSchema } from '../src/calibration-record.js';
import { CALIBRATION_RECORD_JSON_SCHEMA } from '../src/index.js';
import { syntheticRecord } from './calibration-fixtures.js';

describe('describeHost', () => {
  it('keeps only non-identifying facts that pass the record schema', () => {
    const h = describeHost();
    expect(Object.keys(h).sort()).toEqual(['arch', 'cpu', 'logicalProcessors', 'memoryGB', 'os']);
    const text = JSON.stringify(h);
    expect(text).not.toContain(os.hostname());
    const user = os.userInfo().username.toLowerCase();
    if (user.length >= 4) expect(text.toLowerCase()).not.toContain(user);
    expect(text).not.toMatch(/[\\/]users[\\/]/i);
    const hostSchema = (CALIBRATION_RECORD_JSON_SCHEMA.properties as Record<string, object>).host as Record<
      string,
      unknown
    >;
    expect(validateAgainstSchema(hostSchema, h)).toEqual([]);
  });
});

describe('browserNameOf', () => {
  it('names the Chromium-family browser from the CDP product and user agent', () => {
    expect(browserNameOf('Edg/159.0.4402.78')).toBe('edge');
    expect(browserNameOf('HeadlessChrome/131.0.0.0', 'Mozilla/5.0 ... Chrome/131.0.0.0 Safari/537.36 Edg/131.0')).toBe(
      'edge',
    );
    expect(browserNameOf('Chrome/131.0.0.0')).toBe('chrome');
    expect(browserNameOf('Chromium/131.0.0.0')).toBe('chromium');
    expect(browserNameOf('Chrome/131.0.0.0', 'Brave Chrome/131')).toBe('brave');
    expect(browserNameOf('Firefox/133.0')).toBe('unknown');
  });
});

describe('defaultRecordPath', () => {
  it('is calibration/<engine>/<browser>-<major>/cpu-suite-v<n>.json, marking scale, short policy and shaping', () => {
    expect(defaultRecordPath(syntheticRecord({ scale: DEFAULT_CALIBRATION_SCALE }))).toBe(
      'calibration/full/edge-159/cpu-suite-v1.json',
    );
    expect(defaultRecordPath(syntheticRecord({ scale: 1 }))).toBe('calibration/full/edge-159/cpu-suite-v1-scale1.json');
    const quick = syntheticRecord({
      scale: QUICK_CALIBRATION.scale as number,
      policy: { warmUpRuns: 1, minRuns: 5, maxRuns: 6, maxCv: 0.03 },
    });
    expect(defaultRecordPath(quick)).toBe('calibration/full/edge-159/cpu-suite-v1-scale0.3-short.json');
    expect(defaultRecordPath(syntheticRecord({ scale: 2, shapingRate: 2.5 }))).toBe(
      'calibration/full/edge-159/cpu-suite-v1-cdp2.5.json',
    );
  });
});

describe('QUICK_CALIBRATION', () => {
  it('keeps the plan minimum of 5 runs but is a shortened policy, so its rates are never close', () => {
    expect(QUICK_CALIBRATION.policy.minRuns).toBe(5);
    expect(weakerPolicy({ warmUpRuns: 1, minRuns: 5, maxRuns: 10, maxCv: 0.03, ...QUICK_CALIBRATION.policy })).toEqual([
      'at most 6 runs',
    ]);
  });
});

describe('runCalibration argument checks (no browser started)', () => {
  const exe = process.execPath;
  it('rejects a bad scale, throttle rate, policy, missing browser and an aborted signal before spawning', async () => {
    await expect(runCalibration({ executablePath: exe, scale: 0 })).rejects.toThrow(/scale must be > 0/);
    await expect(runCalibration({ executablePath: exe, throttleRate: 0.5 })).rejects.toThrow(/cannot speed up/);
    await expect(runCalibration({ executablePath: exe, policy: { minRuns: 6, maxRuns: 5 } })).rejects.toThrow(
      /maxRuns must be >= policy.minRuns/,
    );
    await expect(runCalibration({ executablePath: `${exe}.missing` })).rejects.toThrow(/browser not found/);
    const ac = new AbortController();
    ac.abort();
    await expect(runCalibration({ executablePath: exe, signal: ac.signal })).rejects.toThrow(/aborted/);
  });
});
