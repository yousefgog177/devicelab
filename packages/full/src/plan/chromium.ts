/**
 * Launch configuration for Chromium-family browsers (plans/04 §4): every requested profile field becomes exactly
 * one mechanism (switch, policy, preference, CDP command) or an explicit `unsupported` entry with its reason.
 *
 * Mechanism choices follow research/emulation-support.json (chromium family, pinned 159.0.8154.112). Where that
 * record names the devicelab Chromium build (`devicelab-build`), the stock-browser fallback from plans/04 §4.1/§4.5 is
 * used and the entry says so. Automation-hiding mechanisms from plans/04 (keeping `navigator.webdriver` or the
 * automation infobar from the page, `automation.sessionBehaviour: ordinary`, `Emulation.setAutomationOverride`)
 * are deliberately not implemented; the browser's own automation indicators stay as the browser sets them.
 */

import type { NetworkSection } from '@devicelab/schema';
import { chromiumDeviceMemory } from '@devicelab/surface';
import { BATTERY_SCRIPT_URL, batteryScript, batteryValues } from '../devices/battery.js';
import { GAMEPAD_SCRIPT_URL, gamepadScript, gamepadValues } from '../devices/gamepads.js';
import { chromiumLayoutMap, findKeyboardLayout, LAYOUT_MAP_SOURCES, layoutMapScript } from '../input/keyboard.js';
import type { CdpCommandSpec, FullProfile, HostInfo, PlanEntry, Reason, ReasonCode } from '../types.js';
import { applyBraveModifications, planBraveShields } from './brave.js';
import type { PlanBuilder } from './builder.js';

/** Shared with @devicelab/lite through @devicelab/surface (re-exported for existing importers). */
export { chromiumDeviceMemory, navigatorPlatform } from '@devicelab/surface';

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** Chromium 159 TLS defaults: //net refuses versions below TLS 1.2 and negotiates up to 1.3 (D-007). */
const TLS_DEFAULT = { minVersion: '1.2', maxVersion: '1.3' } as const;

const D007 = 'research/decisions.md#d-007';
const POLICIES_JSON = 'research/emulation/chromium-policies.json';
const SWITCHES_JSON = 'research/emulation/chromium-switches.json';
const NET_KNOBS = 'research/network/net-knobs.json';

const why = (code: ReasonCode, detail?: string): Reason => (detail ? { code, detail } : { code });

function snapZoom(z: number): number {
  return ZOOM_STEPS.reduce((best, s) => (Math.abs(s - z) < Math.abs(best - z) ? s : best), 1);
}

interface Ctx {
  b: PlanBuilder;
  profile: FullProfile;
  host: HostInfo;
  browserName: string;
}

function unsupported(
  ctx: Ctx,
  field: string,
  requested: unknown,
  via: string,
  detail: string,
  sources: string[] = [],
  code: ReasonCode = 'no-mechanism',
) {
  const d = ctx.b.data(field);
  ctx.b.entry({
    field,
    requested,
    mechanism: 'none',
    via,
    expected: 'unsupported',
    reason: why(code, detail),
    dataStatus: d.dataStatus,
    sources: [...d.sources, ...sources],
  });
}

function pref(
  ctx: Ctx,
  field: string,
  key: string,
  requested: unknown,
  value: unknown,
  extra: Partial<PlanEntry> = {},
) {
  const d = ctx.b.data(field);
  ctx.b.setPreference(key, value);
  ctx.b.entry({
    field,
    requested,
    ...(value !== requested ? { applied: value } : {}),
    mechanism: 'preference',
    via: `preference:${key}`,
    expected: 'exact',
    dataStatus: d.dataStatus,
    sources: d.sources,
    ...extra,
  });
}

function policy(
  ctx: Ctx,
  field: string,
  name: string,
  requested: unknown,
  value: unknown,
  extra: Partial<PlanEntry> = {},
) {
  const d = ctx.b.data(field);
  const r = ctx.b.addPolicy(name, value, field);
  if (!r.ok) {
    unsupported(ctx, field, requested, `policy:${name}`, r.reason, [POLICIES_JSON]);
    return;
  }
  ctx.b.entry({
    field,
    requested,
    ...(value !== requested ? { applied: value } : {}),
    mechanism: 'policy',
    via: `policy:${name}`,
    expected: 'exact',
    dataStatus: d.dataStatus,
    sources: [...d.sources, POLICIES_JSON],
    ...extra,
  });
}

function browserDefault(ctx: Ctx, field: string, requested: unknown, note?: string) {
  ctx.b.entry({
    field,
    requested,
    mechanism: 'browser-default',
    via: 'browser-default',
    expected: 'exact',
    ...(note ? { note } : {}),
  });
}

function delegated(
  ctx: Ctx,
  field: string,
  requested: unknown,
  mechanism: 'host' | 'os-user' | 'resource-control' | 'grid',
  delegatedTo: string,
  via: string,
  expected: PlanEntry['expected'] = 'exact',
  detail?: string,
) {
  const d = ctx.b.data(field);
  const caveat =
    expected === 'approximate' || expected === 'unsupported'
      ? { reason: why('mechanism-limited', detail) }
      : detail
        ? { note: detail }
        : {};
  ctx.b.entry({
    field,
    requested,
    mechanism,
    via,
    expected,
    delegatedTo,
    ...caveat,
    dataStatus: d.dataStatus,
    sources: d.sources,
  });
}

// ---------------------------------------------------------------------------------------------------------------

/** `browser.userAgent` is planned by plan/user-agent.ts (called from planLaunch before these fields). */
function planIdentity(ctx: Ctx) {
  const { b, profile } = ctx;
  const hc = profile.cpu?.hardwareConcurrency;
  if (hc !== undefined) {
    b.addCdp({
      method: 'Emulation.setHardwareConcurrencyOverride',
      params: { hardwareConcurrency: hc },
      target: 'page',
      fields: ['cpu.hardwareConcurrency'],
      phase: 'launch',
    });
    const d = b.data('cpu.hardwareConcurrency');
    b.entry({
      field: 'cpu.hardwareConcurrency',
      requested: hc,
      mechanism: 'cdp',
      via: 'cdp:Emulation.setHardwareConcurrencyOverride',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
      note: 'research names the devicelab Chromium build; stock browsers use the experimental CDP override per target (workers need-probe)',
    });
  }

  const dm = profile.memory?.deviceMemoryGB;
  if (dm !== undefined) {
    const applied = chromiumDeviceMemory(dm, profile.os.name);
    b.scriptOverlay.push({ field: 'memory.deviceMemoryGB', value: applied });
    const d = b.data('memory.deviceMemoryGB');
    b.entry({
      field: 'memory.deviceMemoryGB',
      requested: dm,
      ...(applied !== dm ? { applied } : {}),
      mechanism: 'script-override',
      via: 'script-override:navigator.deviceMemory',
      expected: applied === dm ? 'reported' : 'approximate',
      delegatedTo: '@devicelab/instrumentation',
      ...(applied === dm
        ? {
            note: 'no stock mechanism; navigator.deviceMemory is set in every realm by the instrumentation layer (plans/04 §4.5)',
          }
        : {
            reason: why(
              'mechanism-limited',
              `Chromium 159 rounds and clamps navigator.deviceMemory to ${applied} (D-009)`,
            ),
          }),
      dataStatus: d.dataStatus,
      sources: [...d.sources, 'research/decisions.md#d-009'],
    });
  }
}

