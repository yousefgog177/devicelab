/**
 * Browser contexts (plans/13 §5): several isolated sessions in one Chromium process, each with its own profile where
 * the browser allows it.
 *
 * A context is `Target.createBrowserContext` (its own cookies, storage, cache and permissions; plans/13 §5.3) plus the
 * context profile's own launch plan, split by where each value lives (§5.2):
 *
 * - **Per context** (sent for the context only): every per-target command of the context's plan (device metrics,
 *   locale, time zone, media features, touch, geolocation, sensors, the user agent and client hints through
 *   `Emulation.setUserAgentOverride`, network conditions, the GPU values script, the keyboard layout script), applied
 *   to each page, iframe and worker of the context before its first script; browser-target commands that take a
 *   `browserContextId` (`Browser.setPermission`, ...), sent with the context's id; and the proxy when it is a server
 *   and bypass list (`Target.createBrowserContext({ proxyServer, proxyBypassList })`).
 * - **Per browser process** (fixed at launch, shared by every context): command-line switches (GPU backend, the GPU
 *   profile of devicelab's Chromium build, `--ssl-version-*`, `--lang`, colour profile, a PAC proxy), policies,
 *   `Preferences` and `Local State`, browser-target commands without a context parameter (`Emulation.addScreen`,
 *   `Browser.setGlobalPrivacyControl`), host and resource-control values, and the browser's own defaults.
 *
 * Where the context's profile asks for a per-process value other than the one the browser runs with, the context's
 * report entry is `approximate` with reason `mechanism-limited` naming the browser-wide value (`browserWide`, effect
 * `approximate`). A per-context field that also has a browser-wide side (the `--lang` switch next to
 * `Emulation.setLocaleOverride`) keeps its per-context status, which the read-back decides, and gets a note (effect
 * `note`). A context whose profile names another browser, version, channel or build is refused: one browser process
 * cannot be another browser (`incompatible`).
 */
import { STATUS_RANK } from '@devicelab/schema';
import { type ReportEntry, setStatus } from '../report.js';
import type { CdpCommandSpec, LaunchPlan, MechanismKind, PlanEntry } from '../types.js';

/** Browser-target commands that take a `browserContextId` and so can differ per context. */
export const CONTEXT_SCOPED_BROWSER_COMMANDS: ReadonlySet<string> = new Set([
  'Browser.setPermission',
  'Browser.grantPermissions',
  'Browser.resetPermissions',
  'Browser.setDownloadBehavior',
]);

/** Mechanisms whose value is fixed for the whole browser process (or its host) at launch. */
const PROCESS_KINDS: ReadonlySet<MechanismKind> = new Set([
  'switch',
  'policy',
  'preference',
  'local-state',
  'host',
  'os-user',
  'resource-control',
  'grid',
  'acquisition',
]);

/** Switches every session has (user-data-dir, transport, headless): not profile values. */
const SESSION_SWITCHES = new Set(['user-data-dir']);
const PROXY_SWITCHES = new Set(['proxy-server', 'proxy-bypass-list']);

/** A profile field whose value in this context is (partly) the browser's launch value. */
export interface BrowserWideDifference {
  field: string;
  /** What carries the value for the whole browser: `switch:--lang`, `policy:TrackingPrevention`, `preference:...`. */
  via: string;
  /** The context profile's value. */
  context: unknown;
  /** The value the browser runs with (from its launch profile); null when it was launched without one. */
  browser: unknown;
  /**
   * `approximate`: the field's value is browser-wide, so the context gets the browser's; its entry is `approximate`
   * (`mechanism-limited`). `note`: the page-visible value is per context (the read-back decides its status); only a
   * browser-wide side of it differs, which the entry's note records.
   */
  effect: 'approximate' | 'note';
  detail: string;
}

/** A difference one browser process cannot host: the context is refused. */
export interface ContextIncompatibility {
  field: string;
  context: unknown;
  browser: unknown;
  detail: string;
}

/** A browser-wide setting of the launch profile that the context's profile does not set; the context inherits it. */
export interface InheritedSetting {
  field: string;
  via: string;
  browser: unknown;
}

export interface ContextPlanSplit {
  /** The commands the context sends: per-target ones, and context-scoped browser-target ones (id added at runtime). */
  cdp: CdpCommandSpec[];
  /** Per-context proxy for `Target.createBrowserContext`, when the context's profile has a proxy server. */
  proxy?: { server: string; bypassList?: string };
  browserWide: BrowserWideDifference[];
  incompatible: ContextIncompatibility[];
  inherited: InheritedSetting[];
}

type Scope = 'context' | 'process' | 'default' | 'none';

const json = (v: unknown) => JSON.stringify(v ?? null);
const entryValue = (e: PlanEntry) => (e.applied !== undefined ? e.applied : e.requested);

