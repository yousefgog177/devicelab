/**
 * Brave in full mode: Shields settings and the values Brave itself changes for pages (farbling), from
 * research/browsers/brave.md and research/browsers/brave-diff.json (brave-core v1.101.67, review state draft).
 *
 * - **Shields.** Research records the registered defaults (Shields up; fingerprinting protection "standard", i.e.
 *   farbling BALANCED) but not the preference keys a launcher would write, so devicelab cannot change them. A profile
 *   that asks for the defaults gets a `browser-default` entry, read back on an https origin (canvas readback is
 *   farbled when the protection is on); any other level is `unsupported` / `no-mechanism`.
 * - **Farbling.** Every session runs with Brave's default protection, so on http(s) pages Brave changes some values
 *   with a per-site token that is reset every browser session (brave-farbling-farbling-token-per-site,
 *   brave-farbling-farbling-token-session-reset). Entries for those fields are planned `approximate` with reason
 *   `browser-modified`: no read-back can make them `exact`, because the value a page reads depends on the site and the
 *   session. Brave does not farble outside http(s) (brave-farbling-excluded-schemes; tokens exist only for http(s)
 *   URLs), so the session reads values back twice: on about:blank (devicelab's mechanism took effect) and on an https
 *   origin (what sites see).
 *
 * Nothing here works around Brave's protections: devicelab reports them.
 */
import type { FullProfile, LaunchPlan, PlanEntry } from '../types.js';
import type { PlanBuilder } from './builder.js';

const DIFF = 'research/browsers/brave-diff.json';
export const BRAVE_NOTES = 'research/browsers/brave.md';
const rec = (id: string) => `${DIFF}#${id}`;

/** The token sources every farbled value shares. */
export const BRAVE_TOKEN_SOURCES = [
  rec('brave-farbling-farbling-token-per-site'),
  rec('brave-farbling-farbling-token-session-reset'),
  rec('brave-farbling-farbling-level-mapping'),
];

/** Shields levels research knows for Brave 1.101 and the registered defaults (brave.md "Shields defaults"). */
export const BRAVE_SHIELDS_LEVELS = ['up', 'down'] as const;
/** Fingerprinting control: ALLOW -> off, DEFAULT -> standard (BALANCED), BLOCK -> strict (MAXIMUM). */
export const BRAVE_FINGERPRINTING_LEVELS = ['off', 'standard', 'strict'] as const;
export const BRAVE_SHIELDS_DEFAULT = { level: 'up', fingerprinting: 'standard' } as const;
export const BRAVE_SHIELDS_SOURCES = [
  rec('brave-shields-default-BRAVE_SHIELDS'),
  rec('brave-shields-default-BRAVE_FINGERPRINTING_V2'),
  rec('brave-farbling-farbling-level-mapping'),
  rec('brave-farbling-strict-mode-hidden'),
  `${BRAVE_NOTES}#shields-defaults`,
];

/** A profile field whose value Brave changes for pages at the default ("standard") protection level. */
export interface BraveModification {
  field: string;
  /** Whether Brave changes this requested value at all (some values pass through unchanged). */
  applies: (requested: unknown) => boolean;
  /** What pages read instead. */
  detail: (requested: unknown) => string;
  sources: string[];
}

const DEVICE_MEMORY_VALUES = [2, 4, 8, 16, 32];

