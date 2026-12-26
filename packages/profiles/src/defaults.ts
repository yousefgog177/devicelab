/**
 * Defaults and derived values (plans/03 section 1 "Default" column; section 3 steps 5 and 6).
 *
 * Both only fill keys that are still absent after parts and layers are merged. Constant defaults are applied first,
 * then derived values in order (a derived value may depend on an earlier one, for example `cpu.enforceCores` on
 * `cpu.hardwareConcurrency`). A derived value's provenance chain continues with the chain of the value it came from.
 *
 * Not derived here (left to the packages that own the data): `browser.userAgent` (the browser's reduction and brand
 * algorithm), `display.viewport` (window chrome data), `gpu.backend` (per-browser defaults), zoom snapping and
 * per-version deviceMemory sets (@devicelab/rules, D-009). Version aliases are resolved after this step, from the
 * research pins (aliases.ts), so `browser.channel` is derived from the alias first. Nothing in the automation section
 * is defaulted except `protocol` and `agentSignature.enabled`.
 */

import type { ProvenanceRecorder } from './merge.js';
import { getAt, isPlainObject, parsePath, setAt } from './paths.js';
import { DEFAULTS_SOURCE, DERIVE_SOURCE } from './sources.js';

interface ConstantDefault {
  path: string;
  value: unknown;
  /** Only when this section exists (hardware sections are not created by defaults). */
  ifSection?: string;
}

const CONSTANTS: readonly ConstantDefault[] = [
  { path: 'tags', value: [] },
  { path: 'sources', value: [] },
  { path: 'browser.version', value: 'stable' },
  { path: 'browser.settings.thirdPartyCookies', value: 'default' },
  { path: 'browser.settings.zoom', value: 1 },
  { path: 'browser.settings.defaultFontSize', value: 16 },
  { path: 'browser.settings.minimumFontSize', value: 0 },
  { path: 'browser.settings.autoplay', value: 'default' },
  { path: 'browser.settings.popups', value: 'block' },
  { path: 'browser.settings.doNotTrack', value: false },
  { path: 'browser.settings.energySaver', value: 'off' },
  { path: 'browser.settings.memorySaver', value: 'off' },
  { path: 'gpu.powerPreference', value: 'default', ifSection: 'gpu' },
  { path: 'display.screens', value: 1, ifSection: 'display' },
  { path: 'memory.diskGB', value: 256 },
  { path: 'locale', value: 'en-US' },
  { path: 'timezone', value: 'UTC' },
  { path: 'input.touch', value: false },
  { path: 'input.pointer', value: 'fine' },
  { path: 'input.hover', value: true },
  { path: 'input.pen', value: false },
  { path: 'fonts.addOns', value: [], ifSection: 'fonts' },
  { path: 'fonts.extra', value: [], ifSection: 'fonts' },
  { path: 'theme.colorScheme', value: 'light' },
  { path: 'theme.contrast', value: 'no-preference' },
  { path: 'theme.forcedColors', value: 'none' },
  { path: 'theme.reducedMotion', value: false },
  { path: 'theme.reducedTransparency', value: false },
  { path: 'theme.invertedColors', value: false },
  { path: 'network.protocols.http2', value: true },
  { path: 'network.protocols.http3', value: 'auto' },
  { path: 'network.protocols.forceQuicOn', value: [] },
  { path: 'network.tls.postQuantumKeyAgreement', value: 'default' },
  { path: 'network.tls.encryptedClientHello', value: 'default' },
  { path: 'network.dns.map', value: {} },
  { path: 'network.dns.httpsRecords', value: true },
  { path: 'network.dns.dnsOverHttps', value: 'off' },
  { path: 'network.trust.extraRoots', value: [] },
  { path: 'network.trust.clientCertificates', value: [] },
  { path: 'network.trust.treatAsSecure', value: [] },
  { path: 'permissions.prompts', value: 'manual' },
  { path: 'performance.cpuThrottle', value: 'calibrated' },
  { path: 'performance.clock', value: 'real' },
  { path: 'performance.gpuClock', value: 'default' },
  { path: 'automation.protocol', value: 'auto' },
  { path: 'automation.agentSignature.enabled', value: false },
];

