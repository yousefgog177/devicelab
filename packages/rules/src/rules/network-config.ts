// network: protocol knobs, QUIC, cipher suites, DNS, DoH and secure-origin rules (plans/03 §1.11 and §6).

import { defineRule } from '../engine.js';
import { engineFamily, jsonEqual, show } from '../util.js';
import { missingMechanism } from './settings.js';

const EMULATION = 'research/emulation-support.json';
const SWITCHES = 'research/emulation/chromium-switches.json';
const POLICIES = 'research/emulation/chromium-policies.json';

/** Protocol knobs and the values that need no mechanism (the browser's own default). */
const PROTOCOL_KNOBS: readonly { readonly key: 'http2' | 'http3' | 'forceQuicOn'; readonly default: unknown }[] = [
  { key: 'http2', default: true },
  { key: 'http3', default: 'auto' },
  { key: 'forceQuicOn', default: [] },
];

export const knobExists = defineRule({
  id: 'net.knob-exists',
  category: 'network',
  severity: 'error',
  title: 'HTTP/2 and QUIC knobs differ from the browser default only where the browser has a mechanism for them',
  cites: PROTOCOL_KNOBS.map((k) => `${EMULATION}#network.protocols.${k.key}`),
  appliesTo: (p) => p.network?.protocols !== undefined,
  check(p, report, ctx) {
    for (const k of PROTOCOL_KNOBS) {
      const value = p.network?.protocols?.[k.key];
      if (value === undefined || jsonEqual(value, k.default)) continue;
      const field = `network.protocols.${k.key}`;
      const m = missingMechanism(p, ctx, field);
      if (!m) continue;
      const why = m.description ? `: "${m.description}"` : '';
      report.fail(
        field,
        `${field} is ${show(value)}, but research found no ${m.family} mechanism for it (${m.kind}, status ${m.status}${why})`,
        { fix: { [field]: k.default } },
      );
    }
  },
});

export const forceQuicHttps = defineRule({
  id: 'net.force-quic-https',
  category: 'network',
  severity: 'error',
  title: '`forceQuicOn` entries are host and port pairs with a valid port, and QUIC is not turned off at the same time',
  cites: [
    `${SWITCHES}#--origin-to-force-quic-on`,
    `${POLICIES}#QuicAllowed`,
    'https://url.spec.whatwg.org/#concept-url-port',
    'https://www.rfc-editor.org/rfc/rfc9114#section-3.1',
  ],
  appliesTo: (p) => (p.network?.protocols?.forceQuicOn?.length ?? 0) > 0,
  check(p, report) {
    const entries = p.network?.protocols?.forceQuicOn ?? [];
    entries.forEach((entry, i) => {
      const m = /^([^\s:]+):(\d{1,5})$/.exec(entry);
      if (!m?.[2] || Number(m[2]) > 65535) {
        report.fail(
          `network.protocols.forceQuicOn.${i}`,
          `"${entry}" is not a host:port pair with a port from 0 to 65535 (a URL port is a 16-bit unsigned integer)`,
        );
      }
    });
    if (p.network?.protocols?.http3 === 'off') {
      report.fail(
        ['network.protocols.forceQuicOn', 'network.protocols.http3'],
        'http3 is "off" (QuicAllowed false), yet forceQuicOn forces QUIC on some origins',
        { fix: { 'network.protocols.forceQuicOn': [] } },
      );
    }
  },
});

export const suitesConfigurable = defineRule({
  id: 'net.suites-configurable',
  category: 'network/TLS',
  severity: 'error',
  title:
    'Every cipher suite to disable is one the browser lets a user disable (Firefox: a `security.ssl3.*` preference)',
  cites: [`${EMULATION}#network.tls.cipherSuites`, 'research/browsers/gecko-prefs.json'],
  appliesTo: (p) => (p.network?.tls?.cipherSuites?.disable?.length ?? 0) > 0,
  check(p, report, ctx) {
    const disable = p.network?.tls?.cipherSuites?.disable ?? [];
    const path = 'network.tls.cipherSuites.disable';
    if (engineFamily(p.browser.name) === 'gecko') {
      const { suites, revision } = ctx.data.platform.geckoCipherSuites;
      disable.forEach((suite, i) => {
        const name = suite.replace(/^security\.ssl3\./, '');
        if (!suites.includes(name)) {
          report.fail(
            `${path}.${i}`,
            `"${suite}" is not one of Firefox's security.ssl3.* cipher-suite preferences at ${revision} (${suites.join(', ')})`,
          );
        }
      });
      return;
    }
    const m = missingMechanism(p, ctx, 'network.tls.cipherSuites');
    if (m) {
      report.fail(
        path,
        `${p.browser.name} lets no user disable cipher suites (research: ${m.description ?? m.kind}), so ${disable.length} suite(s) cannot be disabled`,
        { fix: { 'network.tls.cipherSuites': null } },
      );
    }
  },
});

