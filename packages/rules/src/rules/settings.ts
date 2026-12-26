// settings: browser.settings rules (plans/03 §1.2.1 and §6).

import type { EmulationMechanism } from '../data.js';
import { defineRule, type RuleContext } from '../engine.js';
import type { BrowserName, RulesProfile } from '../types.js';
import { bcdCovers, bcdTarget, engineFamily, show } from '../util.js';

const EMULATION = 'research/emulation-support.json';
const BCD_RANGES = 'research/browsers/bcd-ranges.json';

/**
 * The research record of how the profile's engine family applies `field`, when research found no way to apply it
 * (mechanism kind `unsupported` or `not-applied`).
 */
export function missingMechanism(
  p: RulesProfile,
  ctx: RuleContext,
  field: string,
): (EmulationMechanism & { readonly family: string }) | undefined {
  const family = engineFamily(p.browser.name);
  const m = ctx.data.platform.emulation.fields[field]?.[family];
  if (m === undefined || (m.kind !== 'unsupported' && m.kind !== 'not-applied')) return undefined;
  return { ...m, family };
}

function mechanismMessage(field: string, value: unknown, m: EmulationMechanism & { readonly family: string }): string {
  const why = m.description ? `: "${m.description}"` : '';
  return `${field} is ${show(value)}, but research found no way to apply it in a ${m.family} browser (mechanism ${m.kind}, status ${m.status}${why})`;
}

/**
 * Tracking-prevention levels per browser. Edge: the four `TrackingPrevention` policy options (research/browsers/
 * edge-policies.json, an Edge-only policy). Firefox and Safari: the values plans/03 §1.2.1 assigns them
 * (`browser.contentblocking.category`; Safari's shipped Intelligent Tracking Prevention), which the schema enum also
 * holds. Other Chromium browsers have no tracking-prevention setting (the policy is Edge-only).
 */
export const TRACKING_PREVENTION: Readonly<Partial<Record<BrowserName, readonly string[]>>> = {
  edge: ['off', 'basic', 'balanced', 'strict'],
  firefox: ['standard', 'strict', 'custom'],
  safari: ['itp-default'],
};

export const trackingPreventionBrowser = defineRule({
  id: 'settings.tracking-prevention-browser',
  category: 'settings',
  severity: 'error',
  title: "The tracking-prevention value is one of the profile's own browser's levels",
  cites: [
    'research/browsers/edge-policies.json#TrackingPrevention',
    'research/browsers/edge.md',
    `${EMULATION}#browser.settings.trackingPrevention`,
  ],
  appliesTo: (p) => p.browser.settings?.trackingPrevention !== undefined,
  check(p, report) {
    const value = p.browser.settings?.trackingPrevention as string;
    const allowed = TRACKING_PREVENTION[p.browser.name];
    const path = 'browser.settings.trackingPrevention';
    if (allowed === undefined) {
      report.fail(
        path,
        `${p.browser.name} has no tracking-prevention setting (TrackingPrevention is an Edge-only policy), so ${show(value)} cannot apply`,
        { fix: { [path]: null } },
      );
    } else if (!allowed.includes(value)) {
      report.fail(path, `${show(value)} is not a ${p.browser.name} tracking-prevention level (${allowed.join(', ')})`);
    }
  },
});

export const gpcSupported = defineRule({
  id: 'settings.gpc-supported',
  category: 'settings',
  severity: 'error',
  title: 'Global Privacy Control is on only in a browser version that exposes `navigator.globalPrivacyControl`',
  cites: [
    `${BCD_RANGES}#api.Navigator.globalPrivacyControl`,
    'https://w3c.github.io/gpc/#dom-globalprivacycontrol-globalprivacycontrol',
  ],
  // BCD covers desktop browsers at numbered versions only.
  appliesTo: (p) => p.browser.settings?.globalPrivacyControl === true && bcdTarget(p) !== undefined,
  check(p, report, ctx) {
    const t = bcdTarget(p);
    const ranges = ctx.data.platform.bcd.features['api.Navigator.globalPrivacyControl'];
    if (t === undefined || ranges === undefined) return;
    const r = ranges[t.browser] ?? [];
    if (!bcdCovers(r, t.version)) {
      report.fail(
        'browser.settings.globalPrivacyControl',
        `${p.browser.name} ${p.browser.version} has no navigator.globalPrivacyControl (BCD ${t.browser}: ${r.join(', ') || 'no data'}), so Global Privacy Control cannot be on`,
        { fix: { 'browser.settings.globalPrivacyControl': false } },
      );
    }
  },
});