interface DerivedValue {
  path: string;
  from: readonly string[];
  /** Returns the value, or undefined when it cannot be derived. */
  derive: (get: (path: string) => unknown) => unknown;
}

const ALIAS_CHANNEL: Readonly<Record<string, string>> = {
  stable: 'stable',
  'stable-1': 'stable',
  beta: 'beta',
  dev: 'dev',
  canary: 'canary',
  esr: 'esr',
};

const DERIVED: readonly DerivedValue[] = [
  { path: 'browser.channel', from: ['browser.version'], derive: (g) => ALIAS_CHANNEL[String(g('browser.version'))] },
  { path: 'browser.settings.languages', from: ['locale'], derive: (g) => wrap(g('locale')) },
  { path: 'browser.settings.spellcheckLanguages', from: ['locale'], derive: (g) => wrap(g('locale')) },
  { path: 'input.keyboardLayout', from: ['locale'], derive: (g) => g('locale') },
  { path: 'os.arch', from: ['cpu.arch'], derive: (g) => g('cpu.arch') },
  { path: 'os.distribution', from: ['os.name'], derive: (g) => (g('os.name') === 'linux' ? 'ubuntu' : undefined) },
  { path: 'cpu.hardwareConcurrency', from: ['cpu.threads'], derive: (g) => g('cpu.threads') },
  { path: 'cpu.enforceCores', from: ['cpu.hardwareConcurrency'], derive: (g) => g('cpu.hardwareConcurrency') },
  {
    path: 'display.orientation',
    from: ['display.width', 'display.height'],
    derive: (g) => {
      const w = g('display.width');
      const h = g('display.height');
      if (typeof w !== 'number' || typeof h !== 'number') return undefined;
      return w >= h ? 'landscape-primary' : 'portrait-primary';
    },
  },
  {
    path: 'performance.refreshRate',
    from: ['display.refreshRate'],
    derive: (g) => {
      const r = g('display.refreshRate');
      return typeof r === 'number' && Number.isInteger(r) && r >= 24 && r <= 360 ? r : undefined;
    },
  },
  {
    path: 'theme.contrastTheme',
    from: ['theme.forcedColors'],
    derive: (g) => (g('theme.forcedColors') === 'active' ? 'night-sky' : undefined),
  },
];

function wrap(v: unknown): unknown {
  return typeof v === 'string' ? [v] : undefined;
}

/** Fills defaults, then derived values, into `value`, recording provenance. */
export function applyDefaultsAndDerived(value: Record<string, unknown>, rec: ProvenanceRecorder): void {
  for (const d of CONSTANTS) {
    if (d.ifSection !== undefined && !isPlainObject(value[d.ifSection])) continue;
    const segs = parsePath(d.path);
    if (getAt(value, segs) !== undefined) continue;
    setAt(value, segs, structuredClone(d.value));
    rec.record(segs, { layer: 'default', source: DEFAULTS_SOURCE, segs, op: 'default' }, rec.has(segs));
  }
  const get = (p: string) => getAt(value, parsePath(p));
  for (const d of DERIVED) {
    const segs = parsePath(d.path);
    if (getAt(value, segs) !== undefined) continue;
    const derived = d.derive(get);
    if (derived === undefined) continue;
    setAt(value, segs, derived);
    const firstFrom = parsePath(d.from[0] as string);
    const fromChain = rec.effectiveChain(firstFrom);
    rec.record(segs, { layer: 'derived', source: DERIVE_SOURCE, segs, op: 'derive', from: [...d.from] }, false);
    // Continue the chain with where the input came from.
    rec.appendHistory(segs, fromChain);
  }
}
