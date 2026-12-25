/**
 * Read-back self-check (the window-realm subset of plans/04 §14): after the overrides are applied, read the values
 * back in an isolated world of the first page and compare them with the plan.
 *
 * The full probe (probe origins on the network lab, iframes, workers and worklets, more than 300 values) belongs to
 * the probe package; this covers the fields the launch plan sets directly.
 */
import type { CdpProbeWorld } from '@devicelab/instrumentation';
import type { CdpClient } from '../cdp/connection.js';
import { DeviceLabError } from '../errors.js';
import type { LaunchPlan } from '../types.js';

export const PROBE_EXPRESSION = `(() => {
  const mm = (q) => matchMedia(q).matches;
  const o = Intl.DateTimeFormat().resolvedOptions();
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    hardwareConcurrency: navigator.hardwareConcurrency,
    languages: Array.from(navigator.languages),
    locale: o.locale,
    timeZone: o.timeZone,
    maxTouchPoints: navigator.maxTouchPoints,
    screen: { width: screen.width, height: screen.height },
    viewport: { width: innerWidth, height: innerHeight },
    devicePixelRatio: devicePixelRatio,
    colorScheme: mm('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    reducedMotion: mm('(prefers-reduced-motion: reduce)'),
  };
})()`;

export interface ProbeValues {
  userAgent: string;
  platform: string;
  hardwareConcurrency: number;
  languages: string[];
  locale: string;
  timeZone: string;
  maxTouchPoints: number;
  screen: { width: number; height: number };
  viewport: { width: number; height: number };
  devicePixelRatio: number;
  colorScheme: 'light' | 'dark';
  reducedMotion: boolean;
}

export interface ProbeCheck {
  field: string;
  expected: unknown;
  observed: unknown;
  match: boolean;
  /** Realm the value was read in (this self-check reads the first page's window realm only). */
  realm: 'window';
}

/**
 * Reads the probe values in devicelab's isolated world (`__devicelab`) of a frame; a page target's main frame id is its
 * target id. This is what `startSession` uses.
 */
export async function readBackInWorld(world: CdpProbeWorld, frameId: string): Promise<ProbeValues> {
  const r = await world.evaluate(frameId, PROBE_EXPRESSION);
  if (!r.ok) throw new DeviceLabError('EB_PROTOCOL', `read-back probe threw: ${r.error}`);
  return r.value as ProbeValues;
}

/** Read-back over a plain `CdpClient` (an isolated world named `devicelab-probe` on the page's main frame). */
export async function readBack(cdp: CdpClient, sessionId: string): Promise<ProbeValues> {
  const tree = await cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, sessionId);
  const world = await cdp.send<{ executionContextId: number }>(
    'Page.createIsolatedWorld',
    { frameId: tree.frameTree.frame.id, worldName: 'devicelab-probe' },
    sessionId,
  );
  const r = await cdp.send<{ result: { value: ProbeValues } }>(
    'Runtime.evaluate',
    { expression: PROBE_EXPRESSION, contextId: world.executionContextId, returnByValue: true },
    sessionId,
  );
  return r.result.value;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Compares read-back values with the plan's requested values for the fields the probe covers. */
export function compareProbe(plan: LaunchPlan, v: ProbeValues): ProbeCheck[] {
  const checks: ProbeCheck[] = [];
  const requested = (field: string) => plan.entries.find((e) => e.field === field && e.mechanism !== 'none');
  const check = (field: string, expected: unknown, observed: unknown) => {
    checks.push({ field, expected, observed, match: same(expected, observed), realm: 'window' });
  };
  const ua = requested('browser.userAgent');
  if (ua && ua.mechanism === 'cdp')
    check('browser.userAgent', (ua.requested as { string: string }).string, v.userAgent);
  const hc = requested('cpu.hardwareConcurrency');
  if (hc) check('cpu.hardwareConcurrency', hc.requested, v.hardwareConcurrency);
  const loc = requested('locale');
  if (loc) check('locale', loc.requested, v.locale);
  const tz = requested('timezone');
  if (tz) check('timezone', tz.requested, v.timeZone);
  const langs = requested('browser.settings.languages');
  if (langs) check('browser.settings.languages', langs.requested, v.languages);
  const cs = requested('theme.colorScheme');
  if (cs) check('theme.colorScheme', cs.requested, v.colorScheme);
  const rm = requested('theme.reducedMotion');
  if (rm) check('theme.reducedMotion', rm.requested, v.reducedMotion);
  const scr = requested('display.screen');
  if (scr) check('display.screen', scr.requested, v.screen);
  const vp = requested('display.viewport');
  if (vp) check('display.viewport', vp.requested, v.viewport);
  const dpr = requested('display.scaleFactor');
  if (dpr) check('display.scaleFactor', dpr.requested, v.devicePixelRatio);
  const touch = requested('input.touch');
  if (touch) check('input.touch', touch.applied ?? touch.requested, v.maxTouchPoints);
  return checks;
}