/** A settings rule that rejects a non-default value of `field` where the engine family has no mechanism for it. */
function mechanismRule(
  id: string,
  title: string,
  fields: readonly {
    readonly key: 'thirdPartyCookies' | 'autoplay' | 'energySaver' | 'memorySaver';
    readonly default: string;
  }[],
) {
  return defineRule({
    id,
    category: 'settings',
    severity: 'error',
    title,
    cites: fields.map((f) => `${EMULATION}#browser.settings.${f.key}`),
    appliesTo: (p) => fields.some((f) => p.browser.settings?.[f.key] !== undefined),
    check(p, report, ctx) {
      for (const f of fields) {
        const value = p.browser.settings?.[f.key];
        if (value === undefined || value === f.default) continue;
        const field = `browser.settings.${f.key}`;
        const m = missingMechanism(p, ctx, field);
        if (m) report.fail(field, mechanismMessage(field, value, m), { fix: { [field]: f.default } });
      }
    },
  });
}

export const tpcSupported = mechanismRule(
  'settings.tpc-supported',
  'A third-party cookie mode other than `default` is set only where the browser has a mechanism for it',
  [{ key: 'thirdPartyCookies', default: 'default' }],
);

export const autoplaySupported = mechanismRule(
  'settings.autoplay-supported',
  'An autoplay policy other than `default` is set only where the browser has a mechanism for it',
  [{ key: 'autoplay', default: 'default' }],
);

export const saverSupported = mechanismRule(
  'settings.saver-supported',
  'Energy saver and memory saver are turned on only where the browser has a mechanism for them',
  [
    { key: 'energySaver', default: 'off' },
    { key: 'memorySaver', default: 'off' },
  ],
);

/** Encoding Standard "get an encoding": strip leading and trailing ASCII whitespace, then ASCII lower-case. */
export function encodingLabelKey(label: string): string {
  return label.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** The Encoding Standard encoding a label names (research/intl/encoding-labels.json), or undefined. */
export function encodingForLabel(ctx: RuleContext, label: string): string | undefined {
  const key = encodingLabelKey(label);
  return ctx.data.intl.encodingLabels.encodings.find((e) => e.labels.includes(key))?.name;
}

// Applies to every browser: the label table is the Encoding Standard's, and the measured Edge 159 TextDecoder accepts
// exactly its labels except the replacement encoding's (research/intl/edge-159/encodings.json).
export const encodingLabel = defineRule({
  id: 'settings.encoding-label',
  category: 'settings',
  severity: 'error',
  title: '`browser.settings.defaultEncoding` is an Encoding Standard label of a decodable encoding (not replacement)',
  cites: [
    'https://encoding.spec.whatwg.org/#names-and-labels',
    'https://encoding.spec.whatwg.org/#concept-encoding-get',
    'research/intl/encoding-labels.json',
    'research/intl/edge-159/encodings.json',
  ],
  appliesTo: (p) => p.browser.settings?.defaultEncoding !== undefined,
  check(p, report, ctx) {
    const label = p.browser.settings?.defaultEncoding as string;
    const name = encodingForLabel(ctx, label);
    if (name === undefined) {
      report.fail(
        'browser.settings.defaultEncoding',
        `"${label}" is not an Encoding Standard label (${ctx.data.intl.encodingLabels.encodings.length} encodings; labels match case-insensitively after trimming ASCII whitespace)`,
      );
    } else if (name === 'replacement') {
      report.fail(
        'browser.settings.defaultEncoding',
        `"${label}" is a label of the replacement encoding, which decodes every input to one U+FFFD and which TextDecoder rejects; it cannot be a default encoding`,
        { fix: { 'browser.settings.defaultEncoding': null } },
      );
    }
  },
});

export const settingsRules = [
  trackingPreventionBrowser,
  gpcSupported,
  tpcSupported,
  autoplaySupported,
  saverSupported,
  encodingLabel,
];
