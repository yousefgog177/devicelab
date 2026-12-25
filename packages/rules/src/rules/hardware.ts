// hardware: hw.* rules (plans/03 §1.7 and §6).

import type { DeviceMemoryRange } from '../data.js';
import { defineRule, type RuleContext } from '../engine.js';
import type { RulesProfile } from '../types.js';
import { chromiumMajor, DESKTOP_OSES } from '../util.js';

/** BCD browser key for the profile's browser: Chromium-family browsers without their own BCD entry follow Chrome. */
function bcdBrowser(p: RulesProfile): string {
  return p.browser.name === 'edge' ? 'edge' : 'chrome';
}

/** The deviceMemory values that browser version reports on the profile's platform, when research covers it. */
export function deviceMemoryRange(p: RulesProfile, ctx: RuleContext): DeviceMemoryRange | undefined {
  const major = chromiumMajor(p);
  if (major === undefined) return;
  const platform = p.os.name === 'android' ? 'android' : DESKTOP_OSES.has(p.os.name) ? 'desktop' : undefined;
  if (platform === undefined) return;
  const browser = bcdBrowser(p);
  return ctx.data.deviceMemory.ranges.find(
    (r) =>
      r.browser === browser &&
      r.platform === platform &&
      major >= r.fromMajor &&
      (r.untilMajor === null || major <= r.untilMajor),
  );
}

/**
 * The Device Memory spec's computation: round to the nearest power of two (ties to the lower one), then clamp to
 * the browser's bounds, here the smallest and largest value it reports.
 */
export function approximateDeviceMemory(gib: number, values: readonly number[]): number {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (!(gib > 0)) return min;
  const lower = 2 ** Math.floor(Math.log2(gib));
  const upper = lower * 2;
  const rounded = gib - lower <= upper - gib ? lower : upper;
  return Math.min(max, Math.max(min, rounded));
}

export const deviceMemoryReported = defineRule({
  id: 'hw.device-memory-reported',
  category: 'hardware',
  severity: 'error',
  title: '`deviceMemory` is a value the browser version reports (rounded, clamped)',
  cites: [
    'https://wicg.github.io/device-memory/#computing-device-memory',
    'research/specs/value-rules.curated.json',
    'research/specs/device-memory.json',
  ],
  // Firefox and Safari do not implement navigator.deviceMemory; versions research does not cover are not checked.
  appliesTo: (p, ctx) => p.memory?.deviceMemoryGB !== undefined && deviceMemoryRange(p, ctx) !== undefined,
  check(p, report, ctx) {
    const value = p.memory?.deviceMemoryGB as number;
    const range = deviceMemoryRange(p, ctx);
    if (range && !range.values.includes(value)) {
      const nearest = approximateDeviceMemory(value, range.values);
      report.fail(
        'memory.deviceMemoryGB',
        `${p.browser.name} ${p.browser.version} on ${range.platform} reports deviceMemory as one of ${range.values.join(', ')}, not ${value} (${range.basis})`,
        { fix: { 'memory.deviceMemoryGB': nearest } },
      );
    }
  },
});

export const hardwareRules = [deviceMemoryReported];
