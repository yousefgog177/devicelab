/**
 * Launch planning for stock Firefox (plans/04 §6.1–§6.3), from research data only:
 * - field → mechanism: research/emulation-support.json `gecko` records (PINNED.geckoFields);
 * - WebDriver BiDi support at the pinned tag: research/emulation/bidi-support.json (D-012);
 * - pref names and defaults: research/browsers/gecko-prefs.json;
 * - policies: research/emulation/gecko-policies.json; policies.json goes to the session's own clone of the install
 *   (`distribution/`), never to a shared installation;
 * - GPU identity: @devicelab/graphics (`webgl.override-unmasked-*`, sanitised by Firefox's SanitizeRenderer,
 *   research/gpu-identity-options.md §8).
 *
 * Firefox's automation indicators (Marionette / Remote Agent, `navigator.webdriver`, `remote.prefs.recommended`) stay
 * as Firefox sets them: the planner writes none of those prefs.
 */
import { emptyStatusCounts } from '@devicelab/schema';
import {
  FIREFOX_DATA_MAJOR,
  geckoField,
  geckoPolicyAvailability,
  geckoPreferencesPolicyAllows,
  PINNED,
} from '../data/index.js';
import type {
  BidiCommandSpec,
  BrowserResolution,
  FirefoxLaunchConfig,
  FullProfile,
  GraphicsPlanner,
  HostInfo,
  LaunchPlan,
  PlanEntry,
  Reason,
  SwitchSpec,
} from '../types.js';
import { majorOf } from '../version.js';
import { PlanBuilder } from './builder.js';
import { planGpu } from './gpu.js';

export const FIREFOX_PROFILE_DIR_PLACEHOLDER = '<session-root>/firefox-profile';
export const FIREFOX_INSTALL_CLONE_PLACEHOLDER = '<session-root>/firefox-install';

export interface FirefoxPlanOptions {
  host: HostInfo;
  graphics: GraphicsPlanner;
  /** Firefox profile directory (`-profile`); defaults to a placeholder the session replaces. */
  profileDir?: string;
  headless?: boolean;
  warnings: string[];
}

type PrefValue = string | number | boolean;

const BIDI_SPEC = 'research/emulation/bidi-support.json';
const PREFS_SOURCE = 'research/browsers/gecko-prefs.json';
const POLICIES_SOURCE = 'research/emulation/gecko-policies.json';

/** Fields that describe the profile itself, or are planned elsewhere in this module. */
const META_FIELDS = new Set([
  'id',
  'description',
  'extends',
  'schemaVersion',
  'sources',
  'tags',
  'browser.name',
  'browser.version',
  'browser.channel',
  'browser.engine',
  'browser.surface',
  'cpu.ref',
  'network.ref',
  'theme.ref',
  'fonts.ref',
  'display.ref',
  'automation.protocol',
]);

const RESEARCH_PREF_NAMES = new Set(
  Object.values(PINNED.geckoFields)
    .filter((r) => r.kind === 'gecko-pref' && r.name)
    .map((r) => r.name as string),
);

const why = (code: Reason['code'], detail: string): Reason => ({ code, detail });

