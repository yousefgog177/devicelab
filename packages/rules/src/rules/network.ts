// network/TLS: net.* rules for the TLS knobs (plans/03 §1.11 and §6; research/decisions.md D-007).

import type { ChromiumPolicyKnob, PolicySupport } from '../data.js';
import { defineRule } from '../engine.js';
import type { BrowserName, RulesProfile, TlsVersion } from '../types.js';
import { chromiumMajor } from '../util.js';

/** Browsers configured through Chrome's policy templates (Edge has its own policy set, not bundled yet). */
const CHROME_POLICY_BROWSERS: ReadonlySet<BrowserName> = new Set(['chrome', 'chromium', 'brave', 'devicelab-chromium']);

/** The `supported_on` key of a Chromium policy for the profile's OS. */
function policyPlatform(p: RulesProfile): string | undefined {
  switch (p.os.name) {
    case 'windows':
    case 'macos':
    case 'linux':
      return 'chrome.*';
    case 'chromeos':
      return 'chrome_os';
    case 'android':
      return 'android';
    default:
      return;
  }
}

function supportedIn(support: PolicySupport | undefined, platform: string, major: number): boolean {
  const range = support?.[platform];
  if (!range) return false;
  return major >= Number(range.since) && (range.until === null || major <= Number(range.until));
}

function describeSupport(support: PolicySupport, platform: string): string {
  const range = support[platform];
  if (!range) return `not on ${platform}`;
  return range.until === null ? `${range.since} onward` : `${range.since}-${range.until}`;
}

function policyContext(p: RulesProfile): { major: number; platform: string } | undefined {
  if (!CHROME_POLICY_BROWSERS.has(p.browser.name)) return;
  const major = chromiumMajor(p);
  const platform = policyPlatform(p);
  return major === undefined || platform === undefined ? undefined : { major, platform };
}

const TLS_ORDER: readonly TlsVersion[] = ['1.0', '1.1', '1.2', '1.3'];

export const tlsMinLeMax = defineRule({
  id: 'net.tls-min-le-max',
  category: 'network/TLS',
  severity: 'error',
  title: '`minVersion` <= `maxVersion`',
  cites: ['https://www.rfc-editor.org/rfc/rfc8446#section-4.2.1', 'research/network/net-knobs.json'],
  appliesTo: (p) => p.network?.tls?.minVersion !== undefined && p.network.tls.maxVersion !== undefined,
  check(p, report) {
    const { minVersion, maxVersion } = p.network?.tls ?? {};
    if (minVersion && maxVersion && TLS_ORDER.indexOf(minVersion) > TLS_ORDER.indexOf(maxVersion)) {
      report.fail(
        ['network.tls.minVersion', 'network.tls.maxVersion'],
        `minVersion TLS ${minVersion} is above maxVersion TLS ${maxVersion}`,
      );
    }
  },
});