function launchCommands(plan: LaunchPlan, field: string): CdpCommandSpec[] {
  return plan.cdp.filter((c) => c.phase === 'launch' && c.fields.includes(field));
}

/** Where a plan entry's value lives: the context, the browser process, the browser's own default, or nowhere. */
function scopeOf(plan: LaunchPlan, e: PlanEntry, proxyPerContext: boolean): Scope {
  if (e.field === 'network.proxy' && proxyPerContext) return 'context';
  if (e.mechanism === 'none') return 'none';
  if (e.mechanism === 'browser-default') return 'default';
  if (PROCESS_KINDS.has(e.mechanism)) return 'process';
  if (e.mechanism === 'cdp') {
    const browserWide = launchCommands(plan, e.field).some(
      (c) => c.target === 'browser' && !CONTEXT_SCOPED_BROWSER_COMMANDS.has(c.method),
    );
    return browserWide ? 'process' : 'context';
  }
  return 'context';
}

/** One entry per field: the plan's entry with the lowest expected status, as the report keeps (report.ts). */
function entryByField(plan: LaunchPlan): Map<string, PlanEntry> {
  const out = new Map<string, PlanEntry>();
  for (const e of plan.entries) {
    const prev = out.get(e.field);
    if (!prev || STATUS_RANK[e.expected] < STATUS_RANK[prev.expected]) out.set(e.field, e);
  }
  return out;
}

interface Carrier {
  key: string;
  via: string;
  fields: string[];
  value: unknown;
}

/** The browser-wide carriers of a plan other than entries: switches, policies, browser-target commands. */
function carriers(plan: LaunchPlan, proxyPerContext: boolean): Carrier[] {
  const out: Carrier[] = [];
  for (const s of plan.switches) {
    if (SESSION_SWITCHES.has(s.name) || (proxyPerContext && PROXY_SWITCHES.has(s.name))) continue;
    const via = `switch:--${s.name}`;
    out.push({ key: `${via}=${json(s.value)}`, via, fields: s.fields, value: s.value ?? true });
  }
  for (const p of plan.policies) {
    const via = `policy:${p.name}`;
    out.push({ key: `${via}=${json(p.value)}`, via, fields: p.fields, value: p.value });
  }
  for (const c of plan.cdp) {
    if (c.phase !== 'launch' || c.target !== 'browser' || CONTEXT_SCOPED_BROWSER_COMMANDS.has(c.method)) continue;
    const via = `cdp:${c.method}`;
    out.push({ key: `${via}=${json(c.params)}`, via, fields: c.fields, value: c.params });
  }
  return out;
}

const SESSION_FIELDS = new Set(['session', 'automation.protocol']);

/**
 * Splits a context profile's launch plan against the plan the browser was launched with (both from `planLaunch` for
 * the same host and options). Pure: the session uses the result to create the context and to mark its report.
 */
