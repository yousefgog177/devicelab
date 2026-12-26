/**
 * User-Agent client hint request headers (https://wicg.github.io/ua-client-hints/), as Chromium sends them: the
 * low-entropy hints `Sec-CH-UA`, `Sec-CH-UA-Mobile` and `Sec-CH-UA-Platform` on every request to a potentially
 * trustworthy URL; the high-entropy hints only after the origin asks for them with an `Accept-CH` response header on a
 * secure navigation, then on later requests to that origin (navigations, and subresources of its documents to the
 * same origin). Values come from the same `navigator.userAgentData` values the page reads.
 *
 * Not modelled: `Critical-CH` retries, `Permissions-Policy` delegation of hints to third-party subresources, and the
 * `<meta http-equiv="Accept-CH">` form.
 */
import type { UaBrandVersion, UserAgentDataValues } from './platform.js';
import { isPotentiallyTrustworthy } from './secure-context.js';

/** RFC 8941 sf-string. */
const sfString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const sfBoolean = (b: boolean) => (b ? '?1' : '?0');
const brandList = (brands: readonly UaBrandVersion[]) =>
  brands.map((b) => `${sfString(b.brand)};v=${sfString(b.version)}`).join(', ');

export const LOW_ENTROPY_HINTS = ['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'] as const;

/** Header value of each hint lite can send for these values (absent: no value). */
export function clientHintValues(d: UserAgentDataValues): Record<string, string> {
  const h = d.highEntropy;
  const out: Record<string, string> = {
    'sec-ch-ua': brandList(d.brands),
    'sec-ch-ua-mobile': sfBoolean(d.mobile),
    'sec-ch-ua-platform': sfString(d.platform),
  };
  if (h.architecture !== undefined) out['sec-ch-ua-arch'] = sfString(h.architecture);
  if (h.bitness !== undefined) out['sec-ch-ua-bitness'] = sfString(h.bitness);
  if (h.model !== undefined) out['sec-ch-ua-model'] = sfString(h.model);
  if (h.platformVersion !== undefined) out['sec-ch-ua-platform-version'] = sfString(h.platformVersion);
  if (h.uaFullVersion !== undefined) out['sec-ch-ua-full-version'] = sfString(h.uaFullVersion);
  if (h.fullVersionList !== undefined) out['sec-ch-ua-full-version-list'] = brandList(h.fullVersionList);
  if (h.wow64 !== undefined) out['sec-ch-ua-wow64'] = sfBoolean(h.wow64);
  if (h.formFactors !== undefined) out['sec-ch-ua-form-factors'] = h.formFactors.map(sfString).join(', ');
  return out;
}

/** The hint names of an `Accept-CH` header value, lower-cased. */
export function parseAcceptCh(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^sec-ch-ua(-[a-z0-9-]+)?$/.test(s));
}

/** Per-session `Accept-CH` state: the high-entropy hints each origin asked for. */
export class ClientHintStore {
  readonly #values: Record<string, string>;
  readonly #treatAsSecure: readonly string[];
  readonly #accepted = new Map<string, Set<string>>();

  constructor(data: UserAgentDataValues, treatAsSecure: readonly string[]) {
    this.#values = clientHintValues(data);
    this.#treatAsSecure = treatAsSecure;
  }

  /** Records the `Accept-CH` of a navigation response (secure top-level documents only). */
  accept(url: string, acceptCh: string | null | undefined): void {
    if (acceptCh === null || acceptCh === undefined || !isPotentiallyTrustworthy(url, this.#treatAsSecure)) return;
    this.#accepted.set(new URL(url).origin, new Set(parseAcceptCh(acceptCh)));
  }

  /** The hints accepted by an origin. */
  accepted(origin: string): string[] {
    return [...(this.#accepted.get(origin) ?? [])];
  }

  /**
   * Client hint headers for a request to `url`; `documentUrl` is the requesting document for subresources (high-entropy
   * hints go only to the document's own origin).
   */
  headersFor(url: string, documentUrl?: string): Record<string, string> {
    if (!isPotentiallyTrustworthy(url, this.#treatAsSecure)) return {};
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return {};
    }
    const out: Record<string, string> = {};
    for (const h of LOW_ENTROPY_HINTS) out[h] = this.#values[h] as string;
    let firstParty = true;
    if (documentUrl !== undefined) {
      try {
        firstParty = new URL(documentUrl).origin === origin;
      } catch {
        firstParty = false;
      }
    }
    if (firstParty) {
      for (const h of this.#accepted.get(origin) ?? []) {
        const v = this.#values[h];
        if (v !== undefined) out[h] = v;
      }
    }
    return out;
  }
}
