/** Accumulates switches, policies, preferences, CDP commands and report entries for one launch plan. */
import { CHROMIUM_GPU_PROFILE_SWITCH, CHROMIUM_PROFILE_SWITCH } from '@devicelab/graphics';
import { cdpCommand, chromiumField, chromiumPolicyAvailability, hasChromiumSwitch, PINNED } from '../data/index.js';
import type {
  CdpCommandSpec,
  DataStatus,
  DeviceApisPlan,
  KeyboardPlan,
  OsName,
  PlanEntry,
  PolicySpec,
  ScriptOverlayValue,
  SwitchSpec,
} from '../types.js';

/** Switches whose values combine into one comma- or semicolon-separated list. */
const LIST_SWITCHES: Record<string, string> = {
  'enable-features': ',',
  'disable-features': ',',
  'host-resolver-rules': ',',
  'origin-to-force-quic-on': ',',
  'unsafely-treat-insecure-origin-as-secure': ',',
  'enable-angle-features': ',',
  'disable-angle-features': ',',
  'enable-dawn-features': ',',
  'disable-dawn-features': ',',
  'ignore-certificate-errors-spki-list': ',',
};

const KNOWN_DATA_STATUS = new Set<DataStatus>([
  'documented',
  'needs-probe',
  'needs-device',
  'unverified',
  'unsupported',
  'not-applied',
]);

export class PlanBuilder {
  readonly entries: PlanEntry[] = [];
  readonly switches: SwitchSpec[] = [];
  readonly policies: PolicySpec[] = [];
  readonly preferences: Record<string, unknown> = {};
  readonly localState: Record<string, unknown> = {};
  readonly cdp: CdpCommandSpec[] = [];
  readonly scriptOverlay: ScriptOverlayValue[] = [];
  readonly warnings: string[] = [];
  /** The keyboard layout the session applies (plan/chromium.ts `planKeyboardLayout`). */
  keyboard: KeyboardPlan | undefined;
  /** The values the device API page scripts supply (plan/chromium.ts `planBattery`, `planGamepads`). */
  deviceApis: DeviceApisPlan = {};

  constructor(readonly ctx: { browser: string; os: OsName; major: number }) {}

  /** Research-data status and the research sources for a profile field (chromium family). */
  data(field: string): { dataStatus: DataStatus; sources: string[]; record?: ReturnType<typeof chromiumField> } {
    const rec = chromiumField(field);
    if (!rec) return { dataStatus: 'not-in-data', sources: [] };
    const ds = KNOWN_DATA_STATUS.has(rec.status as DataStatus) ? (rec.status as DataStatus) : 'not-in-data';
    const sources = [`research/emulation-support.json#chromium/${field}`];
    if (rec.source) sources.push(rec.source);
    return { dataStatus: ds, sources, record: rec };
  }

  entry(e: PlanEntry): PlanEntry {
    this.entries.push(e);
    return e;
  }

  addSwitch(spec: SwitchSpec): void {
    // devicelab's own Chromium build adds its profile switches (ADR 0015); stock Chromium's list cannot have them.
    const own = spec.name === CHROMIUM_GPU_PROFILE_SWITCH || spec.name === CHROMIUM_PROFILE_SWITCH;
    if ((spec.kind ?? 'switch') === 'switch' && !own && !hasChromiumSwitch(spec.name)) {
      this.warnings.push(`switch --${spec.name} is not in chromium-switches.json at ${PINNED.chromiumRevision}`);
    }
    const sep = LIST_SWITCHES[spec.name];
    const existing = this.switches.find((s) => s.name === spec.name);
    if (existing) {
      if (sep && spec.value !== undefined) {
        existing.value = existing.value ? `${existing.value}${sep}${spec.value}` : spec.value;
      } else if (existing.value !== spec.value) {
        this.warnings.push(`switch --${spec.name} set twice (${existing.value} / ${spec.value}); keeping the first`);
      }
      for (const f of spec.fields) if (!existing.fields.includes(f)) existing.fields.push(f);
      return;
    }
    this.switches.push({ ...spec, fields: [...spec.fields] });
  }

  /** Adds a policy when it exists for this browser, OS and version; returns the reason when it does not. */
  addPolicy(name: string, value: unknown, field: string): { ok: true } | { ok: false; reason: string } {
    const a = chromiumPolicyAvailability(name, this.ctx);
    if (!a.available) return { ok: false, reason: a.reason };
    const existing = this.policies.find((p) => p.name === name);
    if (existing) {
      existing.fields.push(field);
      existing.value = value;
    } else {
      this.policies.push({ name, value, fields: [field], scope: a.scope });
    }
    return { ok: true };
  }

  /** Sets a dotted preference path in `Default/Preferences`. */
  setPreference(dotted: string, value: unknown): void {
    setDotted(this.preferences, dotted, value);
  }

  setLocalState(dotted: string, value: unknown): void {
    setDotted(this.localState, dotted, value);
  }

  addCdp(spec: CdpCommandSpec): void {
    const rec = cdpCommand(spec.method);
    if (!rec) {
      this.warnings.push(`CDP ${spec.method} is not in devtools-protocol ${PINNED.devtoolsProtocol}`);
    } else {
      for (const k of Object.keys(spec.params)) {
        if (!rec.params.includes(k)) this.warnings.push(`CDP ${spec.method} has no parameter "${k}"`);
      }
      if (spec.phase === 'launch') {
        for (const k of rec.required) {
          if (!(k in spec.params)) this.warnings.push(`CDP ${spec.method} is missing required parameter "${k}"`);
        }
      }
    }
    this.cdp.push(spec);
  }
}

export function setDotted(target: Record<string, unknown>, dotted: string, value: unknown): void {
  const parts = dotted.split('.');
  let cur = target;
  for (const p of parts.slice(0, -1)) {
    const next = cur[p];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) cur[p] = {};
    cur = cur[p] as Record<string, unknown>;
  }
  const last = parts.at(-1);
  if (last !== undefined) cur[last] = value;
}