export const tlsVersionSupported = defineRule({
  id: 'net.tls-version-supported',
  category: 'network/TLS',
  severity: 'error',
  title: 'The browser version can be set to the chosen TLS versions',
  cites: [
    'https://chromeenterprise.google/policies/#SSLVersionMin',
    'https://chromeenterprise.google/policies/#SSLVersionMax',
    'research/network/net-knobs.json',
    'research/emulation/chromium-switches.json',
    'research/decisions.md',
  ],
  appliesTo: (p) =>
    policyContext(p) !== undefined &&
    (p.network?.tls?.minVersion !== undefined || p.network?.tls?.maxVersion !== undefined),
  check(p, report, ctx) {
    const pc = policyContext(p);
    if (!pc) return;
    const fields = [
      ['minVersion', 'tls.minVersion'],
      ['maxVersion', 'tls.maxVersion'],
    ] as const;
    for (const [field, knob] of fields) {
      const version = p.network?.tls?.[field];
      if (version === undefined) continue;
      // TLS 1.2 and 1.3 bounds are set with the --ssl-version-min/--ssl-version-max switches, which take tls1.2 and
      // tls1.3 at every version this rule checks (research/emulation/chromium-switches.json; verified against the
      // network lab on Edge 159). Only TLS 1.0 and 1.1 depend on the SSLVersionMin/Max policies (D-007).
      if (version === '1.2' || version === '1.3') continue;
      const k = ctx.data.netKnobs.chromium[knob] as ChromiumPolicyKnob;
      const path = `network.tls.${field}`;
      if (!supportedIn(k.supportedOn, pc.platform, pc.major)) {
        report.fail(
          path,
          `Chromium ${pc.major} has no ${k.policy} policy (supported ${describeSupport(k.supportedOn, pc.platform)}), so ${field} cannot be set`,
        );
        continue;
      }
      const policyValue = `tls${version === '1.0' ? '1' : version}`;
      const entry = k.values.find((v) => v.value === policyValue);
      if (!entry) {
        const accepted = k.values.map((v) => String(v.value)).join(', ');
        report.fail(path, `${k.policy} accepts ${accepted}, not ${policyValue}`);
      } else if (entry.supportedOn && !supportedIn(entry.supportedOn, pc.platform, pc.major)) {
        report.fail(
          path,
          `${k.policy}=${policyValue} is accepted in Chromium ${describeSupport(entry.supportedOn, pc.platform)}, not ${pc.major}`,
        );
      }
    }
  },
});

function policyAvailabilityRule(options: {
  id: string;
  title: string;
  knob: string;
  field: 'postQuantumKeyAgreement' | 'encryptedClientHello';
  cites: readonly string[];
}) {
  return defineRule({
    id: options.id,
    category: 'network/TLS',
    severity: 'error',
    title: options.title,
    cites: options.cites,
    appliesTo: (p) => {
      const v = p.network?.tls?.[options.field];
      return policyContext(p) !== undefined && v !== undefined && v !== 'default';
    },
    check(p, report, ctx) {
      const pc = policyContext(p);
      const k = ctx.data.netKnobs.chromium[options.knob];
      if (!pc || !k) return;
      if (!supportedIn(k.supportedOn, pc.platform, pc.major)) {
        report.fail(
          `network.tls.${options.field}`,
          `Chromium ${pc.major} has no ${k.policy} policy (supported ${describeSupport(k.supportedOn, pc.platform)}), so ${options.field} can only be "default"`,
          { fix: { [`network.tls.${options.field}`]: 'default' } },
        );
      }
      return;
    },
  });
}

export const pqSupported = policyAvailabilityRule({
  id: 'net.pq-supported',
  title: 'Post-quantum key agreement is a setting in that version',
  knob: 'tls.postQuantumKeyAgreement',
  field: 'postQuantumKeyAgreement',
  cites: [
    'https://chromeenterprise.google/policies/#PostQuantumKeyAgreementEnabled',
    'research/network/net-knobs.json',
    'research/decisions.md',
  ],
});

export const echSupported = policyAvailabilityRule({
  id: 'net.ech-supported',
  title: 'ECH is a setting in that version',
  knob: 'tls.encryptedClientHello',
  field: 'encryptedClientHello',
  cites: ['https://chromeenterprise.google/policies/#EncryptedClientHelloEnabled', 'research/network/net-knobs.json'],
});

export const echNeedsHttpsRecords = defineRule({
  id: 'net.ech-needs-https-records',
  category: 'network/TLS',
  severity: 'warning',
  title: 'ECH on with `dns.httpsRecords: false` leaves the browser without an ECH configuration to use',
  cites: ['https://www.rfc-editor.org/rfc/rfc9460', 'https://datatracker.ietf.org/doc/draft-ietf-tls-svcb-ech/'],
  appliesTo: (p) => p.network?.tls?.encryptedClientHello === 'on',
  check(p, report) {
    if (p.network?.dns?.httpsRecords === false) {
      report.fail(
        ['network.tls.encryptedClientHello', 'network.dns.httpsRecords'],
        'network.tls.encryptedClientHello is "on" but dns.httpsRecords is false',
      );
    }
  },
});

export const networkRules = [tlsMinLeMax, tlsVersionSupported, pqSupported, echSupported, echNeedsHttpsRecords];
