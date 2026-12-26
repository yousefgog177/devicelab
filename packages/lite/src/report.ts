/**
 * The applied report of a lite session, in the vocabulary of
 * docs/adr/0010-applied-report-statuses-mechanisms-evidence.md (@devicelab/schema `ReportEntry`, `AppliedReport`),
 * built like full mode's (packages/full/src/report.ts):
 * - each plan entry keeps its `expected` status;
 * - `exact` needs a matching read-back probe observation in this session (an evidence record `ev_session_<n>`);
 *   without one the entry is `approximate` with `no-evidence`, and a mismatch is `approximate` with
 *   `readback-mismatch`;
 * - `reported` stays `reported` (the probe evidence shows the value reaches the page; nothing more);
 * - values lite implements use mechanism `implementation`; `unsupported` entries use `none`;
 * - `fidelity` is always `fidelityOf(status, basis)`, and `basis` comes from the profile's provenance (`basisAt`).
 */
import { basisAt } from '@devicelab/profiles';
import {
  type Basis,
  countStatuses,
  type EvidenceRecord,
  fidelityOf,
  type Reason,
  type ReportEntry,
  type ReportStatus,
  type ResolvedProfile,
  STATUS_RANK,
} from '@devicelab/schema';
import type { LitePlanEntry, LitePlatform } from './platform.js';
import type { SurfaceReport } from './surface.js';

export interface LiteEngineInfo {
  kind: 'lite';
  phase: 'L1';
  realm: { id: 'node-v8'; name: 'v8'; version: string; node: string };
  dom: { name: 'jsdom'; version: string };
  gpu: { tier: 'values-only' };
  transport: 'node';
}

export interface LiteAppliedReport {
  schemaVersion: '1';
  session: { id: string; startedAt: string; endedAt?: string; host: { os: string; arch: string } };
  profile: { id: string };
  engine: LiteEngineInfo;
  entries: Record<string, ReportEntry>;
  evidence: EvidenceRecord[];
  summary: Record<ReportStatus, number>;
  warnings: string[];
  /** Feature gating of the probed window (counts and the ids removed and missing). */
  surface?: SurfaceReport;
}

/** Order-insensitive deep equality for plain data (probe observations against plan values). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => sameValue(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

export interface ProbeObservation {
  /** Observed values by field (from `liteProbe`); absent when the probe was not run. */
  values?: Record<string, unknown>;
  /** Why the probe could not run. */
  error?: string;
  /** URL of the page the probe ran in. */
  url?: string;
}

/** The read-back probe in a frame window (evidence realm `same-origin-iframe`). */
export interface FrameProbeObservation extends ProbeObservation {
  realm: 'same-origin-iframe';
  /** The frame's viewport: what its `innerWidth` and `innerHeight` should be (there is no layout). */
  viewport?: { width: number; height: number };
}

export interface BuildReportInput {
  sessionId: string;
  startedAt: string;
  endedAt?: string;
  resolved: ResolvedProfile;
  platform: LitePlatform;
  engine: LiteEngineInfo;
  probe: ProbeObservation;
  host: { os: string; arch: string };
  /** Feature gating audit of the probed window (absent without compatibility data). */
  surface?: SurfaceReport | undefined;
  /** Whether stylesheet media queries of the probed window use the profile's media environment. */
  stylesheetMedia?: boolean;
  /** Whether Sec-CH-UA* request headers are sent. */
  clientHints?: boolean;
  /** Whether the probed window has lite's session-scoped `fetch` (fetch.ts). */
  fetch?: boolean;
  /** The read-back probe in a frame window of the probed page's origin. */
  frameProbe?: FrameProbeObservation;
  /** Whether frame windows get the install (frames.ts). */
  frames?: boolean;
  /** What of `window.open`, `opener`, `close` and `closed` lite installed in the probed window (windows.ts). */
  windows?: { open: boolean; opener: boolean; close: boolean; closed: boolean };
}

