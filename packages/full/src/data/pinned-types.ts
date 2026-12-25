/** Shape of the data generated from research/ by scripts/generate-pinned-data.mjs. */

export interface PinnedBrowser {
  stable: string;
  beta?: string;
  esr?: string;
  endpoint: string;
}

export interface FieldMechanismRecord {
  /** research/emulation-support.json mechanism kind (`cdp`, `switch`, `chromium-pref`, `policy`, `edge-policy`, ...). */
  kind: string;
  /** Command, switch, pref or policy name. */
  name?: string;
  status: string;
  scope?: string;
  note?: string;
  /** `path@revision` of the first source. */
  source?: string;
}

export interface PolicySupportRange {
  platform: string;
  since: string;
  until?: string;
}

export interface PolicyRecord {
  scope: 'browser' | 'profile';
  deprecated: boolean;
  supportedOn: PolicySupportRange[];
  supportedAtPinnedTag: boolean;
  type?: string;
}

export interface CdpCommandRecord {
  params: string[];
  required: string[];
  experimental: boolean;
  deprecated: boolean;
}

export interface PinnedData {
  checked: string;
  browsers: { chrome: PinnedBrowser; edge: PinnedBrowser; brave: PinnedBrowser; firefox: PinnedBrowser };
  chromiumRevision: string;
  devtoolsProtocol: string;
  braveChromiumMajor: number;
  firefoxRevision: string;
  chromiumFields: Record<string, FieldMechanismRecord>;
  geckoFields: Record<string, FieldMechanismRecord>;
  /** Detailed policy records (research/emulation/chromium-policies.json `records`). */
  chromiumPolicies: Record<string, PolicyRecord>;
  /** Every policy name in policies.yaml at the pinned tag. */
  chromiumPolicyNames: string[];
  /** Edge-only policy names (research/browsers/edge-policies.json, `edgeOnly: true`) with their support text. */
  edgeOnlyPolicies: Record<string, string | null>;
  /** Command-line switch names at the pinned tag (research/emulation/chromium-switches.json). */
  chromiumSwitches: string[];
  /** Switches the GPU testing family had before M65, absent at the pinned tag (D-011). */
  removedGpuTestingSwitches: string[];
  /** CDP commands for the domains the planner and session use. */
  cdpCommands: Record<string, CdpCommandRecord>;
  /** Firefox enterprise policies at the pinned tag (research/emulation/gecko-policies.json). */
  geckoPolicies: Record<string, GeckoPolicyRecord>;
  /** The `Preferences` policy's allow-list (gecko-policies.json `preferencesPolicy`, D-012). */
  geckoPreferencesPolicy: { allowedPrefixes: string[]; allowedSecurityPrefs: string[]; blockedPrefs: string[] };
  /** WebDriver BiDi commands and Firefox's support at the pinned tag (research/emulation/bidi-support.json). */
  firefoxBidiCommands: Record<string, FirefoxBidiCommandRecord>;
  /** Defaults of the prefs the Firefox planner writes (research/browsers/gecko-prefs.json). */
  geckoPrefDefaults: Record<string, GeckoPrefDefault>;
}

export interface GeckoPolicyRecord {
  /** First Firefox release with the policy. */
  since: string;
  type?: string;
  keys?: string[];
}

export interface FirefoxBidiCommandRecord {
  /** `partial`: Firefox's root module throws UnsupportedOperationError for some arguments. */
  firefox: 'supported' | 'partial' | 'absent';
  /** Lines of the Firefox root module that throw for unsupported arguments. */
  partialLines?: string[];
}

export interface GeckoPrefDefault {
  default: unknown;
  /** `file:line@revision` of the first definition. */
  source?: string;
}