/** A value at a dotted path of the planner's profile view (`permissions.<name>` is expanded by the caller). */
function valueAt(profile: FullProfile, field: string): unknown {
  if (field === 'browser.userAgent') return profile.browser.userAgent?.string;
  let cur: unknown = profile;
  for (const p of field.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

const TLS: Record<string, number> = { '1.0': 1, '1.1': 2, '1.2': 3, '1.3': 4 };
const bool01 = (v: unknown) => (v ? 1 : 0);

/**
 * Value conversion for the pref-backed fields: the prefs to write, or an approximation / refusal with its reason.
 * `null` prefs mean "leave Firefox's default" (the profile asks for the browser default).
 */
type Conversion =
  | { prefs: Record<string, PrefValue> | null; expected?: 'exact' }
  | { prefs: Record<string, PrefValue> | null; expected: 'approximate' | 'unsupported'; reason: Reason };

function convert(field: string, pref: string, v: unknown, host: HostInfo): Conversion | undefined {
  const one = (value: PrefValue): Conversion => ({ prefs: { [pref]: value } });
  const tri = () => (v === 'default' ? { prefs: null } : one(v === 'on'));
  switch (field) {
    case 'browser.userAgent':
      return typeof v === 'string' ? one(v) : undefined;
    case 'browser.settings.languages':
      return Array.isArray(v) ? one(v.join(',')) : undefined;
    case 'browser.settings.autoplay': {
      const map: Record<string, number> = { allow: 0, 'block-audible': 1, 'block-all': 5 };
      return v === 'default' ? { prefs: null } : map[String(v)] === undefined ? undefined : one(map[String(v)] ?? 1);
    }
    case 'browser.settings.defaultFontSize':
    case 'browser.settings.minimumFontSize':
      return typeof v === 'number' ? one(v) : undefined;
    case 'browser.settings.doNotTrack':
    case 'browser.settings.globalPrivacyControl':
      return one(Boolean(v));
    case 'browser.settings.popups':
      return one(v === 'block');
    case 'browser.settings.memorySaver':
      if (v === 'on-battery')
        return {
          prefs: { [pref]: true },
          expected: 'approximate',
          reason: why('mechanism-limited', `${pref} has no battery-only mode; unloading on low memory is always on`),
        };
      return one(v === 'on');
    case 'browser.settings.thirdPartyCookies': {
      if (v === 'default') return { prefs: null };
      if (v === 'allow') return one(0);
      if (v === 'block') return one(1);
      return {
        prefs: null,
        expected: 'unsupported',
        reason: why('mechanism-limited', `${pref} has no private-browsing-only value for "${String(v)}"`),
      };
    }
    case 'browser.settings.trackingPrevention': {
      if (v === 'standard' || v === 'strict' || v === 'custom') return one(v);
      return {
        prefs: null,
        expected: 'unsupported',
        reason: why(
          'mechanism-limited',
          `${pref} takes standard, strict or custom; "${String(v)}" is another browser's`,
        ),
      };
    }
    case 'cpu.hardwareConcurrency': {
      const n = Number(v);
      if (host.logicalCpus !== undefined && n > host.logicalCpus)
        return {
          prefs: { [pref]: n },
          expected: 'approximate',
          reason: why('host-limited', `Firefox clamps ${pref} to the real count (${host.logicalCpus} on this host)`),
        };
      return one(n);
    }
    case 'theme.reducedMotion':
    case 'theme.reducedTransparency':
    case 'theme.invertedColors':
      return one(bool01(v));
    case 'network.protocols.http2':
      return one(Boolean(v));
    case 'network.protocols.http3':
      if (v === 'force')
        return {
          prefs: { [pref]: true },
          expected: 'approximate',
          reason: why(
            'mechanism-limited',
            `${pref} enables HTTP/3; forcing it per origin is network.protocols.forceQuicOn`,
          ),
        };
      return v === 'auto' ? { prefs: null } : one(false);
    case 'network.tls.minVersion':
    case 'network.tls.maxVersion':
      return TLS[String(v)] === undefined ? undefined : one(TLS[String(v)] ?? 4);
    case 'network.tls.encryptedClientHello':
    case 'network.tls.postQuantumKeyAgreement':
      return tri();
    case 'input.touch':
      return one(v === false ? 0 : Number(v));
    default:
      return undefined;
  }
}

class FirefoxPlan {
  readonly userJs: Record<string, PrefValue> = {};
  readonly policies: Record<string, unknown> = {};
  readonly bidi: BidiCommandSpec[] = [];
  readonly env: Record<string, string> = {};

  constructor(
    readonly b: PlanBuilder,
    readonly host: HostInfo,
  ) {}

  data(field: string) {
    const rec = geckoField(field);
    const sources = rec ? [`research/emulation-support.json#gecko/${field}`, ...(rec.source ? [rec.source] : [])] : [];
    return { rec, sources };
  }

  setPref(name: string, value: PrefValue): void {
    // Prefs read without a default (general.useragent.override, ui.* look-and-feel ints) are named by the
    // emulation-support records though gecko-prefs.json has no definition for them.
    if (!(name in PINNED.geckoPrefDefaults) && !RESEARCH_PREF_NAMES.has(name)) {
      this.b.warnings.push(`pref ${name} is in neither ${PREFS_SOURCE} nor the gecko emulation records`);
    }
    this.userJs[name] = value;
  }

  /** Plans a BiDi command for a field from Firefox's support at the pinned tag. */
  command(
    field: string,
    requested: unknown,
    method: string,
    params: Record<string, unknown>,
    phase: BidiCommandSpec['phase'] = 'launch',
    note?: string,
  ): void {
    const support = PINNED.firefoxBidiCommands[method];
    const base = { field, requested, via: `bidi:${method}`, sources: [...this.data(field).sources, BIDI_SPEC] };
    if (!support || support.firefox === 'absent') {
      this.b.entry({
        ...base,
        mechanism: 'none',
        expected: 'unsupported',
        reason: why(
          'no-mechanism',
          support
            ? `Firefox ${FIREFOX_DATA_MAJOR} has no ${method} (D-012)`
            : `${method} is not a WebDriver BiDi command in ${BIDI_SPEC}`,
        ),
        dataStatus: 'unsupported',
      });
      return;
    }
    this.bidi.push({ method, params, fields: [field], support: support.firefox, phase });
    const partial = support.firefox === 'partial';
    this.b.entry({
      ...base,
      mechanism: 'cdp',
      expected: partial ? 'approximate' : 'exact',
      ...(partial
        ? {
            reason: why(
              'mechanism-limited',
              `Firefox's ${method} throws UnsupportedOperationError for some arguments (emulation root module lines ${(support.partialLines ?? []).join(', ') || '?'})`,
            ),
          }
        : {}),
      note: [`WebDriver BiDi command (the plan's "cdp" mechanism kind covers protocol commands)`, note]
        .filter(Boolean)
        .join('; '),
      dataStatus: 'documented',
    });
  }

  prefEntry(field: string, requested: unknown, prefs: Record<string, PrefValue>, extra: Partial<PlanEntry> = {}): void {
    for (const [k, v] of Object.entries(prefs)) this.setPref(k, v);
    const names = Object.keys(prefs);
    const src = names.map((n) => PINNED.geckoPrefDefaults[n]?.source).filter((x): x is string => !!x);
    this.b.entry({
      field,
      requested,
      ...(names.length === 1 && prefs[names[0] ?? ''] !== requested ? { applied: prefs[names[0] ?? ''] } : {}),
      mechanism: 'preference',
      via: `preference:${names.join(',')}`,
      expected: 'exact',
      sources: [...this.data(field).sources, ...src],
      ...extra,
    });
  }

  policy(name: string, value: unknown, field: string, requested: unknown, major: number): boolean {
    const a = geckoPolicyAvailability(name, major);
    if (!a.available) {
      this.b.entry({
        field,
        requested,
        mechanism: 'none',
        via: `policy:${name}`,
        expected: 'unsupported',
        reason: why('no-mechanism', a.reason),
      });
      return false;
    }
    this.policies[name] = value;
    this.b.policies.push({ name, value, fields: [field], scope: 'browser' });
    return true;
  }
}

/** Plans one field from its research record. */
function planField(fp: FirefoxPlan, profile: FullProfile, field: string, requested: unknown, major: number): void {
  const { b, host } = fp;
  const { rec, sources } = fp.data(field.startsWith('permissions.') ? 'permissions.<name>' : field);
  if (!rec) {
    b.entry({
      field,
      requested,
      mechanism: 'none',
      via: 'none',
      expected: 'unsupported',
      reason: why('no-mechanism', 'no Firefox mechanism in research/emulation-support.json (gecko)'),
      dataStatus: 'not-in-data',
    });
    return;
  }
  const ds = (rec.status || 'not-in-data') as NonNullable<PlanEntry['dataStatus']>;
  switch (rec.kind) {
    case 'gecko-pref': {
      const pref = rec.name ?? '';
      const c = convert(field, pref, requested, host);
      if (!c) {
        b.entry({
          field,
          requested,
          mechanism: 'none',
          via: `preference:${pref}`,
          expected: 'unsupported',
          reason: why(
            'not-applied',
            `${pref} is the Firefox mechanism; this planner has no value conversion for it yet`,
          ),
          dataStatus: ds,
          sources,
        });
        return;
      }
      if (c.prefs === null && (c.expected ?? 'exact') === 'exact') {
        b.entry({
          field,
          requested,
          mechanism: 'browser-default',
          via: `preference:${pref}`,
          expected: 'exact',
          sources,
        });
        return;
      }
      const extra: Partial<PlanEntry> = {
        dataStatus: ds,
        ...('reason' in c ? { expected: c.expected, reason: c.reason } : {}),
        ...(rec.status === 'needs-probe' ? { note: rec.note ?? 'needs a probe on a real Firefox' } : {}),
      };
      if (c.prefs === null) {
        b.entry({ field, requested, mechanism: 'none', via: `preference:${pref}`, sources, ...extra } as PlanEntry);
        return;
      }
      fp.prefEntry(field, requested, c.prefs, extra);
      return;
    }
    case 'bidi': {
      const method = rec.name ?? '';
      if (field === 'permissions.prompts') {
        // How prompts are answered, not a permission named "prompts" (as in the Chromium planner): manual leaves
        // Firefox's prompts as they are; accept/deny/dismiss are answered by the prompt handler as they open.
        if (requested === 'manual') {
          b.entry({ field, requested, mechanism: 'browser-default', via: 'browser-default', expected: 'exact' });
        } else {
          b.entry({
            field,
            requested,
            mechanism: 'host',
            via: 'instrumentation:prompt-handler',
            expected: 'exact',
            delegatedTo: '@devicelab/instrumentation',
            note: 'prompts are answered as they open (needs-probe)',
            dataStatus: ds,
            sources,
          });
        }
        return;
      }
      if (field.startsWith('permissions.')) {
        const name = field.slice('permissions.'.length);
        fp.command(
          field,
          requested,
          method,
          { descriptor: { name }, state: requested },
          'runtime',
          'sent per origin once the page origin is known',
        );
        return;
      }
      if (field === 'devices.geolocation') {
        const g = requested as { latitude: number; longitude: number; accuracy?: number } | { route: string };
        if ('route' in g) {
          fp.b.entry({
            field,
            requested,
            mechanism: 'host',
            via: 'host:geolocation-route',
            expected: 'exact',
            delegatedTo: '@devicelab/vdev',
            note: 'a route is replayed at run time',
          });
          return;
        }
        fp.command(field, requested, method, {
          coordinates: { latitude: g.latitude, longitude: g.longitude, accuracy: g.accuracy ?? 1 },
        });
        return;
      }
      if (field === 'display.orientation') {
        const type = String(requested);
        const natural = type.startsWith('portrait') ? 'portrait' : 'landscape';
        fp.command(field, requested, method, { screenOrientation: { natural, type } });
        return;
      }
      if (field === 'display.viewport') {
        const v = requested as { width: number; height: number };
        const dpr = profile.display?.scaleFactor;
        fp.command(field, requested, method, {
          viewport: { width: v.width, height: v.height },
          ...(dpr ? { devicePixelRatio: dpr } : {}),
        });
        return;
      }
      if (field === 'theme.contrast') {
        fp.command(field, requested, method, { features: [{ name: 'prefers-contrast', value: requested }] });
        return;
      }
      if (field.startsWith('automation.agentSignature')) {
        b.entry({
          field,
          requested,
          mechanism: 'none',
          via: `bidi:${method}`,
          expected: 'unsupported',
          reason: why('delegate-missing', 'request signing needs the network delegate (network.addIntercept)'),
          sources,
        });
        return;
      }
      fp.command(field, requested, method, {});
      return;
    }
    case 'gecko-policy': {
      if (field === 'network.trust.extraRoots') {
        const roots = Array.isArray(requested) ? requested.map(String) : [String(requested)];
        if (fp.policy('Certificates', { Install: roots }, field, requested, major)) {
          b.entry({
            field,
            requested,
            mechanism: 'policy',
            via: 'policy:Certificates.Install',
            expected: 'exact',
            note: 'certificate files are copied next to the session policies.json; the session resolves the paths',
            sources: [...sources, POLICIES_SOURCE],
          });
        }
        return;
      }
      b.entry({
        field,
        requested,
        mechanism: 'none',
        via: `policy:${rec.name ?? ''}`,
        expected: 'unsupported',
        reason: why('not-applied', `policy ${rec.name ?? ''} has no value conversion in this planner yet`),
        sources,
      });
      return;
    }
    case 'marionette':
      b.entry({
        field,
        requested,
        mechanism: 'none',
        via: `marionette:${rec.name ?? ''}`,
        expected: 'unsupported',
        reason: why(
          'delegate-missing',
          `available only as the Marionette command ${rec.name ?? ''} (D-012); the session speaks WebDriver BiDi`,
        ),
        sources,
      });
      return;
    case 'host':
    case 'os-user':
    case 'resource-control': {
      const delegatedTo =
        rec.kind === 'host'
          ? 'host placement (@devicelab/grid)'
          : rec.kind === 'os-user'
            ? 'os-user provisioning'
            : 'resource shaping (plans/04 §11)';
      b.entry({
        field,
        requested,
        mechanism: rec.kind,
        via: `${rec.kind}:${field}`,
        expected: 'exact',
        delegatedTo,
        dataStatus: ds,
        sources,
      });
      return;
    }
    default:
      b.entry({
        field,
        requested,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: why(
          'no-mechanism',
          rec.kind === 'not-applied'
            ? 'does not apply to Firefox (research: not-applied)'
            : `Firefox ${FIREFOX_DATA_MAJOR} has no mechanism (research: ${rec.status})`,
        ),
        dataStatus: ds,
        sources,
      });
  }
}

/** Fields with values in the profile, as research field names (`permissions.<name>` expanded). */
function requestedFields(profile: FullProfile): { field: string; value: unknown }[] {
  const out: { field: string; value: unknown }[] = [];
  const seen = new Set<string>();
  const names = new Set([...Object.keys(PINNED.geckoFields), ...Object.keys(PINNED.chromiumFields)]);
  for (const field of [...names].sort()) {
    if (META_FIELDS.has(field) || field.startsWith('gpu.') || field.startsWith('os.')) continue;
    if (field === 'permissions.<name>') {
      // `prompts` is its own field (permissions.prompts), planned once from its own record.
      for (const [name, state] of Object.entries(profile.permissions ?? {}))
        if (name !== 'prompts') out.push({ field: `permissions.${name}`, value: state });
      continue;
    }
    if (field.includes('<')) continue;
    const value = valueAt(profile, field);
    if (value === undefined) continue;
    // A parent already planned covers its children (names are sorted, so a parent comes first).
    if ([...seen].some((s) => field.startsWith(`${s}.`))) continue;
    seen.add(field);
    out.push({ field, value });
  }
  return out.sort((a, b) => a.field.localeCompare(b.field));
}

function renderUserJs(prefs: Record<string, PrefValue>): string {
  const lines = ['// Written by @devicelab/full for one session (plans/04 §6.2).'];
  for (const k of Object.keys(prefs).sort())
    lines.push(`user_pref(${JSON.stringify(k)}, ${JSON.stringify(prefs[k])});`);
  return `${lines.join('\n')}\n`;
}

/** The launch plan for stock Firefox. */
export function planFirefoxLaunch(
  profile: FullProfile,
  browser: BrowserResolution,
  opts: FirefoxPlanOptions,
): LaunchPlan {
  const { host } = opts;
  const major = /^\d/.test(browser.version) ? majorOf(browser.version) : FIREFOX_DATA_MAJOR;
  const b = new PlanBuilder({ browser: browser.name, os: profile.os.name, major });
  b.warnings.push(...opts.warnings);
  const fp = new FirefoxPlan(b, host);

  // Command line: Firefox's own options (not Chromium switches), rendered by renderFirefoxArgs.
  const profileDir = opts.profileDir ?? FIREFOX_PROFILE_DIR_PLACEHOLDER;
  const switches: SwitchSpec[] = [
    { name: 'profile', value: profileDir, fields: ['session'] },
    { name: 'no-remote', fields: ['session'] },
    { name: 'new-instance', fields: ['session'] },
    { name: 'remote-debugging-port', value: '0', fields: ['automation.protocol'] },
  ];
  if (opts.headless) switches.push({ name: 'headless', fields: ['session'] });
  b.switches.push(...switches);

  b.entry({
    field: 'browser.name',
    requested: profile.browser.name,
    mechanism: 'acquisition',
    via: `acquisition:${browser.source}`,
    expected: 'exact',
  });
  // Keep the pinned build: application updates off in the session's clone of the install.
  const pinned = fp.policy('DisableAppUpdate', true, 'browser.version', profile.browser.version, major);
  const majorOnly = /^\d+$/.test(browser.version);
  b.entry({
    field: 'browser.version',
    requested: profile.browser.version,
    applied: browser.version,
    mechanism: 'acquisition',
    via: `acquisition:${browser.source}`,
    expected: majorOnly ? 'approximate' : 'exact',
    ...(majorOnly ? { reason: why('unknown-input', 'major only; resolved to an exact build at acquisition') } : {}),
    ...(pinned ? { note: 'policy DisableAppUpdate keeps the session on the acquired build' } : {}),
  });
  const proto = geckoField('automation.protocol');
  b.entry({
    field: 'automation.protocol',
    requested: 'webdriver-bidi',
    mechanism: 'switch',
    via: 'switch:--remote-debugging-port',
    expected: 'exact',
    note: "WebDriver BiDi over Firefox's Remote Agent; Firefox's automation indicators stay as Firefox sets them",
    ...(proto?.source ? { sources: [proto.source] } : {}),
  });

  // Display: screen size, scaling factor.
  const d = profile.display;
  if (d?.width !== undefined && d.height !== undefined) {
    fp.command('display.screen', { width: d.width, height: d.height }, 'emulation.setScreenSettingsOverride', {
      screenArea: { width: d.width, height: d.height },
    });
  }
  if (d?.scaleFactor !== undefined) {
    fp.prefEntry('display.scaleFactor', d.scaleFactor, { 'layout.css.devPixelsPerPx': String(d.scaleFactor) });
  }

  // Locale and time zone (TZ for the process plus the BiDi override, plans/04 §6.2).
  if (profile.locale !== undefined) {
    fp.command('locale', profile.locale, 'emulation.setLocaleOverride', { locale: profile.locale });
  }
  if (profile.timezone !== undefined) {
    fp.env.TZ = profile.timezone;
    fp.command(
      'timezone',
      profile.timezone,
      'emulation.setTimezoneOverride',
      { timezone: profile.timezone },
      'launch',
      'TZ is also set for the Firefox process',
    );
  }

  // Colour scheme through the content override pref (the BiDi media-features command is partial in Firefox 162).
  const scheme = profile.theme?.colorScheme;
  const handled = new Set(['locale', 'timezone', 'theme.colorScheme', 'display.screen', 'display.scaleFactor']);
  if (scheme !== undefined) {
    fp.prefEntry('theme.colorScheme', scheme, {
      'layout.css.prefers-color-scheme.content-override': scheme === 'dark' ? 0 : 1,
    });
  }

  for (const { field, value } of requestedFields(profile)) {
    if (handled.has(field)) continue;
    planField(fp, profile, field, value, major);
  }

  // OS: the host's.
  for (const [field, requested, actual] of [
    ['os.name', profile.os.name, host.os],
    ['os.arch', profile.os.arch, host.arch],
  ] as const) {
    if (requested === undefined) continue;
    b.entry({
      field,
      requested,
      mechanism: 'host',
      via: 'host',
      ...(requested === actual
        ? { expected: 'exact' as const }
        : {
            expected: 'unsupported' as const,
            reason: why('host-limited', `Firefox reports the host's ${field.slice(3)} (${actual})`),
          }),
    });
  }

  // GPU: @devicelab/graphics' Firefox identity (webgl.override-unmasked-*).
  const gpu = planGpu(b, profile, host, browser, opts.graphics);
  for (const [k, v] of Object.entries(b.preferences)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') fp.setPref(k, v);
  }
  if (Object.keys(b.preferences).length) {
    // b.preferences is the Chromium Preferences file; for Firefox everything lives in user.js.
    for (const k of Object.keys(b.preferences)) delete b.preferences[k];
  }

  // Prefs the Preferences policy could also lock are left to user.js (D-012: security.* is restricted there).
  for (const k of Object.keys(fp.userJs)) {
    if (k.startsWith('security.') && !geckoPreferencesPolicyAllows(k)) {
      const e = b.entries.find((x) => x.via.includes(k));
      if (e && !e.note) e.note = 'user.js only: the Preferences policy does not accept this security.* pref (D-012)';
    }
  }

  const hasPolicies = Object.keys(fp.policies).length > 0;
  const firefox: FirefoxLaunchConfig = {
    userJs: fp.userJs,
    userJsText: renderUserJs(fp.userJs),
    policiesJson: hasPolicies ? { policies: fp.policies } : undefined,
    policiesPath: hasPolicies ? `${FIREFOX_INSTALL_CLONE_PLACEHOLDER}/distribution/policies.json` : undefined,
    bidi: fp.bidi,
    env: fp.env,
  };

  const summary = emptyStatusCounts();
  for (const e of b.entries) summary[e.expected]++;

  return {
    schemaVersion: '1',
    kind: 'devicelab-launch-plan',
    profileId: profile.id,
    browser,
    host,
    dataRevision: {
      chromium: PINNED.chromiumRevision,
      devtoolsProtocol: PINNED.devtoolsProtocol,
      checked: PINNED.checked,
      gecko: PINNED.firefoxRevision,
    },
    gpu,
    switches: b.switches,
    args: renderFirefoxArgs(b.switches),
    policies: b.policies,
    policyDelivery: hasPolicies
      ? {
          os: profile.os.name,
          location: firefox.policiesPath ?? '',
          sessionScope:
            "policies.json in the distribution/ folder of the session's copy-on-write clone of the cached installation (plans/04 §6.3); the shared installation is never written",
        }
      : undefined,
    preferences: {},
    localState: {},
    cdp: [],
    scriptOverlay: b.scriptOverlay,
    entries: b.entries,
    summary,
    warnings: b.warnings,
    firefox,
  };
}

/** Firefox's command line: `-profile <dir>` style options; `--remote-debugging-port=<n>` for the Remote Agent. */
export function renderFirefoxArgs(switches: SwitchSpec[]): string[] {
  const out: string[] = [];
  for (const s of switches) {
    if (s.name === 'remote-debugging-port') out.push(`--remote-debugging-port=${s.value ?? '0'}`);
    else if (s.value === undefined) out.push(`-${s.name}`);
    else out.push(`-${s.name}`, s.value);
  }
  return out;
}
