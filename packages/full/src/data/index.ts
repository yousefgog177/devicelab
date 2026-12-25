import type { OsName } from '../types.js';
import { PINNED } from './pinned.generated.js';
import type { CdpCommandRecord, FieldMechanismRecord, GeckoPolicyRecord, PolicyRecord } from './pinned-types.js';

export type * from './pinned-types.js';
export { PINNED };

const switchSet = new Set(PINNED.chromiumSwitches);
const policyNameSet = new Set(PINNED.chromiumPolicyNames);

export const CHROMIUM_DATA_MAJOR = Number(PINNED.chromiumRevision.split('.')[0]);

export function hasChromiumSwitch(name: string): boolean {
  return switchSet.has(name);
}

export function chromiumField(field: string): FieldMechanismRecord | undefined {
  return PINNED.chromiumFields[field];
}

export function geckoField(field: string): FieldMechanismRecord | undefined {
  return PINNED.geckoFields[field];
}

export const FIREFOX_DATA_MAJOR = Number(PINNED.browsers.firefox.stable.split('.')[0]);

/** Whether a Firefox enterprise policy exists at this Firefox major (gecko-policies.json at the pinned tag). */
export function geckoPolicyAvailability(
  name: string,
  major: number,
): { available: true; record: GeckoPolicyRecord } | { available: false; reason: string } {
  const record = PINNED.geckoPolicies[name];
  if (!record) return { available: false, reason: `${name} is not a Firefox policy at ${PINNED.firefoxRevision}` };
  const since = Number(record.since);
  if (Number.isFinite(since) && major > 0 && major < since) {
    return { available: false, reason: `${name} needs Firefox ${record.since}+ (requested ${major})` };
  }
  return { available: true, record };
}

/** Whether the `Preferences` policy may set a pref (Policies.sys.mjs rule, D-012). */
export function geckoPreferencesPolicyAllows(pref: string): boolean {
  const p = PINNED.geckoPreferencesPolicy;
  if (p.blockedPrefs.includes(pref)) return false;
  if (pref.startsWith('security.')) return p.allowedSecurityPrefs.includes(pref);
  return p.allowedPrefixes.some((x) => pref.startsWith(x));
}

export function cdpCommand(method: string): CdpCommandRecord | undefined {
  return PINNED.cdpCommands[method];
}

export type PolicyAvailability =
  | { available: true; scope: 'browser' | 'profile' | 'unknown'; record?: PolicyRecord; edgeOnly?: boolean }
  | { available: false; reason: string; record?: PolicyRecord };

function policyPlatform(os: OsName): string | undefined {
  switch (os) {
    case 'windows':
      return 'chrome.win';
    case 'macos':
      return 'chrome.mac';
    case 'linux':
      return 'chrome.linux';
    case 'chromeos':
      return 'chrome_os';
    case 'android':
      return 'android';
    case 'ios':
    case 'ipados':
      return 'ios';
  }
}

function platformMatches(recordPlatform: string, platform: string): boolean {
  if (recordPlatform === platform) return true;
  if (recordPlatform === 'chrome.*') return platform.startsWith('chrome.');
  // chrome.win7 covers Windows as well (policies.yaml uses it for long-lived Windows-only policies).
  if (recordPlatform === 'chrome.win7') return platform === 'chrome.win';
  return false;
}

function rangeText(r: { since: string; until?: string }): string {
  return r.until ? `${r.since}–${r.until}` : `${r.since}+`;
}

/**
 * Whether a Chromium enterprise policy exists for this browser, OS and engine major.
 * Detailed records carry `supported_on` windows; names known only from the index are assumed current.
 */
export function chromiumPolicyAvailability(
  name: string,
  opts: { browser: string; os: OsName; major: number },
): PolicyAvailability {
  if (opts.browser === 'edge' && name in PINNED.edgeOnlyPolicies) {
    const text = PINNED.edgeOnlyPolicies[name] ?? null;
    if (opts.os === 'linux' && text && !/Linux/i.test(text)) {
      return { available: false, reason: `${name} is an Edge policy not listed for Linux (${text})` };
    }
    return { available: true, scope: 'unknown', edgeOnly: true };
  }
  if (name in PINNED.edgeOnlyPolicies && !policyNameSet.has(name)) {
    return { available: false, reason: `${name} is an Edge-only policy; ${opts.browser} has no such policy` };
  }
  const record = PINNED.chromiumPolicies[name];
  if (!record) {
    if (policyNameSet.has(name)) return { available: true, scope: 'unknown' };
    return {
      available: false,
      reason: `${name} is not in policies.yaml at ${PINNED.chromiumRevision}`,
    };
  }
  const platform = policyPlatform(opts.os);
  const ranges = record.supportedOn.filter((r) => platform !== undefined && platformMatches(r.platform, platform));
  if (ranges.length === 0) {
    return {
      available: false,
      record,
      reason: `${name} is not supported on ${opts.os} (supported_on: ${record.supportedOn.map((r) => `${r.platform} ${rangeText(r)}`).join(', ')})`,
    };
  }
  const inRange = ranges.some(
    (r) => opts.major >= Number(r.since) && (r.until === undefined || opts.major <= Number(r.until)),
  );
  if (!inRange) {
    return {
      available: false,
      record,
      reason: `${name} is supported on Chromium ${ranges.map(rangeText).join(', ')} only, not ${opts.major} (policies.yaml at ${PINNED.chromiumRevision})`,
    };
  }
  return { available: true, scope: record.scope, record };
}
