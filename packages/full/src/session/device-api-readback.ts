/**
 * Read-back of the device API page scripts (`devices.battery`, `devices.gamepads`; devices/battery.ts and
 * devices/gamepads.ts, ADR 0010): `navigator.getBattery()` and `navigator.getGamepads()` are read in the page's main
 * world, where the scripts answer (what a page sees), and in devicelab's isolated world, which has its own prototypes
 * and so the browser's own answer (the host's battery, the host's pads). A matching read-back is evidence that the
 * script works and the entry stays `reported` (nothing a page script supplies is `exact`); a page that reads
 * something else is `approximate` / `readback-mismatch` with what differs. Read on devicelab's https probe origin:
 * `getBattery()` needs a secure context.
 */
import type { CdpProbeWorld, CdpConnection as InstrumentedConnection } from '@devicelab/instrumentation';
import type { EvidenceRecord } from '@devicelab/schema';
import type { BatteryValues } from '../devices/battery.js';
import type { GamepadValues } from '../devices/gamepads.js';
import { type ReportEntry, setStatus } from '../report.js';
import type { DeviceApisPlan, LaunchPlan } from '../types.js';

type ProbeSession = NonNullable<ReturnType<InstrumentedConnection['session']>>;

/** What to read: the device API entries the plan supplies with a page script. */
export interface DeviceApiReadSpec {
  battery: boolean;
  gamepads: boolean;
}

/** The read-back spec for a plan, or undefined when it has no device API script entry. */
export function deviceApiReadSpec(plan: Pick<LaunchPlan, 'entries' | 'deviceApis'>): DeviceApiReadSpec | undefined {
  const scripted = (field: string) =>
    plan.entries.some((e) => e.field === field && e.mechanism === 'script-override' && e.expected !== 'unsupported');
  const spec = {
    battery: plan.deviceApis?.battery !== undefined && scripted('devices.battery'),
    gamepads: plan.deviceApis?.gamepads !== undefined && scripted('devices.gamepads'),
  };
  return spec.battery || spec.gamepads ? spec : undefined;
}

/** One pad as the read-back sees it. */
export interface GamepadReading {
  index: number;
  id: string;
  mapping: string;
  connected: boolean;
  buttons: number;
  axes: number;
  effects: string[];
  /** `vibrationActuator.playEffect('dual-rumble', ...)` (main world only, a 1 ms effect at zero magnitude). */
  playEffect?: string;
}

export interface DeviceApiValues {
  origin?: string;
  battery?: { level: unknown; charging: unknown; chargingTime: unknown; dischargingTime: unknown } | { error: string };
  gamepads?: { slots: number; pads: GamepadReading[] } | { error: string };
}

export interface DeviceApiReadback {
  page?: DeviceApiValues;
  host?: DeviceApiValues;
  warnings: string[];
}

/** The read-back expression; `play` also plays a zero-magnitude effect on each pad (the main world only). */
export function deviceApiReadbackExpression(spec: DeviceApiReadSpec, play: boolean): string {
  return `/*devicelab:device-apis ${JSON.stringify(spec)}*/(async () => {
  const out = { origin: location.origin };
  const time = (v) => (v === Infinity ? 'Infinity' : v);
  if (${spec.battery}) {
    try {
      if (typeof navigator.getBattery !== 'function') out.battery = { error: 'no navigator.getBattery' };
      else {
        const m = await navigator.getBattery();
        out.battery = { level: m.level, charging: m.charging, chargingTime: time(m.chargingTime), dischargingTime: time(m.dischargingTime) };
      }
    } catch (e) { out.battery = { error: String(e && e.name ? e.name + ': ' + e.message : e) }; }
  }
  if (${spec.gamepads}) {
    try {
      if (typeof navigator.getGamepads !== 'function') out.gamepads = { error: 'no navigator.getGamepads' };
      else {
        const list = Array.from(navigator.getGamepads());
        const pads = [];
        for (const p of list) {
          if (!p) continue;
          const a = p.vibrationActuator;
          const pad = { index: p.index, id: p.id, mapping: p.mapping, connected: p.connected, buttons: p.buttons.length, axes: p.axes.length, effects: a ? Array.from(a.effects || (a.type ? [a.type] : [])) : [] };
          if (${play} && a && typeof a.playEffect === 'function') {
            try { pad.playEffect = await a.playEffect('dual-rumble', { duration: 1, strongMagnitude: 0, weakMagnitude: 0 }); }
            catch (e) { pad.playEffect = String(e && e.name ? e.name : e); }
          }
          pads.push(pad);
        }
        out.gamepads = { slots: list.length, pads };
      }
    } catch (e) { out.gamepads = { error: String(e && e.name ? e.name + ': ' + e.message : e) }; }
  }
  return out;
})()`;
}

/** Reads the device APIs in the main world and in the isolated world of the page's main frame. */
export async function readDeviceApis(
  session: ProbeSession,
  world: CdpProbeWorld,
  frameId: string,
  spec: DeviceApiReadSpec,
): Promise<DeviceApiReadback> {
  const warnings: string[] = [];
  const out: DeviceApiReadback = { warnings };
  try {
    const r = (await session.send('Runtime.evaluate', {
      expression: deviceApiReadbackExpression(spec, true),
      returnByValue: true,
      awaitPromise: true,
    })) as { result?: { value?: DeviceApiValues }; exceptionDetails?: { text: string } };
    if (r.exceptionDetails) warnings.push(`device API read-back in the page failed: ${r.exceptionDetails.text}`);
    else if (r.result?.value) out.page = r.result.value;
  } catch (e) {
    warnings.push(`device API read-back in the page failed: ${(e as Error).message}`);
  }
  try {
    const r = await world.evaluate(frameId, deviceApiReadbackExpression(spec, false));
    if (r.ok) out.host = r.value as DeviceApiValues;
    else warnings.push(`device API read-back of the browser's own values failed: ${r.error}`);
  } catch (e) {
    warnings.push(`device API read-back of the browser's own values failed: ${(e as Error).message}`);
  }
  return out;
}