/** What a frame window should read for a field: the page's value, with the frame's own viewport. */
function frameExpected(field: string, expected: unknown, frame: FrameProbeObservation): unknown {
  if (field === 'display.viewport' && frame.viewport && expected && typeof expected === 'object') {
    return { ...expected, innerWidth: frame.viewport.width, innerHeight: frame.viewport.height };
  }
  return expected;
}

function basisFor(resolved: ResolvedProfile, e: LitePlanEntry): Basis {
  if (e.requested === undefined) return 'none';
  try {
    return basisAt(resolved, e.profilePath ?? e.field);
  } catch {
    return 'authored';
  }
}

/**
 * The planned entries of a lite session, before any page exists (a dry run): one entry per field with the plan's
 * `expected` status. Nothing is read back, so an entry expected `exact` is `approximate` with `no-evidence` (ADR 0010),
 * as in full mode's planned report. Feature gating and stylesheet media entries need a window and are not planned.
 */
export function plannedEntries(resolved: ResolvedProfile, platform: LitePlatform): Record<string, ReportEntry> {
  const chosen = new Map<string, LitePlanEntry>();
  for (const e of platform.plan) {
    const prev = chosen.get(e.field);
    if (!prev || STATUS_RANK[e.expected] < STATUS_RANK[prev.expected]) chosen.set(e.field, e);
  }
  const entries: Record<string, ReportEntry> = {};
  for (const [field, e] of chosen) {
    const basis = basisFor(resolved, e);
    const status: ReportStatus = e.expected === 'exact' ? 'approximate' : e.expected;
    const r: ReportEntry = {
      requested: e.requested,
      expected: e.expected,
      status,
      mechanism: status === 'unsupported' ? 'none' : 'implementation',
      mechanismDetail: e.mechanismDetail,
      basis,
      fidelity: fidelityOf(status, basis),
    };
    if (e.applied !== undefined) r.applied = e.applied;
    if (e.expected !== 'unsupported') r.realms = ['window'];
    if (e.expected === 'exact')
      r.reason = { code: 'no-evidence', detail: 'planned: nothing is read back in a dry run' };
    else if (e.reason && (status === 'approximate' || status === 'unsupported')) r.reason = e.reason;
    if (e.deviation) r.deviation = e.deviation;
    if (e.note) r.note = e.note;
    entries[field] = r;
  }
  return entries;
}