/** A dotted-quad IPv4 address (four decimal octets, 0-255, no leading zeros). */
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Whether `value` is an IPv4 or IPv6 address literal, by the URL Standard's host parser. */
export function isIpLiteral(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (!value.includes(':')) return false;
  try {
    return new URL(`http://[${value}]/`).hostname !== '';
  } catch {
    return false;
  }
}

/** Whether `host` parses as a URL host that is the same name (no scheme, port, path or invalid code points). */
export function isHostName(host: string): boolean {
  if (host === '' || /[/:?#@\s[\]\\]/.test(host)) return false;
  try {
    return new URL(`http://${host}/`).hostname === host.toLowerCase();
  } catch {
    return false;
  }
}

export const dnsMapValid = defineRule({
  id: 'net.dns-map-valid',
  category: 'network',
  severity: 'error',
  title: '`dns.map` maps host names to IPv4 or IPv6 address literals',
  cites: ['https://url.spec.whatwg.org/#concept-host-parser', `${SWITCHES}#--host-resolver-rules`],
  appliesTo: (p) => Object.keys(p.network?.dns?.map ?? {}).length > 0,
  check(p, report) {
    for (const [host, ip] of Object.entries(p.network?.dns?.map ?? {})) {
      const path = `network.dns.map.${host}`;
      if (!isHostName(host)) report.fail(path, `"${host}" is not a host name the URL host parser accepts unchanged`);
      if (!isIpLiteral(ip)) report.fail(path, `"${ip}" (for ${host}) is not an IPv4 or IPv6 address literal`);
    }
  },
});

export const dohTemplate = defineRule({
  id: 'net.doh-template',
  category: 'network',
  severity: 'error',
  title: 'A DNS-over-HTTPS resolver template is an `https:` URI template',
  cites: ['https://www.rfc-editor.org/rfc/rfc8484#section-3', `${POLICIES}#DnsOverHttpsTemplates`],
  appliesTo: (p) => typeof p.network?.dns?.dnsOverHttps === 'object',
  check(p, report) {
    const doh = p.network?.dns?.dnsOverHttps;
    if (typeof doh !== 'object') return;
    let scheme: string | undefined;
    try {
      // Strip URI-template expressions ({?dns}) before parsing.
      scheme = new URL(doh.template.replace(/\{[^}]*\}/g, '')).protocol;
    } catch {
      scheme = undefined;
    }
    if (scheme !== 'https:') {
      report.fail(
        'network.dns.dnsOverHttps.template',
        `"${doh.template}" is not an https: URI template; DoH resolvers are identified by https URI templates`,
      );
    }
  },
});

export const treatAsSecureFormat = defineRule({
  id: 'net.treat-as-secure-format',
  category: 'network',
  severity: 'error',
  title: 'Every `treatAsSecure` entry is a serialised origin (scheme, host and optional port; no path)',
  cites: [
    `${SWITCHES}#--unsafely-treat-insecure-origin-as-secure`,
    'https://html.spec.whatwg.org/multipage/browsers.html#ascii-serialisation-of-an-origin',
    'research/specs/processing-models/secure-context.json',
  ],
  appliesTo: (p) => (p.network?.trust?.treatAsSecure?.length ?? 0) > 0,
  check(p, report) {
    const entries = p.network?.trust?.treatAsSecure ?? [];
    const origins: (string | undefined)[] = entries.map((e) => {
      try {
        const o = new URL(e).origin;
        return o === 'null' ? undefined : o;
      } catch {
        return undefined;
      }
    });
    const canFix = origins.every((o) => o !== undefined);
    entries.forEach((entry, i) => {
      const origin = origins[i];
      if (origin === entry) return;
      report.fail(
        `network.trust.treatAsSecure.${i}`,
        origin === undefined
          ? `"${entry}" is not a URL with an origin (the switch takes origins such as http://a.test)`
          : `"${entry}" is not a serialised origin; its origin is "${origin}"`,
        canFix ? { fix: { 'network.trust.treatAsSecure': origins } } : {},
      );
    });
  },
});

export const networkConfigRules = [
  knobExists,
  forceQuicHttps,
  suitesConfigurable,
  dnsMapValid,
  dohTemplate,
  treatAsSecureFormat,
];