export function splitContextPlan(browserPlan: LaunchPlan, contextPlan: LaunchPlan): ContextPlanSplit {
  const incompatible: ContextIncompatibility[] = [];
  const b = browserPlan.browser;
  const c = contextPlan.browser;
  const running = `${b.name} ${b.version} (${b.channel}${b.build && b.build !== 'stock' ? `, ${b.build}` : ''})`;
  const identity: [string, unknown, unknown][] = [
    ['browser.name', c.name, b.name],
    ['browser.version', c.version, b.version],
    ['browser.channel', c.channel, b.channel],
    ['browser.build', c.build ?? 'stock', b.build ?? 'stock'],
  ];
  for (const [field, context, browser] of identity) {
    if (context === browser) continue;
    incompatible.push({
      field,
      context,
      browser,
      detail: `a context runs in the browser process it is created in (${running}); the context profile needs ${field.slice('browser.'.length)} ${json(context)}: launch that profile in its own browser`,
    });
  }

  // Proxy per context: a server and bypass list go to Target.createBrowserContext; a PAC script is browser-wide.
  const switchValue = (plan: LaunchPlan, name: string) => plan.switches.find((s) => s.name === name)?.value;
  const server = switchValue(contextPlan, 'proxy-server');
  const bypass = switchValue(contextPlan, 'proxy-bypass-list');
  const pac = switchValue(contextPlan, 'proxy-pac-url');
  const proxy =
    typeof server === 'string' && pac === undefined
      ? { server, ...(typeof bypass === 'string' ? { bypassList: bypass } : {}) }
      : undefined;
  const proxyPerContext = proxy !== undefined;

  const browserEntries = entryByField(browserPlan);
  const contextEntries = entryByField(contextPlan);
  const browserWide = new Map<string, BrowserWideDifference>();
  const launchedWith = `the browser was launched with profile ${browserPlan.profileId}`;

  // 1. Entries: a per-process value must equal the browser's.
  for (const [field, ce] of contextEntries) {
    if (SESSION_FIELDS.has(field) || ce.mechanism === 'acquisition') continue;
    const cs = scopeOf(contextPlan, ce, proxyPerContext);
    const be = browserEntries.get(field);
    const bs = be ? scopeOf(browserPlan, be, false) : undefined;
    let differs = false;
    if (cs === 'process')
      differs = !be || bs !== 'process' || be.via !== ce.via || json(entryValue(be)) !== json(entryValue(ce));
    else if (cs === 'default') differs = bs === 'process';
    if (!differs) continue;
    const browser = be && bs === 'process' ? entryValue(be) : null;
    const via = be && bs === 'process' ? be.via : ce.via;
    browserWide.set(field, {
      field,
      via,
      context: entryValue(ce),
      browser,
      effect: 'approximate',
      detail:
        browser === null
          ? `browser-wide (${via}): ${launchedWith}, which does not set it, so this context gets the browser's own value, not ${json(entryValue(ce))}; a context cannot change a per-process value`
          : `browser-wide (${via}): ${launchedWith}, so this context gets ${json(browser)}, not ${json(entryValue(ce))}; a context cannot change a per-process value`,
    });
  }

  // 2. Switches, policies and browser-target commands that differ, for fields the entries did not already cover.
  const bCarriers = carriers(browserPlan, false);
  const cCarriers = carriers(contextPlan, proxyPerContext);
  const bKeys = new Set(bCarriers.map((x) => x.key));
  const cKeys = new Set(cCarriers.map((x) => x.key));
  const inherited: InheritedSetting[] = [];
  const browserValue = (via: string) => bCarriers.find((x) => x.via === via)?.value ?? null;
  for (const x of cCarriers) {
    if (bKeys.has(x.key)) continue;
    for (const field of x.fields) {
      if (SESSION_FIELDS.has(field) || browserWide.has(field)) continue;
      const ce = contextEntries.get(field);
      const perContext = ce ? scopeOf(contextPlan, ce, proxyPerContext) === 'context' : false;
      const browser = browserValue(x.via);
      browserWide.set(field, {
        field,
        via: x.via,
        context: x.value,
        browser,
        effect: perContext ? 'note' : 'approximate',
        detail: perContext
          ? `the page-visible value is set per context (${ce?.via}); its browser-wide part (${x.via}) stays ${browser === null ? 'unset' : json(browser)}, as ${launchedWith}`
          : `browser-wide (${x.via}): ${launchedWith}, so this context runs with ${browser === null ? 'it unset' : json(browser)}, not ${json(x.value)}; a context cannot change a per-process value`,
      });
    }
  }
  for (const x of bCarriers) {
    if (cKeys.has(x.key)) continue;
    for (const field of x.fields) {
      if (SESSION_FIELDS.has(field) || browserWide.has(field)) continue;
      const ce = contextEntries.get(field);
      if (!ce) {
        inherited.push({ field, via: x.via, browser: x.value });
        continue;
      }
      const perContext = scopeOf(contextPlan, ce, proxyPerContext) === 'context';
      browserWide.set(field, {
        field,
        via: x.via,
        context: entryValue(ce),
        browser: x.value,
        effect: perContext ? 'note' : 'approximate',
        detail: perContext
          ? `the page-visible value is set per context (${ce.via}); its browser-wide part (${x.via}) stays ${json(x.value)}, as ${launchedWith}`
          : `browser-wide (${x.via}): ${launchedWith}, so this context runs with ${json(x.value)}; a context cannot change a per-process value`,
      });
    }
  }

  const cdp = contextPlan.cdp.filter((cmd) => cmd.target === 'page' || CONTEXT_SCOPED_BROWSER_COMMANDS.has(cmd.method));
  return {
    cdp,
    ...(proxy ? { proxy } : {}),
    browserWide: [...browserWide.values()],
    incompatible,
    inherited: dedupe(inherited),
  };
}

function dedupe(list: InheritedSetting[]): InheritedSetting[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = `${x.field}|${x.via}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Marks a context's report entries with the split: `approximate` / `mechanism-limited` for browser-wide values the
 * context could not have (even when a read-back matched: the value is the browser's, not the context's), a note for
 * per-context fields with a browser-wide side, and the per-context proxy's mechanism.
 */
export function applyContextSplit(entries: Record<string, ReportEntry>, split: ContextPlanSplit): void {
  for (const d of split.browserWide) {
    const e = entries[d.field];
    if (!e) continue;
    if (d.effect === 'note') {
      e.note = e.note ? `${e.note}; ${d.detail}` : d.detail;
      continue;
    }
    if (e.status === 'unsupported') continue;
    setStatus(e, 'approximate', { code: 'mechanism-limited', detail: d.detail });
  }
  const proxy = entries['network.proxy'];
  if (split.proxy && proxy) {
    proxy.mechanismDetail = 'cdp:Target.createBrowserContext(proxyServer, proxyBypassList)';
  }
}