export function buildReport(input: BuildReportInput): LiteAppliedReport {
  const { resolved, platform, probe } = input;
  const evidence: EvidenceRecord[] = [];
  const entries: Record<string, ReportEntry> = {};
  const warnings = [...platform.warnings];
  if (probe.error) warnings.push(`read-back probe failed: ${probe.error}`);
  const frame = input.frameProbe;
  if (frame?.error) warnings.push(`read-back probe in a ${frame.realm} failed: ${frame.error}`);
  const engineConfig: Record<string, unknown> = {
    engine: 'lite',
    realm: input.engine.realm.id,
    v8: input.engine.realm.version,
    dom: `${input.engine.dom.name}@${input.engine.dom.version}`,
    gpu: input.engine.gpu.tier,
    transport: input.engine.transport,
  };
  const components: Record<string, string> = {
    jsdom: input.engine.dom.version,
    node: input.engine.realm.node,
    v8: input.engine.realm.version,
  };

  // One entry per field; the lowest expected status wins (ADR 0010 section 2).
  const chosen = new Map<string, LitePlanEntry>();
  for (const e of platform.plan) {
    const prev = chosen.get(e.field);
    if (!prev || STATUS_RANK[e.expected] < STATUS_RANK[prev.expected]) chosen.set(e.field, e);
  }

  for (const [field, e] of chosen) {
    const basis = basisFor(resolved, e);
    let status: ReportStatus = e.expected;
    let reason: Reason | undefined = e.reason;
    let deviation = e.deviation;
    let evidenceIds: string[] | undefined;
    let frameRealm = false;
    const implemented = e.expected !== 'unsupported';

    if (implemented && e.probe && probe.values && Object.hasOwn(probe.values, field)) {
      const expected = e.probeExpect ?? e.applied ?? e.requested;
      const observed = probe.values[field];
      const match = sameValue(expected, observed);
      const id = `ev_session_${evidence.length + 1}`;
      const rec: EvidenceRecord = {
        id,
        kind: 'probe',
        subject: field,
        engineConfig,
        components,
        realms: ['window'],
        expected,
        observed,
        match,
        at: new Date().toISOString(),
      };
      evidence.push(rec);
      evidenceIds = [id];
      if (!match) {
        status = 'approximate';
        reason = { code: 'readback-mismatch', detail: `observed ${JSON.stringify(observed)}` };
        deviation = deviation ?? `the page reads ${JSON.stringify(observed)}`;
      }
      if (frame?.values && Object.hasOwn(frame.values, field)) {
        const frameWants = frameExpected(field, expected, frame);
        const frameObserved = frame.values[field];
        const frameMatch = sameValue(frameWants, frameObserved);
        const frameId = `ev_session_${evidence.length + 1}`;
        evidence.push({
          ...rec,
          id: frameId,
          realms: [frame.realm],
          expected: frameWants,
          observed: frameObserved,
          match: frameMatch,
        });
        evidenceIds.push(frameId);
        frameRealm = true;
        if (!frameMatch && match) {
          status = 'approximate';
          reason = { code: 'readback-mismatch', detail: `${frame.realm} observed ${JSON.stringify(frameObserved)}` };
          deviation = deviation ?? `a same-origin iframe reads ${JSON.stringify(frameObserved)}`;
        }
      }
    } else if (e.expected === 'exact') {
      status = 'approximate';
      reason = { code: 'no-evidence', ...(probe.error ? { detail: probe.error } : {}) };
    }

    const r: ReportEntry = {
      requested: e.requested,
      expected: e.expected,
      status,
      mechanism: status === 'unsupported' ? 'none' : 'implementation',
      mechanismDetail: e.mechanismDetail,
      basis,
      fidelity: fidelityOf(status, basis),
    };
    if (e.applied !== undefined) r.applied = e.applied;
    if (evidenceIds) {
      const rec = evidence.find((x) => x.id === evidenceIds[0]) as EvidenceRecord;
      r.observed = rec.observed;
      r.verifiedBy = ['probe'];
      r.evidence = evidenceIds;
    }
    if (implemented) r.realms = frameRealm && frame ? ['window', frame.realm] : ['window'];
    if (reason && (status === 'approximate' || status === 'unsupported')) r.reason = reason;
    if (deviation) r.deviation = deviation;
    if (e.note) r.note = e.note;
    entries[field] = r;
  }

  addSurfaceEntries(input, entries, evidence, engineConfig, components);

  return {
    schemaVersion: '1',
    session: {
      id: input.sessionId,
      startedAt: input.startedAt,
      ...(input.endedAt ? { endedAt: input.endedAt } : {}),
      host: input.host,
    },
    profile: { id: platform.profileId },
    engine: input.engine,
    entries,
    evidence,
    summary: countStatuses(entries),
    warnings,
    ...(input.surface ? { surface: input.surface } : {}),
  };
}

const sample = (ids: string[], n = 8) =>
  ids.length <= n ? ids.join(', ') : `${ids.slice(0, n).join(', ')} and ${ids.length - n} more`;

