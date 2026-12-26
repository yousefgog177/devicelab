/**
 * `Emulation.setUserAgentOverride` parameters from a generated user agent (plans/04 §4.1: string, JavaScript API and
 * headers agree). CDP's `UserAgentMetadata` requires `platform`, `platformVersion`, `architecture`, `model` and
 * `mobile`; when the generator has no value for one of them the override sends a stated placeholder and lists it, so
 * the caller can report the field as approximate. Optional members without a value are left out.
 */
import type { UaBrand, UaClientHints } from '../types.js';
import type { GeneratedUserAgent, UaValue } from './generate.js';

/** CDP `Emulation.UserAgentMetadata` (devtools-protocol 0.0.1778351), including the deprecated `fullVersion`. */
export interface CdpUserAgentMetadata extends UaClientHints {
  fullVersion?: string;
}

export interface UaOverridePlaceholder {
  /** `userAgentMetadata.platformVersion`, ... */
  path: string;
  /** What the override sends instead: a placeholder value, or `omitted`. */
  sent: string | boolean;
  reason: string;
}

export interface UserAgentOverride {
  userAgent: string;
  userAgentMetadata: CdpUserAgentMetadata;
  /** Members sent as a placeholder or left out because the generator has no value. */
  placeholders: UaOverridePlaceholder[];
}

function has<T>(v: UaValue<T>): v is UaValue<T> & { value: T } {
  return (v.status === 'sourced' || v.status === 'modelled') && v.value !== undefined;
}

/** `undefined` when the user-agent string itself is unknown (no override can be built). */
export function toUserAgentOverride(gen: GeneratedUserAgent): UserAgentOverride | undefined {
  if (!has(gen.userAgent)) return undefined;
  const placeholders: UaOverridePlaceholder[] = [];
  const required = <T extends string | boolean>(name: string, v: UaValue<T>, fallback: T): T => {
    if (has(v)) return v.value;
    placeholders.push({
      path: `userAgentMetadata.${name}`,
      sent: fallback,
      reason: `${v.status}: ${v.reason ?? 'no value'}`,
    });
    return fallback;
  };
  const md: CdpUserAgentMetadata = {
    platform: required('platform', gen.lowEntropy.platform, ''),
    platformVersion: required('platformVersion', gen.highEntropy.platformVersion, ''),
    architecture: required('architecture', gen.highEntropy.architecture, ''),
    model: required('model', gen.highEntropy.model, ''),
    mobile: required('mobile', gen.lowEntropy.mobile, false),
  };
  const optional = <T>(name: string, v: UaValue<T>, set: (value: T) => void) => {
    if (has(v)) set(v.value);
    else if (v.status !== 'not-applicable') {
      placeholders.push({
        path: `userAgentMetadata.${name}`,
        sent: 'omitted',
        reason: `${v.status}: ${v.reason ?? ''}`,
      });
    }
  };
  const copy = (l: UaBrand[]) => l.map((x) => ({ ...x }));
  optional('brands', gen.lowEntropy.brands, (v) => {
    md.brands = copy(v);
  });
  optional('fullVersionList', gen.highEntropy.fullVersionList, (v) => {
    md.fullVersionList = copy(v);
  });
  optional('fullVersion', gen.highEntropy.uaFullVersion, (v) => {
    md.fullVersion = v;
  });
  optional('bitness', gen.highEntropy.bitness, (v) => {
    md.bitness = v;
  });
  optional('wow64', gen.highEntropy.wow64, (v) => {
    md.wow64 = v;
  });
  optional('formFactors', gen.highEntropy.formFactors, (v) => {
    md.formFactors = [...v];
  });
  return { userAgent: gen.userAgent.value, userAgentMetadata: md, placeholders };
}