const errorOf = (v: unknown): string | undefined =>
  v && typeof v === 'object' && 'error' in v ? String((v as { error: unknown }).error) : undefined;

/** The battery attributes that differ (`name: page (expected x)`). */
export function batteryDifferences(page: Record<string, unknown>, expected: BatteryValues): string[] {
  return (['level', 'charging', 'chargingTime', 'dischargingTime'] as const)
    .filter((k) => page[k] !== expected[k])
    .map((k) => `${k}: ${JSON.stringify(page[k] ?? null)} (expected ${JSON.stringify(expected[k])})`);
}

/** The pad properties that differ, per slot. */
export function gamepadDifferences(pads: readonly GamepadReading[], expected: readonly GamepadValues[]): string[] {
  const out: string[] = [];
  const indices = [...new Set([...expected.map((p) => p.index), ...pads.map((p) => p.index)])].sort((a, b) => a - b);
  for (const i of indices) {
    const want = expected.find((p) => p.index === i);
    const got = pads.find((p) => p.index === i);
    if (!want) {
      out.push(`slot ${i}: unexpected pad ${JSON.stringify(got?.id)}`);
      continue;
    }
    if (!got) {
      out.push(`slot ${i}: no pad (expected ${JSON.stringify(want.id)})`);
      continue;
    }
    for (const k of ['id', 'mapping', 'buttons', 'axes'] as const) {
      if (got[k] !== want[k])
        out.push(`slot ${i} ${k}: ${JSON.stringify(got[k])} (expected ${JSON.stringify(want[k])})`);
    }
    if (!got.connected) out.push(`slot ${i}: not connected`);
    if (JSON.stringify(got.effects) !== JSON.stringify(want.effects))
      out.push(`slot ${i} effects: ${JSON.stringify(got.effects)} (expected ${JSON.stringify(want.effects)})`);
    if (want.effects.length > 0 && got.playEffect !== undefined && got.playEffect !== 'complete')
      out.push(`slot ${i} playEffect: ${JSON.stringify(got.playEffect)} (expected "complete")`);
  }
  return out;
}

/** Turns the read-back into evidence records and the entries' statuses. */
export function applyDeviceApiReadback(
  entries: Record<string, ReportEntry>,
  devices: DeviceApisPlan,
  rb: DeviceApiReadback,
  record: (subject: string, realm: string, expected: unknown, observed: unknown, match: boolean) => EvidenceRecord,
  cite: (e: ReportEntry, r: EvidenceRecord) => void,
): void {
  const battery = entries['devices.battery'];
  if (battery && battery.status !== 'unsupported' && devices.battery && rb.page?.battery) {
    const observed = rb.page.battery;
    const error = errorOf(observed);
    const diff = error ? [] : batteryDifferences(observed as Record<string, unknown>, devices.battery);
    const match = !error && diff.length === 0;
    cite(battery, record('devices.battery', 'window', devices.battery, observed, match));
    const host = rb.host?.battery;
    battery.observed = { battery: observed, ...(host && !errorOf(host) ? { browserBattery: host } : {}) };
    if (!match) {
      battery.deviation = error
        ? `navigator.getBattery() in the page failed: ${error}`
        : `navigator.getBattery() in the page differs: ${diff.join(', ')}`;
      setStatus(battery, 'approximate', { code: 'readback-mismatch' });
    }
  }
  const gamepads = entries['devices.gamepads'];
  if (gamepads && gamepads.status !== 'unsupported' && devices.gamepads && rb.page?.gamepads) {
    const observed = rb.page.gamepads;
    const error = errorOf(observed);
    const pads = error ? [] : (observed as { pads: GamepadReading[] }).pads;
    const diff = error ? [] : gamepadDifferences(pads, devices.gamepads);
    const host = rb.host?.gamepads;
    const pageSlots = error ? undefined : (observed as { slots: number }).slots;
    const hostSlots = host && !errorOf(host) ? (host as { slots: number }).slots : undefined;
    if (pageSlots !== undefined && hostSlots !== undefined && pageSlots !== hostSlots)
      diff.push(`${pageSlots} slots (the browser's own list has ${hostSlots})`);
    const match = !error && diff.length === 0;
    const expected = devices.gamepads.map(({ ref: _ref, ...p }) => p);
    cite(gamepads, record('devices.gamepads', 'window', expected, observed, match));
    gamepads.observed = { gamepads: observed, ...(host && !errorOf(host) ? { browserGamepads: host } : {}) };
    if (!match) {
      gamepads.deviation = error
        ? `navigator.getGamepads() in the page failed: ${error}`
        : `navigator.getGamepads() in the page differs: ${diff.slice(0, 8).join(', ')}${diff.length > 8 ? ', ...' : ''}`;
      setStatus(gamepads, 'approximate', { code: 'readback-mismatch' });
    }
  }
}