/** Entries for feature gating, CSS.supports and stylesheet media (not profile fields: derived from the browser). */
function addSurfaceEntries(
  input: BuildReportInput,
  entries: Record<string, ReportEntry>,
  evidence: EvidenceRecord[],
  engineConfig: Record<string, unknown>,
  components: Record<string, string>,
): void {
  const { resolved, platform } = input;
  let basis: Basis;
  try {
    basis = basisAt(resolved, 'browser');
  } catch {
    basis = 'authored';
  }
  const requested = `${platform.browser.name} ${platform.browser.version}`;
  const put = (field: string, e: Omit<ReportEntry, 'basis' | 'fidelity' | 'requested'>, ev?: [unknown, unknown]) => {
    const r: ReportEntry = { requested, ...e, basis, fidelity: fidelityOf(e.status, basis) };
    if (ev) {
      const id = `ev_session_${evidence.length + 1}`;
      const match = sameValue(ev[0], ev[1]);
      evidence.push({
        id,
        kind: 'probe',
        subject: field,
        engineConfig,
        components,
        realms: ['window'],
        expected: ev[0],
        observed: ev[1],
        match,
        at: new Date().toISOString(),
      });
      r.observed = ev[1];
      r.verifiedBy = ['probe'];
      r.evidence = [id];
      if (!match && r.status === 'exact') {
        r.status = 'approximate';
        r.fidelity = fidelityOf('approximate', basis);
        r.reason = { code: 'readback-mismatch', detail: `observed ${JSON.stringify(ev[1])}` };
      }
    }
    entries[field] = r;
  };
  const s = input.surface;
  if (!platform.compat || !s) {
    put('surface.gating', {
      expected: 'unsupported',
      status: 'unsupported',
      mechanism: 'none',
      mechanismDetail: 'none',
      reason: { code: 'no-mechanism', detail: `no compatibility data for ${requested}` },
    });
  } else {
    const data = `${s.data.dataset} ${s.data.revision} (${s.browser} ${s.version})`;
    const kind = (field: string, prefix: string, label: string, c: SurfaceReport['builtins'], detail: string) => {
      const ofKind = (ids: string[]) => ids.filter((id) => id.startsWith(prefix));
      const missing = ofKind(s.missing);
      const removed = ofKind(s.removed);
      const complete = c.missing === 0 && c.missingWithParent === 0;
      put(
        field,
        {
          expected: complete ? 'exact' : 'approximate',
          status: complete ? 'exact' : 'approximate',
          applied: { data, ...c },
          mechanism: 'implementation',
          mechanismDetail: detail,
          realms: ['window'],
          ...(complete
            ? {}
            : {
                reason: {
                  code: 'mechanism-limited' as const,
                  detail: `${c.missing + c.missingWithParent} ${label} records ${requested} supports are not in the realm and are not implemented`,
                },
                deviation: `missing: ${sample(missing)}`,
              }),
          note: `${c.removed} removed for ${requested}${removed.length ? ` (${sample(removed, 5)})` : ''}; ${ofKind(s.inherited).length} kept because a supported subinterface inherits them; ${c.matched} of ${c.records} records match the version`,
        },
        // Read-back: the realm exposes none of the records the version lacks.
        [[], ofKind(s.notRemovable)],
      );
    };
    kind(
      'surface.builtins',
      'javascript.',
      'JavaScript built-in',
      s.builtins,
      'lite:delete javascript.builtins members the version lacks',
    );
    kind(
      'surface.interfaces',
      'api.',
      'Web API',
      s.interfaces,
      'lite:delete api interfaces and members the version lacks',
    );
    const sc = s.secureContext;
    put(
      'surface.secureContext',
      {
        expected: 'exact',
        status: 'exact',
        applied: { records: sc.records, applies: sc.applies, secureContext: sc.secureContext, removed: sc.removed },
        mechanism: 'implementation',
        mechanismDetail: 'lite:delete secure_context_required features in insecure windows',
        realms: ['window'],
        note: sc.secureContext
          ? 'the probed window is a secure context: nothing is removed'
          : `${sc.removed.length} features removed from this insecure window`,
      },
      [[], sc.stillPresent],
    );
    put('surface.css', {
      expected: 'approximate',
      status: 'approximate',
      applied: { data, ...s.css },
      mechanism: 'implementation',
      mechanismDetail: 'lite:CSS.supports from css.properties/types/selectors data and jsdom grammar',
      realms: ['window'],
      reason: {
        code: 'mechanism-limited',
        detail:
          "values are checked against the version's property keywords, functions and units, and against jsdom's grammar only for the properties jsdom parses",
      },
    });
  }
  put('css.media', {
    expected: input.stylesheetMedia ? 'approximate' : 'unsupported',
    status: input.stylesheetMedia ? 'approximate' : 'unsupported',
    mechanism: input.stylesheetMedia ? 'implementation' : 'none',
    mechanismDetail: input.stylesheetMedia
      ? 'lite:jsdom stylesheet media queries evaluated by the matchMedia evaluator'
      : 'none',
    ...(input.stylesheetMedia
      ? {
          realms: ['window'],
          reason: {
            code: 'mechanism-limited' as const,
            detail:
              "@media, <link media> and @import media match as matchMedia() does; the cascade and computed values are jsdom's",
          },
        }
      : {
          reason: {
            code: 'no-mechanism' as const,
            detail: 'jsdom was loaded before @devicelab/lite, so its fixed media environment applies to style sheets',
          },
        }),
  });
  if (input.fetch) {
    put('area.fetch', {
      expected: 'approximate',
      status: 'approximate',
      mechanism: 'implementation',
      mechanismDetail: 'lite:window.fetch over Node fetch (undici), scoped to the session',
      realms: ['window'],
      reason: {
        code: 'mechanism-limited',
        detail:
          "same-origin, loopback and data: URLs only (others reject with a TypeError that says so), with the profile's User-Agent, Accept-Language, client hints and the session's cookies",
      },
      deviation:
        'no CORS checks, HTTP cache, streaming bodies or Request/Response constructors; the response is read whole before the promise resolves',
    });
  }
  const frame = input.frameProbe;
  if (input.frames) {
    const checked = frame?.values ? evidence.filter((r) => r.realms.includes(frame.realm)) : [];
    const mismatched = checked.filter((r) => !r.match).map((r) => r.subject);
    put('area.frames', {
      expected: 'approximate',
      status: 'approximate',
      mechanism: 'implementation',
      mechanismDetail:
        "lite:the page's install on every iframe and frame window jsdom creates, before its scripts run; one session clock for all windows",
      realms: frame?.values ? ['window', frame.realm] : ['window'],
      reason: {
        code: 'mechanism-limited',
        detail:
          "platform values, feature gating, Date and Intl, the session clock, client hints and fetch for the frame's origin are the page's; a frame's viewport is its width and height attributes (no layout)",
      },
      deviation:
        'jsdom does not enforce cross-origin access between windows, sandbox or srcdoc, and does not navigate frames except by src changes',
      note: frame?.values
        ? `read back in a same-origin iframe: ${checked.length - mismatched.length} of ${checked.length} probe fields match${mismatched.length ? ` (mismatch: ${sample(mismatched, 5)})` : ''}`
        : `no frame read-back${frame?.error ? `: ${frame.error}` : ''}`,
    });
  } else {
    put('area.frames', {
      expected: 'unsupported',
      status: 'unsupported',
      mechanism: 'none',
      mechanismDetail: 'none',
      reason: {
        code: 'no-mechanism',
        detail: "jsdom's frame loading could not be hooked: frame windows have jsdom's and Node.js's defaults",
      },
    });
  }
  const w = input.windows;
  if (w?.open) {
    put('area.windows', {
      expected: 'approximate',
      status: 'approximate',
      mechanism: 'implementation',
      mechanismDetail: `lite:window.open() opens a new page of the session; installed: ${(['open', 'opener', 'close', 'closed'] as const).filter((k) => w[k]).join(', ')}`,
      realms: ['window'],
      reason: {
        code: 'mechanism-limited',
        detail:
          "open() returns a handle that forwards to the new page's current window and keeps its identity across the navigations lite performs; noopener and noreferrer, named targets, opener, closed, close() and postMessage() with origin and source",
      },
      deviation:
        "inside the opened page its own window is jsdom's, not the handle, so identity checks across that line fail; navigations started by page scripts (location.href) are not performed by jsdom; postMessage data is not cloned; no popup blocking, window features or _self/_parent targets from frames",
    });
  }
}