function planDisplay(ctx: Ctx) {
  const { b, profile } = ctx;
  const disp = profile.display;
  if (!disp) return;
  const hasScreen = disp.width !== undefined && disp.height !== undefined;
  const metricsFields: string[] = [];
  const params: Record<string, unknown> = {
    width: disp.viewport?.width ?? 0,
    height: disp.viewport?.height ?? 0,
    deviceScaleFactor: disp.scaleFactor ?? 0,
    mobile: disp.mobile ?? false,
  };
  const via = 'cdp:Emulation.setDeviceMetricsOverride';
  const add = (field: string, requested: unknown) => {
    metricsFields.push(field);
    const d = b.data(field);
    b.entry({
      field,
      requested,
      mechanism: 'cdp',
      via,
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  };
  if (disp.viewport) add('display.viewport', disp.viewport);
  if (hasScreen) {
    params.screenWidth = disp.width;
    params.screenHeight = disp.height;
    add('display.screen', { width: disp.width, height: disp.height });
  }
  if (disp.scaleFactor !== undefined) add('display.scaleFactor', disp.scaleFactor);
  if (disp.orientation) {
    const angle = {
      'portrait-primary': 0,
      'landscape-primary': 90,
      'portrait-secondary': 180,
      'landscape-secondary': 270,
    }[disp.orientation];
    params.screenOrientation = { type: cdpOrientation(disp.orientation), angle };
    add('display.orientation', disp.orientation);
  }
  if (metricsFields.length > 0) {
    b.addCdp({
      method: 'Emulation.setDeviceMetricsOverride',
      params,
      target: 'page',
      fields: metricsFields,
      phase: 'launch',
    });
  }

  const avail = {
    availWidth: disp.availWidth,
    availHeight: disp.availHeight,
    availLeft: disp.availLeft,
    availTop: disp.availTop,
  };
  if (Object.values(avail).some((v) => v !== undefined)) {
    b.scriptOverlay.push({ field: 'display.availableArea', value: avail });
    b.entry({
      field: 'display.availableArea',
      requested: avail,
      mechanism: 'script-override',
      via: 'script-override:screen.avail*',
      expected: 'reported',
      delegatedTo: '@devicelab/instrumentation',
      note: 'no stock mechanism sets the available screen area; set in every realm (plans/04 §4.5)',
    });
  }
  if (disp.colorDepth !== undefined) {
    unsupported(
      ctx,
      'display.colorDepth',
      disp.colorDepth,
      'none',
      'no switch, policy or CDP command sets screen.colorDepth on a stock browser; the devicelab Chromium build display hook does (plans/04 §5.2)',
    );
  }
  const gamut = disp.colorProfile ?? disp.gamut;
  if (gamut !== undefined) {
    const map: Record<string, [string, boolean, string?]> = {
      srgb: ['srgb', true],
      p3: ['display-p3-d65', true],
      rec2020: [
        'hdr10',
        false,
        'hdr10 has Rec. 2020 primaries with a PQ transfer: colour gamut matches, dynamic range differs',
      ],
    };
    const [value, exact, reason] = map[gamut] ?? [gamut, true];
    b.addSwitch({ name: 'force-color-profile', value, fields: ['display.gamut'] });
    b.entry({
      field: 'display.gamut',
      requested: gamut,
      applied: value,
      mechanism: 'switch',
      via: 'switch:--force-color-profile',
      expected: exact ? 'exact' : 'approximate',
      ...(exact ? {} : { reason: why('mechanism-limited', reason) }),
      dataStatus: 'documented',
      sources: ['research/emulation/chromium-switches.json#force-color-profile'],
    });
  }
  if (disp.screens !== undefined && disp.screens > 1) {
    const w = disp.width ?? 1920;
    const h = disp.height ?? 1080;
    for (let i = 1; i < disp.screens; i++) {
      b.addCdp({
        method: 'Emulation.addScreen',
        params: { left: w * i, top: 0, width: w, height: h, devicePixelRatio: disp.scaleFactor ?? 1 },
        target: 'browser',
        fields: ['display.screens'],
        phase: 'launch',
      });
    }
    const d = b.data('display.screens');
    b.entry({
      field: 'display.screens',
      requested: disp.screens,
      mechanism: 'cdp',
      via: 'cdp:Emulation.addScreen',
      expected: 'approximate',
      reason: why(
        'mechanism-limited',
        'additional screens copy the primary size, placed side by side; Emulation.addScreen is experimental (needs-probe)',
      ),
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }
}

function cdpOrientation(o: string): string {
  return (
    {
      'portrait-primary': 'portraitPrimary',
      'portrait-secondary': 'portraitSecondary',
      'landscape-primary': 'landscapePrimary',
      'landscape-secondary': 'landscapeSecondary',
    }[o] ?? o
  );
}

function planLocale(ctx: Ctx) {
  const { b, profile } = ctx;
  if (profile.locale !== undefined) {
    b.addCdp({
      method: 'Emulation.setLocaleOverride',
      params: { locale: profile.locale },
      target: 'page',
      fields: ['locale'],
      phase: 'launch',
    });
    b.addSwitch({ name: 'lang', value: profile.locale, fields: ['locale'] });
    const d = b.data('locale');
    b.entry({
      field: 'locale',
      requested: profile.locale,
      mechanism: 'cdp',
      via: 'cdp:Emulation.setLocaleOverride',
      expected: 'exact',
      note: '--lang sets the browser UI language to the same locale',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }
  if (profile.timezone !== undefined) {
    b.addCdp({
      method: 'Emulation.setTimezoneOverride',
      params: { timezoneId: profile.timezone },
      target: 'page',
      fields: ['timezone'],
      phase: 'launch',
    });
    const d = b.data('timezone');
    b.entry({
      field: 'timezone',
      requested: profile.timezone,
      mechanism: 'cdp',
      via: 'cdp:Emulation.setTimezoneOverride',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }
  if (profile.regional !== undefined) {
    delegated(ctx, 'regional', profile.regional, 'os-user', 'os-user provisioning', 'os-user:regional-settings');
  }
}

function planMedia(ctx: Ctx) {
  const { b, profile } = ctx;
  const features: { name: string; value: string }[] = [];
  const fields: string[] = [];
  const media = (field: string, requested: unknown, name: string, value: string) => {
    features.push({ name, value });
    fields.push(field);
    const d = b.data(field);
    b.entry({
      field,
      requested,
      ...(value !== requested ? { applied: `${name}: ${value}` } : {}),
      mechanism: 'cdp',
      via: 'cdp:Emulation.setEmulatedMedia',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  };
  const t = profile.theme;
  if (t?.colorScheme) media('theme.colorScheme', t.colorScheme, 'prefers-color-scheme', t.colorScheme);
  if (t?.contrast) media('theme.contrast', t.contrast, 'prefers-contrast', t.contrast);
  if (t?.reducedMotion !== undefined) {
    media(
      'theme.reducedMotion',
      t.reducedMotion,
      'prefers-reduced-motion',
      t.reducedMotion ? 'reduce' : 'no-preference',
    );
  }
  if (t?.reducedTransparency !== undefined) {
    media(
      'theme.reducedTransparency',
      t.reducedTransparency,
      'prefers-reduced-transparency',
      t.reducedTransparency ? 'reduce' : 'no-preference',
    );
  }
  const i = profile.input;
  if (i?.pointer) {
    media('input.pointer', i.pointer, 'pointer', i.pointer);
    features.push({ name: 'any-pointer', value: i.pointer });
  }
  if (i?.hover !== undefined) {
    media('input.hover', i.hover, 'hover', i.hover ? 'hover' : 'none');
    features.push({ name: 'any-hover', value: i.hover ? 'hover' : 'none' });
  }
  if (features.length > 0) {
    b.addCdp({ method: 'Emulation.setEmulatedMedia', params: { features }, target: 'page', fields, phase: 'launch' });
  }

  if (t?.forcedColors !== undefined) {
    if (t.forcedColors === 'none') browserDefault(ctx, 'theme.forcedColors', 'none');
    else {
      delegated(
        ctx,
        'theme.forcedColors',
        t.forcedColors,
        'os-user',
        'os-user provisioning',
        'os-user:contrast-theme',
        'exact',
        "forced colours come from the session OS user's contrast theme, so system colours match too",
      );
    }
  }
  if (t?.contrastTheme !== undefined) {
    delegated(ctx, 'theme.contrastTheme', t.contrastTheme, 'os-user', 'os-user provisioning', 'os-user:contrast-theme');
  }
  if (t?.accentColor !== undefined) {
    delegated(ctx, 'theme.accentColor', t.accentColor, 'os-user', 'os-user provisioning', 'os-user:accent-color');
  }
  if (t?.ref !== undefined) delegated(ctx, 'theme.ref', t.ref, 'host', '@devicelab/grid', 'host:native-theme');
  if (t?.invertedColors !== undefined) {
    if (!t.invertedColors) browserDefault(ctx, 'theme.invertedColors', false);
    else {
      unsupported(
        ctx,
        'theme.invertedColors',
        true,
        'none',
        'Chromium 159 does not expose the inverted-colors media feature',
      );
    }
  }
}

function planInput(ctx: Ctx) {
  const { b, profile } = ctx;
  const i = profile.input;
  if (!i) return;
  if (i.touch !== undefined) {
    const points = i.touch === false ? 0 : i.touch;
    b.addCdp({
      method: 'Emulation.setTouchEmulationEnabled',
      params: points > 0 ? { enabled: true, maxTouchPoints: points } : { enabled: false },
      target: 'page',
      fields: ['input.touch'],
      phase: 'launch',
    });
    const d = b.data('input.touch');
    b.entry({
      field: 'input.touch',
      requested: i.touch,
      ...(typeof i.touch === 'boolean' ? { applied: points } : {}),
      mechanism: 'cdp',
      via: 'cdp:Emulation.setTouchEmulationEnabled',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
      ...(points === 0
        ? { note: 'touch emulation off: maxTouchPoints is the host value (0 on desktop hosts without touch)' }
        : {}),
    });
  }
  if (i.pen) {
    b.addCdp({
      method: 'Input.dispatchMouseEvent',
      params: { pointerType: 'pen' },
      target: 'page',
      fields: ['input.pen'],
      phase: 'runtime',
    });
    const d = b.data('input.pen');
    b.entry({
      field: 'input.pen',
      requested: true,
      mechanism: 'cdp',
      via: 'cdp:Input.dispatchMouseEvent(pointerType: pen)',
      expected: 'exact',
      note: 'applied when the test dispatches pointer input',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }
  if (i.keyboardLayout !== undefined) planKeyboardLayout(ctx, i.keyboardLayout);
}

const KEYBOARD_DATA = 'research/os/keyboard-layouts.json';

/**
 * `input.keyboardLayout` (plans/12 §5). With the layout's tables in the research data: `getLayoutMap()` answers from
 * them through a page script in every page and iframe (`reported`, read back by the session), and the session
 * keyboard (`FullSession.keyboard`) dispatches key events with the layout's `key`, `code` and `keyCode`. OS-level
 * input keeps the session OS user's layout: that is os-user provisioning, which this session does not do. Without
 * tables, the field stays delegated to os-user provisioning.
 */
function planKeyboardLayout(ctx: Ctx, requested: string) {
  const { b, profile } = ctx;
  const field = 'input.keyboardLayout';
  const layout = findKeyboardLayout(requested);
  if (!layout) {
    delegated(
      ctx,
      field,
      requested,
      'os-user',
      'os-user provisioning',
      'os-user:keyboard-layout',
      'exact',
      `no tables for ${requested} in ${KEYBOARD_DATA}; only the session OS user's layout can apply it`,
    );
    return;
  }
  const map = chromiumLayoutMap(layout);
  const source = layoutMapScript(map.entries);
  const fields = [field];
  b.addCdp({ method: 'Page.enable', params: {}, target: 'page', fields, phase: 'launch', realms: ['page', 'iframe'] });
  b.addCdp({
    method: 'Page.addScriptToEvaluateOnNewDocument',
    params: { source, runImmediately: true },
    target: 'page',
    fields,
    phase: 'launch',
    realms: ['page', 'iframe'],
  });
  b.addCdp({ method: 'Input.dispatchKeyEvent', params: {}, target: 'page', fields, phase: 'runtime' });
  b.keyboard = {
    layout: layout.id,
    dataOs: layout.os,
    layoutMapFrom: map.layout,
    layoutMap: Object.fromEntries(map.entries),
  };
  const os = profile.os.name;
  const sameOs = layout.os === os;
  const d = b.data(field);
  const note = [
    `navigator.keyboard.getLayoutMap() answers with the ${map.layout} map from ${layout.os === 'linux' ? 'the XKB tables' : `the ${layout.os} tables`} (${layout.xkb ?? layout.id}) through a page script in every page and iframe, installed through the session init path`,
    map.substitute,
    'key events the test dispatches through the session keyboard (Input.dispatchKeyEvent) carry the key, code and keyCode this layout produces, with dead-key sequences for composed characters; characters it cannot type are inserted as text',
    "OS-level keyboard input keeps the session OS user's layout (os-user provisioning, not part of this session)",
  ]
    .filter((x) => x !== undefined)
    .join('; ');
  b.entry({
    field,
    requested,
    ...(layout.id !== requested ? { applied: layout.id } : {}),
    mechanism: 'script-override',
    via: 'script-override:navigator.keyboard.getLayoutMap',
    expected: sameOs ? 'reported' : 'approximate',
    ...(sameOs
      ? {}
      : {
          reason: why(
            'mechanism-limited',
            `the ${os} tables of ${layout.id} are needs-probe in ${KEYBOARD_DATA}; the map and key events come from the ${layout.os} tables of the same layout, so dead-key characters, AltGr levels and keyCode values can differ from ${os}`,
          ),
        }),
    note,
    dataStatus: d.dataStatus,
    sources: [...d.sources, `${KEYBOARD_DATA}#${layout.id}/${layout.os}`, ...LAYOUT_MAP_SOURCES],
  });
}

function planSettings(ctx: Ctx) {
  const { b, profile, browserName } = ctx;
  const s = profile.browser.settings;
  if (!s) return;
  if (s.languages) pref(ctx, 'browser.settings.languages', 'intl.accept_languages', s.languages, s.languages.join(','));
  if (s.spellcheckLanguages) {
    pref(
      ctx,
      'browser.settings.spellcheckLanguages',
      'spellcheck.dictionaries',
      s.spellcheckLanguages,
      s.spellcheckLanguages,
    );
  }
  if (s.defaultFontSize !== undefined) {
    pref(
      ctx,
      'browser.settings.defaultFontSize',
      'webkit.webprefs.default_font_size',
      s.defaultFontSize,
      s.defaultFontSize,
    );
  }
  if (s.minimumFontSize !== undefined) {
    pref(
      ctx,
      'browser.settings.minimumFontSize',
      'webkit.webprefs.minimum_font_size',
      s.minimumFontSize,
      s.minimumFontSize,
    );
  }
  if (s.defaultEncoding !== undefined) {
    pref(ctx, 'browser.settings.defaultEncoding', 'intl.charset_default', s.defaultEncoding, s.defaultEncoding);
  }
  if (s.doNotTrack !== undefined)
    pref(ctx, 'browser.settings.doNotTrack', 'enable_do_not_track', s.doNotTrack, s.doNotTrack);
  if (s.zoom !== undefined) {
    const snapped = snapZoom(s.zoom);
    const level = Math.log(snapped) / Math.log(1.2);
    pref(
      ctx,
      'browser.settings.zoom',
      'partition.default_zoom_level',
      s.zoom,
      { x: level },
      {
        ...(snapped !== s.zoom
          ? {
              expected: 'approximate' as const,
              reason: why('mechanism-limited', `snapped to the zoom step ${snapped}`),
            }
          : {}),
        note: 'stored as log base 1.2 of the factor under the default partition key "x" (key needs-probe)',
      },
    );
  }
  const saver = (field: string, key: string, v: 'off' | 'on' | 'on-battery' | undefined) => {
    if (v === undefined) return;
    const value = { off: 0, 'on-battery': 1, on: 2 }[v];
    pref(ctx, field, key, v, value, { note: `value encoding of ${key} is not in the research data (needs-probe)` });
  };
  saver('browser.settings.energySaver', 'performance_tuning.battery_saver_mode.state', s.energySaver);
  saver('browser.settings.memorySaver', 'performance_tuning.high_efficiency_mode.state', s.memorySaver);

  if (s.popups) policy(ctx, 'browser.settings.popups', 'DefaultPopupsSetting', s.popups, s.popups === 'allow' ? 1 : 2);
  if (s.thirdPartyCookies) {
    const v = s.thirdPartyCookies;
    if (v === 'block' || v === 'allow')
      policy(ctx, 'browser.settings.thirdPartyCookies', 'BlockThirdPartyCookies', v, v === 'block');
    else if (v === 'default') browserDefault(ctx, 'browser.settings.thirdPartyCookies', v);
    else {
      b.entry({
        field: 'browser.settings.thirdPartyCookies',
        requested: v,
        mechanism: 'browser-default',
        via: 'browser-default',
        expected: 'approximate',
        reason: why(
          'no-mechanism',
          'no BlockThirdPartyCookies value selects incognito-only blocking; the browser default applies',
        ),
      });
    }
  }
  if (s.trackingPrevention) {
    const levels: Record<string, number> = { off: 0, basic: 1, balanced: 2, strict: 3 };
    const level = levels[s.trackingPrevention];
    if (browserName !== 'edge') {
      unsupported(
        ctx,
        'browser.settings.trackingPrevention',
        s.trackingPrevention,
        'policy:TrackingPrevention',
        `TrackingPrevention is an Edge-only policy; ${browserName} has no tracking-prevention setting`,
        ['research/browsers/edge-policies.json'],
      );
    } else if (level === undefined) {
      unsupported(
        ctx,
        'browser.settings.trackingPrevention',
        s.trackingPrevention,
        'policy:TrackingPrevention',
        `Edge has no "${s.trackingPrevention}" level (off, basic, balanced, strict)`,
      );
    } else {
      policy(ctx, 'browser.settings.trackingPrevention', 'TrackingPrevention', s.trackingPrevention, level, {
        sources: [
          'research/emulation-support.json#chromium/browser.settings.trackingPrevention',
          'research/browsers/edge-policies.json',
        ],
      });
    }
  }
  if (s.shields !== undefined) planBraveShields(b, browserName, s.shields);
  if (s.autoplay) {
    const map: Record<string, [string | undefined, PlanEntry['expected'], string?]> = {
      default: [undefined, 'exact'],
      allow: ['no-user-gesture-required', 'exact'],
      'block-audible': ['document-user-activation-required', 'exact'],
      'block-all': [
        'user-gesture-required',
        'approximate',
        'Chromium always allows muted autoplay; audible autoplay needs a gesture',
      ],
    };
    const [value, status, reason] = map[s.autoplay] ?? [undefined, 'exact'];
    if (value === undefined) browserDefault(ctx, 'browser.settings.autoplay', s.autoplay);
    else {
      b.addSwitch({ name: 'autoplay-policy', value, fields: ['browser.settings.autoplay'] });
      const d = b.data('browser.settings.autoplay');
      b.entry({
        field: 'browser.settings.autoplay',
        requested: s.autoplay,
        applied: value,
        mechanism: 'switch',
        via: 'switch:--autoplay-policy',
        expected: status,
        ...(status === 'approximate' ? { reason: why('mechanism-limited', reason) } : {}),
        dataStatus: d.dataStatus,
        sources: d.sources,
      });
    }
  }
  if (s.globalPrivacyControl !== undefined) {
    b.addCdp({
      method: 'Browser.setGlobalPrivacyControl',
      params: { gpc: s.globalPrivacyControl },
      target: 'browser',
      fields: ['browser.settings.globalPrivacyControl'],
      phase: 'launch',
    });
    const d = b.data('browser.settings.globalPrivacyControl');
    b.entry({
      field: 'browser.settings.globalPrivacyControl',
      requested: s.globalPrivacyControl,
      mechanism: 'cdp',
      via: 'cdp:Browser.setGlobalPrivacyControl',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: [...d.sources, 'research/emulation/cdp-protocol.json#Browser.setGlobalPrivacyControl'],
      note: 'emulation-support.json records no mechanism (unverified), but devtools-protocol 0.0.1778351 has Browser.setGlobalPrivacyControl (experimental; needs-probe)',
    });
  }
}

function planNetwork(ctx: Ctx) {
  const { b, profile } = ctx;
  const n = profile.network;
  if (!n) return;
  const p = n.protocols;
  if (p?.http2 !== undefined) {
    if (p.http2) browserDefault(ctx, 'network.protocols.http2', true);
    else {
      b.addSwitch({ name: 'disable-http2', fields: ['network.protocols.http2'] });
      const d = b.data('network.protocols.http2');
      b.entry({
        field: 'network.protocols.http2',
        requested: false,
        mechanism: 'switch',
        via: 'switch:--disable-http2',
        expected: 'exact',
        dataStatus: d.dataStatus,
        sources: d.sources,
      });
    }
  }
  if (p?.http3 !== undefined) {
    if (p.http3 === 'auto') browserDefault(ctx, 'network.protocols.http3', 'auto');
    else if (p.http3 === 'off') {
      // `--disable-quic` lives on the session's command line; the QuicAllowed policy would need the session user's
      // policy store (the registry on Windows).
      b.addSwitch({ name: 'disable-quic', fields: ['network.protocols.http3'] });
      const d = b.data('network.protocols.http3');
      b.entry({
        field: 'network.protocols.http3',
        requested: 'off',
        mechanism: 'switch',
        via: 'switch:--disable-quic',
        expected: 'exact',
        dataStatus: d.dataStatus,
        sources: [...d.sources, SWITCHES_JSON],
        note: 'session-scoped switch in place of the QuicAllowed policy that research records',
      });
    } else {
      b.addSwitch({ name: 'enable-quic', fields: ['network.protocols.http3'] });
      const hosts = p.forceQuicOn ?? [];
      b.entry({
        field: 'network.protocols.http3',
        requested: 'force',
        mechanism: 'switch',
        via: 'switch:--enable-quic',
        expected: hosts.length > 0 ? 'exact' : 'approximate',
        ...(hosts.length > 0
          ? {}
          : {
              reason: why(
                'mechanism-limited',
                'QUIC is enabled but only origins in network.protocols.forceQuicOn skip Alt-Svc discovery',
              ),
            }),
      });
    }
  }
  if (p?.forceQuicOn?.length) {
    b.addSwitch({
      name: 'origin-to-force-quic-on',
      value: p.forceQuicOn.join(','),
      fields: ['network.protocols.forceQuicOn'],
    });
    const d = b.data('network.protocols.forceQuicOn');
    b.entry({
      field: 'network.protocols.forceQuicOn',
      requested: p.forceQuicOn,
      mechanism: 'switch',
      via: 'switch:--origin-to-force-quic-on',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }

  const tls = n.tls;
  const tlsVersion = (field: 'minVersion' | 'maxVersion', policyName: string, switchName: string) => {
    const v = tls?.[field];
    if (v === undefined) return;
    const path = `network.tls.${field}`;
    const bound = field === 'minVersion' ? 'minimum' : 'maximum';
    if (v === TLS_DEFAULT[field]) {
      b.entry({
        field: path,
        requested: v,
        mechanism: 'browser-default',
        via: 'browser-default',
        expected: 'exact',
        note: `TLS ${v} is already Chromium's ${bound}`,
        sources: [D007],
      });
      return;
    }
    if (v === '1.2' || v === '1.3') {
      // chrome_switches.h at 159: `--ssl-version-min` / `--ssl-version-max` take "tls1.2" or "tls1.3", per launch.
      const value = `tls${v}`;
      b.addSwitch({ name: switchName, value, fields: [path] });
      const d = b.data(path);
      b.entry({
        field: path,
        requested: v,
        applied: value,
        mechanism: 'switch',
        via: `switch:--${switchName}`,
        expected: 'exact',
        dataStatus: d.dataStatus,
        sources: [...d.sources, `${NET_KNOBS}#chromium.switch.${switchName}`, SWITCHES_JSON],
      });
      return;
    }
    // TLS 1.0 and 1.1: only the old policies reach them; //net refuses both at current versions.
    const a = b.addPolicy(policyName, `tls${v === '1.0' ? '1' : v}`, path);
    if (a.ok) {
      b.entry({ field: path, requested: v, mechanism: 'policy', via: `policy:${policyName}`, expected: 'exact' });
      return;
    }
    unsupported(
      ctx,
      path,
      v,
      `policy:${policyName}`,
      `${a.reason}; Chromium ${ctx.b.ctx.major} refuses TLS versions below 1.2 and --${switchName} accepts only tls1.2 or tls1.3 (D-007)`,
      [D007, POLICIES_JSON],
    );
  };
  tlsVersion('minVersion', 'SSLVersionMin', 'ssl-version-min');
  tlsVersion('maxVersion', 'SSLVersionMax', 'ssl-version-max');
  const pq = tls?.postQuantumKeyAgreement;
  if (pq !== undefined) {
    const a =
      pq === 'default'
        ? ({ ok: true } as const)
        : b.addPolicy('PostQuantumKeyAgreementEnabled', pq === 'on', 'network.tls.postQuantumKeyAgreement');
    if (pq === 'default') browserDefault(ctx, 'network.tls.postQuantumKeyAgreement', pq);
    else if (a.ok) {
      b.entry({
        field: 'network.tls.postQuantumKeyAgreement',
        requested: pq,
        mechanism: 'policy',
        via: 'policy:PostQuantumKeyAgreementEnabled',
        expected: 'exact',
      });
    } else if (pq === 'on') {
      browserDefault(
        ctx,
        'network.tls.postQuantumKeyAgreement',
        pq,
        `no policy at this version (${a.reason}); post-quantum key agreement is on by default in current Chromium (needs-probe)`,
      );
    } else {
      unsupported(
        ctx,
        'network.tls.postQuantumKeyAgreement',
        pq,
        'policy:PostQuantumKeyAgreementEnabled',
        `${a.reason} (D-007)`,
        [D007, POLICIES_JSON],
      );
    }
  }
  const ech = tls?.encryptedClientHello;
  if (ech !== undefined) {
    if (ech === 'default') browserDefault(ctx, 'network.tls.encryptedClientHello', ech);
    else policy(ctx, 'network.tls.encryptedClientHello', 'EncryptedClientHelloEnabled', ech, ech === 'on');
  }
  if (tls?.cipherSuites?.disable?.length) {
    unsupported(
      ctx,
      'network.tls.cipherSuites',
      tls.cipherSuites,
      'none',
      'Chromium has no user or policy control over individual cipher suites at this version',
    );
  }

  const dns = n.dns;
  if (dns?.map && Object.keys(dns.map).length > 0) {
    const rules = Object.entries(dns.map)
      .map(([host, ip]) => `MAP ${host} ${ip}`)
      .join(',');
    b.addSwitch({ name: 'host-resolver-rules', value: rules, fields: ['network.dns.map'] });
    const d = b.data('network.dns.map');
    b.entry({
      field: 'network.dns.map',
      requested: dns.map,
      applied: rules,
      mechanism: 'switch',
      via: 'switch:--host-resolver-rules',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }
  if (dns?.dnsOverHttps !== undefined) {
    const v = dns.dnsOverHttps;
    if (typeof v === 'string') policy(ctx, 'network.dns.dnsOverHttps', 'DnsOverHttpsMode', v, v);
    else {
      policy(ctx, 'network.dns.dnsOverHttps', 'DnsOverHttpsMode', v, 'secure');
      b.addPolicy('DnsOverHttpsTemplates', v.template, 'network.dns.dnsOverHttps');
    }
  }
  if (dns?.httpsRecords !== undefined) {
    delegated(ctx, 'network.dns.httpsRecords', dns.httpsRecords, 'host', '@devicelab/netlab', 'netlab:resolver');
  }

  const proxy = n.proxy;
  if (proxy) {
    const parts: string[] = [];
    if (proxy.server) {
      b.addSwitch({ name: 'proxy-server', value: proxy.server, fields: ['network.proxy'] });
      parts.push('--proxy-server');
    }
    if (proxy.bypass) {
      const v = Array.isArray(proxy.bypass) ? proxy.bypass.join(';') : proxy.bypass;
      b.addSwitch({ name: 'proxy-bypass-list', value: v, fields: ['network.proxy'] });
      parts.push('--proxy-bypass-list');
    }
    if (proxy.pac) {
      b.addSwitch({ name: 'proxy-pac-url', value: proxy.pac, fields: ['network.proxy'] });
      parts.push('--proxy-pac-url');
    }
    const d = b.data('network.proxy');
    b.entry({
      field: 'network.proxy',
      requested: proxy,
      mechanism: 'switch',
      via: `switch:${parts.join(' ')}`,
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }

  const trust = n.trust;
  if (trust?.treatAsSecure?.length) {
    b.addSwitch({
      name: 'unsafely-treat-insecure-origin-as-secure',
      value: trust.treatAsSecure.join(','),
      fields: ['network.trust.treatAsSecure'],
    });
    const d = b.data('network.trust.treatAsSecure');
    b.entry({
      field: 'network.trust.treatAsSecure',
      requested: trust.treatAsSecure,
      mechanism: 'switch',
      via: 'switch:--unsafely-treat-insecure-origin-as-secure',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
    });
  }
  if (trust?.extraRoots?.length) {
    delegated(
      ctx,
      'network.trust.extraRoots',
      trust.extraRoots,
      'os-user',
      '@devicelab/netlab',
      'os-user:certificate-store',
    );
  }
  if (trust?.clientCertificates?.length) {
    const patterns = trust.clientCertificates.map((c) => JSON.stringify({ pattern: c.origin, filter: {} }));
    policy(
      ctx,
      'network.trust.clientCertificates',
      'AutoSelectCertificateForUrls',
      trust.clientCertificates,
      patterns,
      {
        delegatedTo: '@devicelab/netlab',
        note: "the certificates themselves are imported into the session OS user's store by the network lab",
      },
    );
  }
  if (n.shaping !== undefined) planShaping(ctx, n.shaping);
}

type Shaping = NonNullable<NetworkSection['shaping']>;
type ShapingPreset = NonNullable<Shaping['preset']>;
type ShapingCustom = NonNullable<Shaping['custom']>;

/**
 * plans/11 Part 12 preset table (down and up in kbit/s, round-trip time in ms, loss as a rate, jitter in ms). The
 * schema's `satellite` is the table's geostationary row.
 */
const SHAPING_PRESETS: Record<
  Exclude<ShapingPreset, 'offline' | 'custom'>,
  { downKbps: number; upKbps: number; rttMs: number; loss?: number; jitterMs?: number }
> = {
  fiber: { downKbps: 500_000, upKbps: 250_000, rttMs: 5 },
  cable: { downKbps: 50_000, upKbps: 10_000, rttMs: 20 },
  dsl: { downKbps: 12_000, upKbps: 1_000, rttMs: 40 },
  '4g': { downKbps: 12_000, upKbps: 6_000, rttMs: 70, loss: 0.001, jitterMs: 10 },
  '3g': { downKbps: 1_600, upKbps: 750, rttMs: 300, loss: 0.01, jitterMs: 30 },
  'slow-3g': { downKbps: 400, upKbps: 400, rttMs: 400, loss: 0.01 },
  satellite: { downKbps: 25_000, upKbps: 3_000, rttMs: 600, loss: 0.005 },
};

/** The link a `network.shaping` value describes: a preset, with `custom` values over it (or on their own). */
export function shapingLink(
  shaping: Pick<NonNullable<NetworkSection['shaping']>, 'preset' | 'custom'>,
): ({ offline: true } | ({ offline: false } & ShapingCustom)) | undefined {
  if (shaping.preset === 'offline') return { offline: true };
  const base = shaping.preset && shaping.preset !== 'custom' ? SHAPING_PRESETS[shaping.preset] : undefined;
  if (!base && !shaping.custom) return undefined;
  return { offline: false, ...base, ...shaping.custom };
}

/** CDP `Network.emulateNetworkConditions` parameters for a link: rates in bytes/s, -1 for no limit. */
export function emulateNetworkConditionsParams(link: NonNullable<ReturnType<typeof shapingLink>>) {
  if (link.offline) return { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
  const rate = (kbps: number | undefined) => (kbps === undefined || kbps <= 0 ? -1 : (kbps * 1000) / 8);
  return {
    offline: false,
    latency: link.rttMs ?? 0,
    downloadThroughput: rate(link.downKbps),
    uploadThroughput: rate(link.upKbps),
  };
}

function planShaping(ctx: Ctx, shaping: NonNullable<NetworkSection['shaping']>) {
  const { b } = ctx;
  const field = 'network.shaping';
  const d = b.data('network.shaping.preset');
  const sources = [
    ...d.sources,
    'research/emulation-support.json#chromium/network.shaping.preset (alternatives: Network.emulateNetworkConditions)',
    'plans/11-networking-tls-and-security.md#part-12-shaping',
  ];
  const link = shapingLink(shaping);
  if (!link) {
    unsupported(ctx, field, shaping, 'none', 'network.shaping has neither a preset nor custom values to apply');
  } else {
    const params = emulateNetworkConditionsParams(link);
    // Every page, iframe and worker target gets the conditions before it runs (the session's init path). The
    // conditions reach the target's requests only with the Network domain enabled on its session: without it
    // `navigator.onLine` follows `offline` but requests still go out (observed on Edge 159 by the runtime-update
    // end-to-end test).
    b.addCdp({ method: 'Network.enable', params: {}, target: 'page', fields: [field], phase: 'launch' });
    b.addCdp({ method: 'Network.emulateNetworkConditions', params, target: 'page', fields: [field], phase: 'launch' });
    const lost = link.offline
      ? []
      : (['jitterMs', 'jitterDistribution', 'loss', 'reorder', 'duplicate', 'queue'] as const).filter(
          (k) => link[k] !== undefined && link[k] !== 0,
        );
    b.entry({
      field,
      requested: shaping,
      applied: params,
      mechanism: 'cdp',
      via: 'cdp:Network.emulateNetworkConditions',
      expected: link.offline ? 'exact' : 'approximate',
      ...(link.offline
        ? { note: 'offline emulation: navigator.onLine is false and requests fail with ERR_INTERNET_DISCONNECTED' }
        : {
            reason: why(
              'mechanism-limited',
              `request-level emulation in the browser's network service, not the packet-level shaper of plans/11 Part 12 (that needs a host driver such as WinDivert or a network namespace): latency is added once per request before the response head, not per round trip, and TCP, TLS and QUIC handshakes are not delayed${lost.length ? `; ${lost.join(', ')} have no CDP equivalent for HTTP (packetLoss, packetQueueLength and packetReordering apply to WebRTC only)` : ''}`,
            ),
          }),
      dataStatus: d.dataStatus,
      sources,
    });
  }
  if (shaping.schedule?.length) {
    unsupported(
      ctx,
      'network.shaping.schedule',
      shaping.schedule,
      'cdp:Network.emulateNetworkConditions',
      'a time-varying link needs the conditions re-sent at run time; the session has no scheduler for runtime CDP commands yet',
      sources,
      'not-applied',
    );
  }
}

function planPermissions(ctx: Ctx) {
  const { b, profile } = ctx;
  const perms = profile.permissions;
  if (!perms) return;
  for (const [name, setting] of Object.entries(perms)) {
    if (name === 'prompts') {
      if (setting === 'manual') browserDefault(ctx, 'permissions.prompts', setting);
      else {
        delegated(
          ctx,
          'permissions.prompts',
          setting,
          'host',
          '@devicelab/instrumentation',
          'instrumentation:prompt-handler',
          'exact',
          'prompts are answered as they open (needs-probe)',
        );
      }
      continue;
    }
    const field = `permissions.${name}`;
    if (setting !== 'granted' && setting !== 'denied' && setting !== 'prompt') {
      unsupported(ctx, field, setting, 'cdp:Browser.setPermission', `"${setting}" is not a permission state`);
      continue;
    }
    b.addCdp({
      method: 'Browser.setPermission',
      params: { permission: { name }, setting },
      target: 'browser',
      fields: [field],
      phase: 'launch',
    });
    const d = b.data('permissions.<name>');
    b.entry({
      field,
      requested: setting,
      mechanism: 'cdp',
      via: 'cdp:Browser.setPermission',
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
      note: "set for every origin (the profile names no origin); read back with navigator.permissions.query on devicelab's probe origin",
    });
  }
}

/** CDP `Emulation.SensorType` values; the schema's `uncalibrated-magnetometer` has no override type. */
const CDP_SENSOR_TYPES = new Set([
  'absolute-orientation',
  'accelerometer',
  'ambient-light',
  'gravity',
  'gyroscope',
  'linear-acceleration',
  'magnetometer',
  'relative-orientation',
]);
/**
 * Sensor types whose page API (`Magnetometer`, `AmbientLightSensor`) stock Chromium exposes only behind the
 * `GenericSensorExtraClasses` flag: the override applies, but no page can read it, as on the real browser.
 */
const EXTRA_CLASS_SENSORS = new Set(['magnetometer', 'ambient-light']);

/**
 * Chromium's privacy rounding of sensor readings (services/device generic_sensor `RoundAccelerometerReading`,
 * `RoundGyroscopeReading`): what a page reads for a requested value. Half away from zero, as `std::round`.
 */
export const SENSOR_ROUNDING: Record<string, number> = {
  accelerometer: 0.1,
  'linear-acceleration': 0.1,
  gravity: 0.1,
  gyroscope: Math.PI / 1800,
};

export function roundSensorValue(type: string, v: number): number {
  const m = SENSOR_ROUNDING[type];
  if (m === undefined) return v;
  const r = Math.sign(v) * Math.round(Math.abs(v) / m) * m;
  return Number(r.toFixed(12)) + 0;
}

/** The CDP reading for a sensor type: xyz for motion sensors, a quaternion for orientation, a single value for light. */
export function sensorReading(type: string, r: Record<string, number>): Record<string, Record<string, number>> {
  if (type.endsWith('-orientation')) {
    return { quaternion: { x: r.x ?? 0, y: r.y ?? 0, z: r.z ?? 0, w: r.w ?? 1 } };
  }
  if (type === 'ambient-light') return { single: { value: r.illuminance ?? r.value ?? Object.values(r)[0] ?? 0 } };
  return { xyz: { x: r.x ?? 0, y: r.y ?? 0, z: r.z ?? 0 } };
}

/** The reading a page reads back for a requested one (rounded motion values; orientation and light as requested). */
function pageReading(type: string, reading: Record<string, Record<string, number>>): Record<string, number> {
  const xyz = reading.xyz;
  if (xyz) {
    return {
      x: roundSensorValue(type, xyz.x ?? 0),
      y: roundSensorValue(type, xyz.y ?? 0),
      z: roundSensorValue(type, xyz.z ?? 0),
    };
  }
  return Object.values(reading)[0] ?? {};
}

export interface ChromiumFieldOptions {
  /**
   * How `devices.cameras`, `microphones` and `speakers` are presented: `virtual` (default) delegates them to
   * @devicelab/vdev's OS-level virtual devices; `fake` uses Chromium's fake capture devices
   * (`--use-fake-device-for-media-stream`), an opt-in test double with Chromium's own names and fixed audio lists.
   */
  mediaDevices?: 'virtual' | 'fake';
}

/** Chromium's fake media devices (media/capture/video/fake_video_capture_device_factory, media/audio/fake_audio_manager). */
export const FAKE_AUDIO_DEVICES = 2;

function planDevices(ctx: Ctx, opts: ChromiumFieldOptions) {
  const { b, profile } = ctx;
  const dv = profile.devices;
  if (!dv) return;
  const cdpEntry = (field: string, requested: unknown, via: string, extra: Partial<PlanEntry> = {}) => {
    const d = b.data(field);
    b.entry({
      field,
      requested,
      mechanism: 'cdp',
      via,
      expected: 'exact',
      dataStatus: d.dataStatus,
      sources: d.sources,
      ...extra,
    });
  };
  const g = dv.geolocation;
  if (g && 'route' in g) {
    delegated(ctx, 'devices.geolocation', g, 'host', '@devicelab/vdev', 'host:geolocation-route');
  } else if (g) {
    // CDP: omitting latitude, longitude or accuracy emulates "position unavailable", so accuracy defaults to 50 m.
    const params: Record<string, number> = { latitude: g.latitude, longitude: g.longitude, accuracy: g.accuracy ?? 50 };
    for (const k of ['altitude', 'altitudeAccuracy', 'heading', 'speed'] as const) {
      const v = g[k];
      if (v !== undefined) params[k] = v;
    }
    b.addCdp({
      method: 'Emulation.setGeolocationOverride',
      params,
      target: 'page',
      fields: ['devices.geolocation'],
      phase: 'launch',
    });
    cdpEntry('devices.geolocation', g, 'cdp:Emulation.setGeolocationOverride', {
      ...(g.accuracy === undefined ? { applied: params } : {}),
      note: "read back with getCurrentPosition on devicelab's probe origin (granted there for the probe only)",
    });
  }
  if (dv.authenticators?.length) {
    b.addCdp({
      method: 'WebAuthn.enable',
      params: {},
      target: 'page',
      fields: ['devices.authenticators'],
      phase: 'launch',
    });
    for (const options of dv.authenticators) {
      b.addCdp({
        method: 'WebAuthn.addVirtualAuthenticator',
        params: { options },
        target: 'page',
        fields: ['devices.authenticators'],
        phase: 'launch',
      });
    }
    cdpEntry('devices.authenticators', dv.authenticators, 'cdp:WebAuthn.addVirtualAuthenticator');
  }
  for (const [type, s] of Object.entries(dv.sensors ?? {})) {
    const field = `devices.sensors.${type}`;
    const available = s.available !== false;
    const requested = s.readings ? { available, readings: s.readings } : { available };
    if (!CDP_SENSOR_TYPES.has(type)) {
      unsupported(ctx, field, requested, 'cdp:Emulation.setSensorOverrideEnabled', `CDP has no "${type}" sensor type`);
      continue;
    }
    if (available && EXTRA_CLASS_SENSORS.has(type)) {
      unsupported(
        ctx,
        field,
        requested,
        'cdp:Emulation.setSensorOverrideEnabled',
        'stock Chromium exposes Magnetometer and AmbientLightSensor only behind the GenericSensorExtraClasses flag, so no page reads this sensor',
      );
      continue;
    }
    // Unavailable: an override with `available: false`, so the page gets NotReadableError whatever the host has.
    b.addCdp({
      method: 'Emulation.setSensorOverrideEnabled',
      params: available ? { enabled: true, type } : { enabled: true, type, metadata: { available: false } },
      target: 'page',
      fields: [field],
      phase: 'launch',
    });
    let applied: unknown;
    if (available && s.readings) {
      const reading = sensorReading(type, s.readings);
      b.addCdp({
        method: 'Emulation.setSensorOverrideReadings',
        params: { type, reading },
        target: 'page',
        fields: [field],
        phase: 'launch',
      });
      applied = { available, reading: pageReading(type, reading) };
    }
    cdpEntry(field, requested, 'cdp:Emulation.setSensorOverrideEnabled', {
      ...(applied !== undefined && JSON.stringify(applied) !== JSON.stringify(requested) ? { applied } : {}),
      sources: [...b.data('devices.sensors').sources],
      dataStatus: b.data('devices.sensors').dataStatus,
      ...(SENSOR_ROUNDING[type] !== undefined && s.readings
        ? { note: "applied is the reading after Chromium's sensor rounding, which is what a page reads" }
        : type.endsWith('-orientation') && s.readings
          ? { note: "the quaternion is compared within Chromium's 0.1 degree orientation rounding" }
          : {}),
    });
  }
  if (dv.battery !== undefined) planBattery(ctx, dv.battery);
  if (dv.gamepads?.length) planGamepads(ctx, dv.gamepads, dv.gamepadParts ?? {});
  if (dv.bluetooth?.length) {
    delegated(
      ctx,
      'devices.bluetooth',
      dv.bluetooth,
      'host',
      '@devicelab/instrumentation',
      'bidi:bluetooth.simulateAdapter',
      'exact',
      "plans/12 §9.8: WebDriver BiDi Bluetooth simulation (simulated adapter, peripherals, GATT services and the requestDevice chooser) driven by the instrumentation layer; the session does not drive Chromium's BluetoothEmulation domain itself",
    );
  }
  const media = ['cameras', 'microphones', 'speakers'] as const;
  if (opts.mediaDevices === 'fake' && media.some((k) => dv[k] !== undefined)) {
    const cameras = dv.cameras?.length ?? 0;
    b.addSwitch({
      name: 'use-fake-device-for-media-stream',
      value: `device-count=${cameras}`,
      fields: media.filter((k) => dv[k] !== undefined).map((k) => `devices.${k}`),
    });
  }
  for (const k of ['cameras', 'microphones', 'speakers', 'hid', 'usb', 'serial'] as const) {
    const v = dv[k];
    if (opts.mediaDevices === 'fake' && (k === 'cameras' || k === 'microphones' || k === 'speakers') && v) {
      const d = b.data(`devices.${k}`);
      const count = k === 'cameras' ? v.length : FAKE_AUDIO_DEVICES;
      b.entry({
        field: `devices.${k}`,
        requested: v,
        applied: { count },
        mechanism: 'switch',
        via: 'switch:--use-fake-device-for-media-stream',
        expected: 'simulated',
        simulatedBy: 'full.mediaDevices: fake',
        note:
          k === 'cameras'
            ? 'Chromium fake cameras: the profile count, named fake_device_<n> with a generated pattern; not the profile labels, ids or formats'
            : `Chromium always lists ${FAKE_AUDIO_DEVICES} fake ${k === 'microphones' ? 'inputs' : 'outputs'} plus a default; not the profile labels or ids`,
        dataStatus: d.dataStatus,
        sources: d.sources,
      });
      continue;
    }
    if (v?.length)
      delegated(ctx, `devices.${k}`, v, 'host', '@devicelab/vdev', 'host:virtual-device', 'exact', OS_DEVICES[k]);
  }
  if (dv.xr?.length) {
    unsupported(
      ctx,
      'devices.xr',
      dv.xr,
      'none',
      'plans/12 §9.12: simulated headsets come from the WebXR Test API (navigator.xr.test), which only the devicelab Chromium build enables; stock browsers have no protocol command for it',
    );
  }
  if (dv.nfc?.length) unsupported(ctx, 'devices.nfc', dv.nfc, 'none', 'Web NFC needs Chrome on an Android device');
}

/** What each OS-level virtual device needs on the host (plans/12 §9.5, §9.6, §9.10). */
const OS_DEVICES: Record<'cameras' | 'microphones' | 'speakers' | 'hid' | 'usb' | 'serial', string> = {
  cameras:
    'plans/12 §9.5: an OS-level virtual camera per profile camera (v4l2loopback, a Media Foundation virtual camera, a Core Media I/O extension)',
  microphones:
    'plans/12 §9.5: an OS-level virtual microphone (a PipeWire source, a SysVAD-based endpoint, an audio server plug-in)',
  speakers:
    'plans/12 §9.6: OS-level virtual audio sinks (PipeWire sinks, SysVAD-based endpoints, audio server plug-ins)',
  hid: 'plans/12 §9.10: OS-level virtual HID devices with the profile report descriptors (uhid on Linux, the Virtual HID Framework on Windows, DriverKit on macOS); they need a host driver, and no browser protocol lists HID devices',
  usb: "plans/12 §9.10: devicelab's device emulator exports each device over USB/IP and the host attaches it (vhci_hcd on Linux, the usbip-win2 driver on Windows); that needs a kernel driver on the host, and no browser protocol lists USB devices",
  serial:
    'plans/12 §9.10: serial ports are USB CDC-ACM devices on the USB/IP path, so the OS creates a real port with the device USB IDs; that needs a kernel driver on the host, and no browser protocol lists serial ports',
};

const BCD = 'research/browsers/bcd-ranges.json';

/**
 * The first Chromium major with each device API the session supplies with a page script (BCD 8.1.14 in
 * research/browsers/bcd-ranges.json). A profile for a version without the API keeps it absent: the entry is
 * unsupported and no script is installed (the scripts also install nothing where the API is missing). Brave 159 keeps
 * both APIs (checked on the installed Brave: `navigator.getBattery` and an eight-slot `getGamepads()`).
 */
const DEVICE_API_AVAILABILITY = {
  battery: { api: 'navigator.getBattery()', record: 'api.Navigator.getBattery', since: 38 },
  gamepads: { api: 'navigator.getGamepads()', record: 'api.Navigator.getGamepads', since: 35 },
} as const;

/** `Page.enable` for the device API scripts; harmless on open documents, so a runtime update may send it there. */
const LIVE_PAGE_ENABLE = {
  method: 'Page.enable',
  params: {},
  target: 'page',
  phase: 'launch',
  realms: ['page', 'iframe'],
  live: true,
} as const satisfies Omit<CdpCommandSpec, 'fields'>;

function deviceApiGate(ctx: Ctx, api: keyof typeof DEVICE_API_AVAILABILITY): string | undefined {
  const a = DEVICE_API_AVAILABILITY[api];
  const major = ctx.b.ctx.major;
  if (major < a.since)
    return `Chromium ${major} has no ${a.api} (${BCD}#${a.record}: Chromium ${a.since} and later), so the page keeps it absent`;
  return undefined;
}

/**
 * `devices.battery` (plans/12 §9.14): a page script answers `navigator.getBattery()` with the profile's values
 * (devices/battery.ts), in every page and iframe through the init path; a runtime update sends the new values to the
 * open documents, which fire the change events. plans/12's native mechanism, the devicelab Chromium build's battery
 * source, is not a stock-browser mechanism, so the entry is `reported`.
 */
function planBattery(ctx: Ctx, requested: Record<string, unknown>) {
  const { b } = ctx;
  const field = 'devices.battery';
  const via = 'script-override:navigator.getBattery';
  const sources = [`${BCD}#${DEVICE_API_AVAILABILITY.battery.record}`, 'research/specs/battery.md'];
  const gate = deviceApiGate(ctx, 'battery');
  if (gate) {
    unsupported(ctx, field, requested, via, gate, sources);
    return;
  }
  const values = batteryValues(requested);
  const fields = [field];
  b.addCdp({ ...LIVE_PAGE_ENABLE, fields });
  b.addCdp({
    method: 'Page.addScriptToEvaluateOnNewDocument',
    params: { source: batteryScript(values), runImmediately: true },
    target: 'page',
    fields,
    phase: 'launch',
    realms: ['page', 'iframe'],
    live: true,
    liveReset: { source: batteryScript(null), runImmediately: true },
  });
  b.deviceApis.battery = values;
  const d = b.data(field);
  b.entry({
    field,
    requested,
    ...(JSON.stringify(values) !== JSON.stringify(requested) ? { applied: values } : {}),
    mechanism: 'script-override',
    via,
    expected: 'reported',
    note: [
      `navigator.getBattery() resolves with the browser's own BatteryManager, whose level, charging, chargingTime and dischargingTime come from a page script (${BATTERY_SCRIPT_URL}) in every page and iframe, installed through the session init path`,
      'values the profile leaves out follow the spec defaults (level 1, charging, chargingTime 0 when full, dischargingTime Infinity)',
      'env.update() sends new values to open documents, which fire chargingchange, chargingtimechange, dischargingtimechange and levelchange (untrusted events)',
      "the devicelab Chromium build's battery source would deliver the values natively; stock browsers have no protocol command for the Battery Status API",
    ].join('; '),
    dataStatus: d.dataStatus,
    sources: [...d.sources, ...sources],
  });
}

/**
 * `devices.gamepads` (plans/12 §9.9): a page script lists the profile's pads in `navigator.getGamepads()`
 * (devices/gamepads.ts). plans/12's mechanism, OS-level virtual HID gamepads, needs a host driver; the entry is
 * `reported`.
 */
function planGamepads(ctx: Ctx, refs: readonly unknown[], parts: Record<string, Record<string, unknown>>) {
  const { b } = ctx;
  const field = 'devices.gamepads';
  const via = 'script-override:navigator.getGamepads';
  const sources = [`${BCD}#${DEVICE_API_AVAILABILITY.gamepads.record}`, 'research/specs/gamepad.md'];
  const gate = deviceApiGate(ctx, 'gamepads');
  if (gate) {
    unsupported(ctx, field, refs, via, gate, sources);
    return;
  }
  const { pads, missing } = gamepadValues(refs, parts);
  const fields = [field];
  b.addCdp({ ...LIVE_PAGE_ENABLE, fields });
  b.addCdp({
    method: 'Page.addScriptToEvaluateOnNewDocument',
    params: { source: gamepadScript(pads), runImmediately: true },
    target: 'page',
    fields,
    phase: 'launch',
    realms: ['page', 'iframe'],
    live: true,
    liveReset: { source: gamepadScript([]), runImmediately: true },
  });
  b.deviceApis.gamepads = pads;
  const d = b.data(field);
  b.entry({
    field,
    requested: refs,
    applied: pads,
    mechanism: 'script-override',
    via,
    expected: 'reported',
    note: [
      `navigator.getGamepads() lists the profile's pads (standard mapping, buttons and axes at rest) from a page script (${GAMEPAD_SCRIPT_URL}) in every page and iframe, installed through the session init path, in the slots of the browser's own list (a pad past its last slot is left out); gamepadconnected fires once per pad after the load event, and vibrationActuator.playEffect() resolves "complete" after the effect duration`,
      missing.length > 0
        ? `no part data for ${missing.join(', ')}: the id is built from the reference`
        : 'ids are Chromium HID gamepad ids from each part label, vendorId and productId unless the part gives gamepadId',
      'plans/12 presents pads as OS-level virtual HID gamepads (uhid, the Virtual HID Framework, DriverKit), which need a host driver; until then the browser gamepad stack does not see them, pads are visible without the button press Chromium waits for, and the events are untrusted',
    ].join('; '),
    dataStatus: d.dataStatus,
    sources: [...d.sources, ...sources],
  });
}

function planPerformanceAndHost(ctx: Ctx) {
  const { b, profile, host } = ctx;
  const perf = profile.performance;
  if (perf?.clock !== undefined) {
    if (perf.clock === 'real') browserDefault(ctx, 'performance.clock', 'real');
    else if (perf.clock === 'virtual') {
      b.addCdp({
        method: 'Emulation.setVirtualTimePolicy',
        params: { policy: 'pauseIfNetworkFetchesPending' },
        target: 'page',
        fields: ['performance.clock'],
        phase: 'launch',
      });
      const d = b.data('performance.clock');
      b.entry({
        field: 'performance.clock',
        requested: 'virtual',
        mechanism: 'cdp',
        via: 'cdp:Emulation.setVirtualTimePolicy',
        expected: 'exact',
        dataStatus: d.dataStatus,
        sources: d.sources,
      });
    } else
      delegated(
        ctx,
        'performance.clock',
        perf.clock,
        'resource-control',
        '@devicelab/perf',
        'resource-control:cpu-quota',
      );
  }
  if (perf?.cpuThrottle !== undefined) {
    const t = perf.cpuThrottle;
    if (t === 'none') browserDefault(ctx, 'performance.cpuThrottle', t);
    else if (typeof t === 'number') {
      b.addCdp({
        method: 'Emulation.setCPUThrottlingRate',
        params: { rate: t },
        target: 'page',
        fields: ['performance.cpuThrottle'],
        phase: 'launch',
      });
      b.entry({
        field: 'performance.cpuThrottle',
        requested: t,
        mechanism: 'cdp',
        via: 'cdp:Emulation.setCPUThrottlingRate',
        expected: 'approximate',
        reason: why(
          'mechanism-limited',
          'throttles renderer main threads only; the calibrated container (@devicelab/perf) throttles every process',
        ),
      });
    } else {
      delegated(
        ctx,
        'performance.cpuThrottle',
        t,
        'resource-control',
        '@devicelab/perf',
        'resource-control:calibrated-cpu',
        'approximate',
        'calibrated against the target CPU benchmarks',
      );
    }
  }
  if (perf?.refreshRate !== undefined)
    delegated(ctx, 'performance.refreshRate', perf.refreshRate, 'host', '@devicelab/grid', 'host:display');
  if (perf?.gpuClock !== undefined)
    delegated(ctx, 'performance.gpuClock', perf.gpuClock, 'host', '@devicelab/perf', 'host:gpu-clock');
  if (profile.cpu?.enforceCores !== undefined) {
    delegated(
      ctx,
      'cpu.enforceCores',
      profile.cpu.enforceCores,
      'resource-control',
      '@devicelab/perf',
      'resource-control:affinity',
    );
  }
  if (profile.memory?.enforceGB !== undefined) {
    delegated(
      ctx,
      'memory.enforceGB',
      profile.memory.enforceGB,
      'resource-control',
      '@devicelab/perf',
      'resource-control:memory-limit',
    );
  }
  if (profile.memory?.diskGB !== undefined)
    delegated(ctx, 'memory.diskGB', profile.memory.diskGB, 'host', '@devicelab/perf', 'host:storage-volume');

  // OS: the browser reports the host OS; a mismatch needs grid placement.
  const os = profile.os;
  const osEntry = (field: string, requested: unknown, matches: boolean | undefined) => {
    if (matches) b.entry({ field, requested, mechanism: 'host', via: 'host:os', expected: 'exact' });
    else delegated(ctx, field, requested, 'grid', '@devicelab/grid', 'grid:host-os');
  };
  osEntry('os.name', os.name, host.os === os.name);
  osEntry('os.version', os.version, undefined);
  if (os.build !== undefined) osEntry('os.build', os.build, undefined);
  if (os.arch !== undefined) osEntry('os.arch', os.arch, host.os === os.name && host.arch === os.arch);

  const f = profile.fonts;
  if (f?.ref !== undefined) delegated(ctx, 'fonts.ref', f.ref, 'host', '@devicelab/grid', 'host:os-fonts');
  if (f?.addOns?.length) delegated(ctx, 'fonts.addOns', f.addOns, 'host', '@devicelab/grid', 'host:font-addons');
  if (f?.extra?.length) delegated(ctx, 'fonts.extra', f.extra, 'os-user', 'os-user provisioning', 'os-user:fonts');
}

/** Applies every requested profile field to the builder. GPU fields are handled by the caller (graphics). */
export function planChromiumFields(
  b: PlanBuilder,
  profile: FullProfile,
  host: HostInfo,
  opts: ChromiumFieldOptions = {},
): void {
  const ctx: Ctx = { b, profile, host, browserName: profile.browser.name };
  planIdentity(ctx);
  planDisplay(ctx);
  planLocale(ctx);
  planMedia(ctx);
  planInput(ctx);
  planSettings(ctx);
  planNetwork(ctx);
  planPermissions(ctx);
  planDevices(ctx, opts);
  planPerformanceAndHost(ctx);
  // Brave changes some of these values for pages itself (farbling): their entries say so (plan/brave.ts).
  applyBraveModifications(b, profile);
}