/** The fields Brave changes at farbling level BALANCED (brave.md "Farbling algorithm", table column BALANCED). */
export const BRAVE_STANDARD_MODIFICATIONS: readonly BraveModification[] = [
  {
    field: 'cpu.hardwareConcurrency',
    // `4 + prng % (true + 1 - 4)`; the true value when it is below 4, so 4 or less passes through.
    applies: (v) => typeof v === 'number' && v > 4,
    detail: (v) =>
      `Brave reports navigator.hardwareConcurrency on http(s) pages as a value in [4, ${String(v)}] drawn from a per-site token reset every browser session (farbling, Shields fingerprinting protection standard)`,
    sources: [rec('brave-farbling-hardware-concurrency'), rec('brave-farbling-prng'), ...BRAVE_TOKEN_SOURCES],
  },
  {
    field: 'memory.deviceMemoryGB',
    // Uniform from index 1 (4 GB) to the true value's index; 4 when the true value is 2 or 4.
    applies: (v) => typeof v === 'number' && v !== 4,
    detail: (v) => {
      const n = typeof v === 'number' ? v : Number.NaN;
      const range = DEVICE_MEMORY_VALUES.filter((x) => x >= 4 && x <= Math.max(4, n)).join(', ');
      return `Brave reports navigator.deviceMemory on http(s) pages as one of ${range} drawn from a per-site token reset every browser session (farbling, Shields fingerprinting protection standard)`;
    },
    sources: [rec('brave-farbling-device-memory'), ...BRAVE_TOKEN_SOURCES],
  },
  {
    field: 'browser.settings.languages',
    // Deterministic: BALANCED keeps the first language only.
    applies: (v) => Array.isArray(v) && v.length > 1,
    detail: (v) =>
      `Brave reduces navigator.languages on http(s) pages to the first language (${JSON.stringify(Array.isArray(v) ? v.slice(0, 1) : v)}; kBraveReduceLanguage, Shields fingerprinting protection standard)`,
    sources: [rec('brave-farbling-languages'), rec('brave-feature-kBraveReduceLanguage')],
  },
  {
    field: 'fonts.ref',
    applies: () => true,
    detail: () =>
      'Brave hides local fonts on http(s) pages: default-language fonts stay, every other eligible family is visible with probability 1/20 per family, from a per-site token reset every browser session',
    sources: [rec('brave-farbling-fonts'), ...BRAVE_TOKEN_SOURCES],
  },
];

/**
 * Values Brave changes that have no profile field, so no entry: they go into the plan's warnings. Canvas and Web
 * Audio readback are farbled per site and session; some WebGL 2 parameters read one below the driver's value in the
 * Brave reference captures (tools/collectors/gpu-dataset/check-capture.mjs BRAVE_WEBGL2_FARBLED; the source path was
 * not collected, brave.md "Gaps"); pointer screenX/screenY get a 0-8 px offset.
 */
export const BRAVE_UNLISTED_MODIFICATIONS =
  'Brave (Shields fingerprinting protection standard, the default every session runs with) changes values pages read on http(s) origins with a per-site token reset every browser session: canvas readback (512 low-bit flips per readback), Web Audio samples (x 0.999-1.0), local font visibility, navigator.hardwareConcurrency and navigator.deviceMemory, pointer screenX/screenY (+0-8 px), and some WebGL 2 parameters (one below the driver value in the Brave reference captures); navigator.languages keeps the first language only. Report entries for profile fields among them are approximate with reason browser-modified (research/browsers/brave.md "Farbling algorithm")';

export function isBrave(plan: Pick<LaunchPlan, 'browser'>): boolean {
  return plan.browser.name === 'brave';
}

/** The session reads values back on an https origin too, because the browser changes values for sites (Brave). */
export function readsBackOnSiteOrigin(plan: Pick<LaunchPlan, 'browser'>): boolean {
  return isBrave(plan);
}

/**
 * The `browser.settings.shields` entry. Brave's defaults are what a fresh user-data-dir runs with; research has no
 * preference keys to set anything else (brave.md; brave-core v1.101.67).
 */
