/**
 * Where a Chromium-family browser reads enterprise policies on each OS, rendered for one session
 * (plans/04 §4.3, research/emulation/policy-scoping.json). Writing them with session scope (a per-session OS user,
 * a bind-mounted policy directory, or a user-scoped configuration profile) is the job of a PolicyWriter
 * (session/config-writer.ts); nothing here touches the host.
 */
import type { BrowserResolution, OsName, PolicyDelivery, PolicySpec } from '../types.js';

interface Locations {
  registry: string;
  linuxDir: string;
  macDomain: string;
}

function locations(b: BrowserResolution): Locations {
  const cft = b.source === 'chrome-for-testing' && b.name === 'chrome';
  switch (b.name) {
    case 'edge':
      return {
        registry: 'HKCU\\Software\\Policies\\Microsoft\\Edge',
        linuxDir: '/etc/opt/edge/policies/managed',
        macDomain: 'com.microsoft.Edge',
      };
    case 'brave':
      return {
        registry: 'HKCU\\Software\\Policies\\BraveSoftware\\Brave',
        linuxDir: '/etc/brave/policies/managed',
        macDomain: 'com.brave.Browser',
      };
    case 'chromium':
      return {
        registry: 'HKCU\\Software\\Policies\\Chromium',
        linuxDir: '/etc/chromium/policies/managed',
        macDomain: 'org.chromium.Chromium',
      };
    default:
      return cft
        ? {
            registry: 'HKCU\\Software\\Policies\\Google\\Chrome for Testing',
            linuxDir: '/etc/opt/chrome_for_testing/policies/managed',
            macDomain: 'com.google.chrome.for.testing',
          }
        : {
            registry: 'HKCU\\Software\\Policies\\Google\\Chrome',
            linuxDir: '/etc/opt/chrome/policies/managed',
            macDomain: 'com.google.Chrome',
          };
  }
}

type RegValue = NonNullable<PolicyDelivery['windowsRegistry']>[number];

export function registryValues(key: string, policies: PolicySpec[]): RegValue[] {
  const out: RegValue[] = [];
  for (const p of policies) {
    const v = p.value;
    if (typeof v === 'boolean') out.push({ key, name: p.name, type: 'REG_DWORD', data: v ? 1 : 0 });
    else if (typeof v === 'number') out.push({ key, name: p.name, type: 'REG_DWORD', data: v });
    else if (typeof v === 'string') out.push({ key, name: p.name, type: 'REG_SZ', data: v });
    else if (Array.isArray(v)) {
      // List policies are a subkey with values "1", "2", ...
      v.forEach((item, i) => {
        out.push({
          key: `${key}\\${p.name}`,
          name: String(i + 1),
          type: 'REG_SZ',
          data: typeof item === 'string' ? item : JSON.stringify(item),
        });
      });
    } else out.push({ key, name: p.name, type: 'REG_SZ', data: JSON.stringify(v) });
  }
  return out;
}

export function policyDelivery(b: BrowserResolution, os: OsName, policies: PolicySpec[]): PolicyDelivery | undefined {
  if (policies.length === 0) return undefined;
  const loc = locations(b);
  const values = Object.fromEntries(policies.map((p) => [p.name, p.value]));
  if (os === 'windows') {
    return {
      os,
      location: loc.registry,
      sessionScope:
        "a per-session local Windows user from a pre-provisioned pool; policies go to that user's HKCU hive (policy-scoping.json chromium.windows.registry, needs-probe)",
      windowsRegistry: registryValues(loc.registry, policies),
    };
  }
  if (os === 'macos') {
    return {
      os,
      location: loc.macDomain,
      sessionScope: 'a per-session macOS VM user with a user-scoped configuration profile (needs-probe)',
      macosPayload: values,
    };
  }
  return {
    os,
    location: `${loc.linuxDir}/devicelab.json`,
    sessionScope:
      "a per-session mount namespace bind-mounting the session's policies/ directory over the policy directory (needs-probe)",
    linuxJson: values,
  };
}
