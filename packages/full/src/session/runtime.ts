/**
 * Runtime updates of a running session (plans/03 section 3 "Runtime overrides", plans/09 "Runtime changes during a
 * test"): `env.update(patch)` re-resolves the profile with the patch as its `runtime` layer and plans the launch
 * again; this module works out which of the new plan's CDP commands must reach the browser now.
 *
 * - A command is sent when the new plan has it for a changed field and the old plan did not have it with the same
 *   parameters. Unchanged commands are not repeated (`Emulation.setSensorOverrideEnabled` refuses a second enable).
 * - A command the old plan had for a changed field and the new plan has no counterpart for is undone with its reset
 *   command (`Emulation.clearGeolocationOverride`, `Emulation.setEmulatedMedia` with no features, ...).
 * - Only commands that act on a running document are sent to existing targets (`LIVE_METHODS`, and page scripts marked
 *   `live`: the device API scripts update the open document themselves when they run again, `runImmediately`). Others
 *   (other init scripts, `Emulation.addScreen`) are registered for new targets only, and the update warns that open
 *   pages keep the old value. A `live` script whose field goes away is undone with its `liveReset` parameters.
 *
 * Every command goes to the targets it went to at launch: browser-target commands once (with the context's
 * `browserContextId` in a context), per-target commands to every page, iframe and worker already attached, filtered
 * by the same realm rules as the init path (`planInit(...).forTarget`).
 */
import type { CdpCommandSpec } from '../types.js';

/** CDP commands that change a running document's value at once, as a browser setting change does. */
export const LIVE_METHODS: ReadonlySet<string> = new Set([
  'Emulation.setEmulatedMedia',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setLocaleOverride',
  'Emulation.setTimezoneOverride',
  'Emulation.setTouchEmulationEnabled',
  'Emulation.setGeolocationOverride',
  'Emulation.setSensorOverrideEnabled',
  'Emulation.setSensorOverrideReadings',
  'Emulation.setUserAgentOverride',
  'Network.enable',
  'Network.emulateNetworkConditions',
  'Browser.setPermission',
]);

/** What undoes a live command when the field no longer asks for it. */
function resetFor(c: CdpCommandSpec): CdpCommandSpec | undefined {
  const base = {
    target: c.target,
    fields: c.fields,
    phase: 'launch' as const,
    ...(c.realms ? { realms: c.realms } : {}),
  };
  switch (c.method) {
    case 'Emulation.setEmulatedMedia':
      return { ...base, method: c.method, params: { features: [] } };
    case 'Emulation.setDeviceMetricsOverride':
      return { ...base, method: 'Emulation.clearDeviceMetricsOverride', params: {} };
    case 'Emulation.setLocaleOverride':
      return { ...base, method: c.method, params: {} };
    case 'Emulation.setTimezoneOverride':
      return { ...base, method: c.method, params: { timezoneId: '' } };
    case 'Emulation.setTouchEmulationEnabled':
      return { ...base, method: c.method, params: { enabled: false } };
    case 'Emulation.setGeolocationOverride':
      return { ...base, method: 'Emulation.clearGeolocationOverride', params: {} };
    case 'Emulation.setSensorOverrideEnabled':
      return { ...base, method: c.method, params: { enabled: false, type: c.params.type } };
    case 'Network.emulateNetworkConditions':
      return {
        ...base,
        method: c.method,
        params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
      };
    case 'Browser.setPermission':
      // Back to the browser's default for the permission: ask.
      return { ...base, method: c.method, params: { ...c.params, setting: 'prompt' } };
    case 'Page.addScriptToEvaluateOnNewDocument':
      return c.live && c.liveReset ? { ...base, method: c.method, params: c.liveReset, live: true } : undefined;
    default:
      return undefined;
  }
}

/** True when `key` (a report entry or plan field) is a changed profile path, inside one, or contains one. */
export function changedFieldMatcher(changed: readonly string[]): (key: string) => boolean {
  return (key) => changed.some((f) => f === key || f.startsWith(`${key}.`) || key.startsWith(`${f}.`));
}

/** Identity of a command for "the old plan already sent this": method, target and parameters. */
const commandKey = (c: CdpCommandSpec) =>
  `${c.target}|${c.method}|${c.method === 'Emulation.setSensorOverrideReadings' || c.method === 'Emulation.setSensorOverrideEnabled' || c.method === 'Browser.setPermission' ? JSON.stringify(c.params.type ?? c.params.permission ?? null) : c.method === 'Page.addScriptToEvaluateOnNewDocument' ? c.fields.join(',') : ''}`;

/** Sent to the documents already open: a live method, or a page script that updates the open document itself. */
const isLive = (c: CdpCommandSpec) => LIVE_METHODS.has(c.method) || c.live === true;

export interface RuntimeCommandDiff {
  /** Commands to send to the running browser, in plan order (resets first). */
  send: CdpCommandSpec[];
  /** Commands of the new plan for changed fields that cannot reach running documents (new targets get them). */
  notLive: CdpCommandSpec[];
}

/** The commands a runtime update must send: see the module comment. */
export function runtimeCommandDiff(
  before: readonly CdpCommandSpec[],
  after: readonly CdpCommandSpec[],
  changed: readonly string[],
): RuntimeCommandDiff {
  const affected = changedFieldMatcher(changed);
  const forChanged = (list: readonly CdpCommandSpec[]) =>
    list.filter((c) => c.phase === 'launch' && c.fields.some(affected));
  const oldCmds = forChanged(before);
  const newCmds = forChanged(after);
  const same = (a: CdpCommandSpec, b: CdpCommandSpec) =>
    a.method === b.method && a.target === b.target && JSON.stringify(a.params) === JSON.stringify(b.params);
  const send: CdpCommandSpec[] = [];
  const notLive: CdpCommandSpec[] = [];
  const newKeys = new Set(newCmds.map(commandKey));
  for (const c of oldCmds) {
    if (!isLive(c) || newKeys.has(commandKey(c))) continue;
    const reset = resetFor(c);
    if (reset) send.push(reset);
  }
  for (const c of newCmds) {
    if (oldCmds.some((o) => same(o, c))) continue;
    // A sensor override cannot be enabled twice: the old one goes first.
    const previous =
      c.method === 'Emulation.setSensorOverrideEnabled'
        ? oldCmds.find((o) => o.method === c.method && o.params.type === c.params.type)
        : undefined;
    const reset = previous ? resetFor(previous) : undefined;
    if (reset) send.push(reset);
    (isLive(c) ? send : notLive).push(c);
  }
  return { send, notLive };
}