export function planBraveShields(
  b: PlanBuilder,
  browserName: string,
  shields: { level?: string | undefined; fingerprinting?: string | undefined },
): void {
  if (browserName !== 'brave') {
    b.entry({
      field: 'browser.settings.shields',
      requested: shields,
      mechanism: 'none',
      via: 'preference:brave-shields',
      expected: 'unsupported',
      reason: { code: 'no-mechanism', detail: `Shields exist only in Brave; ${browserName} has no such setting` },
      sources: [BRAVE_NOTES],
    });
    return;
  }
  const level = shields.level ?? BRAVE_SHIELDS_DEFAULT.level;
  const fingerprinting = shields.fingerprinting ?? BRAVE_SHIELDS_DEFAULT.fingerprinting;
  const unknown = [
    ...(BRAVE_SHIELDS_LEVELS.includes(level as never)
      ? []
      : [`level "${level}" (known: ${BRAVE_SHIELDS_LEVELS.join(', ')})`]),
    ...(BRAVE_FINGERPRINTING_LEVELS.includes(fingerprinting as never)
      ? []
      : [`fingerprinting "${fingerprinting}" (known: ${BRAVE_FINGERPRINTING_LEVELS.join(', ')})`]),
  ];
  if (level === BRAVE_SHIELDS_DEFAULT.level && fingerprinting === BRAVE_SHIELDS_DEFAULT.fingerprinting) {
    b.entry({
      field: 'browser.settings.shields',
      requested: shields,
      applied: { level, fingerprinting },
      mechanism: 'browser-default',
      via: 'browser-default',
      expected: 'exact',
      dataStatus: 'unverified',
      sources: BRAVE_SHIELDS_SOURCES,
      note: "Brave's registered defaults, which a fresh user-data-dir runs with (BRAVE_SHIELDS ALLOW = Shields up; BRAVE_FINGERPRINTING_V2 ASK -> DEFAULT -> farbling BALANCED = standard). Read back as canvas readback farbling on an https origin: farbling active means Shields up with fingerprinting protection on. The check does not tell standard from strict; strict is hidden in Brave 1.101 (kBraveShowStrictFingerprintingMode disabled, a stored BLOCK behaves as standard). Ads and trackers blocking is not read back",
    });
    return;
  }
  const detail = unknown.length
    ? `Brave 1.101 has no Shields ${unknown.join(' or ')}; the session runs Brave's defaults (Shields up, fingerprinting standard)`
    : `Brave Shields preference keys are not in the research data at brave-core v1.101.67, so devicelab cannot set level "${level}" / fingerprinting "${fingerprinting}"; the session runs Brave's defaults (Shields up, fingerprinting standard)${fingerprinting === 'strict' ? '. Strict is also hidden in Brave 1.101: a stored BLOCK behaves as standard while kBraveShowStrictFingerprintingMode is disabled' : ''}`;
  b.entry({
    field: 'browser.settings.shields',
    requested: shields,
    mechanism: 'none',
    via: 'preference:brave-shields',
    expected: 'unsupported',
    reason: { code: 'no-mechanism', detail },
    dataStatus: 'unverified',
    sources: BRAVE_SHIELDS_SOURCES,
  });
}

/**
 * Marks the plan entries of fields Brave changes for pages (`approximate` / `browser-modified`). An entry that is
 * already `unsupported` keeps its status (nothing applies it anyway) and gets the note. Adds the warning that names the
 * changed values without a profile field.
 */
export function applyBraveModifications(b: PlanBuilder, profile: FullProfile): void {
  if (profile.browser.name !== 'brave') return;
  for (const m of BRAVE_STANDARD_MODIFICATIONS) {
    for (const e of b.entries.filter((x: PlanEntry) => x.field === m.field)) {
      // The value pages would read without Brave: a clamped number when the plan clamps it, else the requested value
      // (a preference entry's `applied` is its serialised form, such as the joined language list).
      const value = typeof e.applied === 'number' ? e.applied : e.requested;
      if (!m.applies(value)) continue;
      const detail = m.detail(value);
      const sources = [...new Set([...(e.sources ?? []), ...m.sources])];
      if (e.expected === 'unsupported') {
        e.note = e.note ? `${e.note}; ${detail}` : detail;
        e.sources = sources;
        continue;
      }
      const planned = e.reason?.detail ? `; planned: ${e.reason.detail}` : '';
      e.expected = 'approximate';
      e.reason = { code: 'browser-modified', detail: `${detail}${planned}` };
      e.sources = sources;
    }
  }
  b.warnings.push(BRAVE_UNLISTED_MODIFICATIONS);
}
