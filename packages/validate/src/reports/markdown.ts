/**
 * Markdown summaries of the parity and accuracy reports (reports/parity/README.md, reports/accuracy/README.md).
 * Everything here is derived from the JSON reports; nothing machine-specific is added.
 */
import type { ParityBarStatus } from '../parity-bar.js';
import type { AccuracyProfileReport } from './accuracy.js';
import type { EngineParityReport, ParityBarConditionReport, ParityWptSummary } from './parity.js';

const pct = (x: number | null | undefined) =>
  x === null || x === undefined ? 'not measured' : `${(100 * x).toFixed(1)}%`;
const num = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : x.toFixed(2));

/** What the parity reports do not measure (reports/parity/README.md; the dashboard shows the same words). */
export const PARITY_NOT_MEASURED =
  'Not measured (score null, not 0 or 100): CSS and layout, rendering, events and timing, networking and storage, media and devices, and platform surface where no WPT report exists. P(p) therefore stays null for every profile; the partial score is 100·Σ v_a·Q_a / Σ v_a over the measured areas (ADR 6 weights) and is an indicator only, never the published score.';

/** The four parity-bar statuses (ADR 6 §3), as reports/parity/README.md and the dashboard state them. */
export const PARITY_BAR_STATUSES_TEXT =
  'The ten conditions of ADR 6 §3 (1–7 from the plans, 8–10 added by the ADR), each with one of four statuses: **met** or **unmet** on an input that satisfies the ADR 6 definition; **not measurable** when the input exists but falls short of the definition (a suite below its minimum size, realms or retries missing, exclusions that cannot be bounded, fewer than 3 runs), with the measured values shown and never counted as met; **not measured** when there is no input, with the input it needs. A 100% condition with a failing check in its denominator is unmet, since measuring more cannot raise it to 100%. No profile meets the bar.';

/** What the accuracy reports do not measure (reports/accuracy/README.md; the dashboard shows the same words). */
export const ACCURACY_NOT_MEASURED =
  'Not measured (score null): layout, text, network and consistency. A(p, e) therefore stays null (incomplete) for every profile; the partial score covers `apis`, `graphics` and, where a reference measurement gates it, `performance`, and is an indicator only. The host card is the card the profiles present, so none of this shows that devicelab can make one card look like another.';

/** One parity run: the reports of one full-mode browser (real or fake) over several profiles. */
export interface ParityRun {
  /** Directory name under reports/parity (`fake-browser`, `edge`). */
  label: string;
  /** What full mode ran on, in words (no machine names or paths). */
  description: string;
  reports: EngineParityReport[];
  /** Profiles the run could not compare, with the error. */
  failed?: { id: string; error: string }[];
}

export function parityMarkdown(runs: readonly ParityRun[], generated: string): string {
  const out: string[] = [];
  out.push('# Parity reports: lite mode against full mode');
  out.push('');
  out.push(
    `Generated ${generated} by \`devicelab report parity\`. Score definitions: docs/adr/0006-parity-score-and-parity-bar.md and plans/08 "The parity score", implemented in \`packages/validate\` (\`engineParityReport\`, weights \`${runs[0]?.reports[0]?.weightsVersion ?? 'plans/08@draft'}\`).`,
  );
  out.push('');
  out.push('## What is measured');
  out.push('');
  out.push(
    "Each profile is launched twice in full mode and once with `engine: 'lite'`, and the applied reports are compared:",
  );
  out.push('');
  out.push(
    '- **Profile values** (weight 0.15): one check per report field that carries a profile value and that at least one engine read back in the page. It passes when both engines observed the same value (exact). Only the window realm is probed, so this is not the multi-realm probe of ADR 6 condition 1. Fields read back by one engine only count as defined but not run (they lower coverage).',
  );
  out.push(
    '- **Developer experience, report parity only** (weight 0.10): one check per report subject in either report. It passes when both engines report the subject with the same `requested` value (ADR 6 §2 "Report parity"; `status`, `mechanism` and `evidence` differ by design and are not compared). For five subjects whose `requested` describes the engine plan (automation protocol, generated User-Agent, WebGPU, GPU decisions, video) only presence is compared. Contract tests, the accessibility tree and DevTools are not covered.',
  );
  out.push(
    '- **WPT agreement** (the web-platform-tests report under `reports/wpt/`, ADR 6 §2): for the profile and full-mode browser that report ran on, one check per compared subtest, in the area of its directory. `dom/`, `domparsing/`, `html/syntax/`, `html/dom/`, `webidl/` and `encoding/` are platform surface (weight 0.15); it passes when both engines gave the subtest the same normalised status. The platform-surface probe is not measured, so the area holds WPT only and its coverage is unknown. Other profiles have no WPT input.',
  );
  out.push(
    '- **Full-mode stability** (ADR 6 §1): a check whose full-mode value differs between the two full-mode runs is excluded and listed.',
  );
  out.push('');
  out.push(PARITY_NOT_MEASURED);
  out.push('');
  out.push('## The parity bar');
  out.push('');
  out.push(PARITY_BAR_STATUSES_TEXT);
  out.push('');
  out.push(
    '- **1, probe values**: from the profile-values checks. Unmet where a window-realm value differs; otherwise not measurable: the applied reports carry fewer than 300 keys, in 1 of the 4 realms, and some keys only one engine read back.',
  );
  out.push(
    '- **2, WPT**: from the WPT report, for its profile only. Not measurable: one run with no retries and no full-mode stability baseline (so flake exclusions cannot be bounded against the 2% cap), the scope lacks the CSS and canvas directories of the v1.0 list, and any tests left out of the run (listed under "Web-platform-tests input") make it incomplete. The overall and per-directory agreement against the plans/05 floors are shown.',
  );
  out.push(
    '- **8, coverage**: unmet while any area has no checks (coverage 0); platform surface has unknown coverage where WPT is its only component.',
  );
  out.push('- **10, stability**: "1 of 3 runs": a single run, which cannot show the 3-nightly-run rule.');
  out.push(
    '- **3–7 and 9**: not measured (reference suite, screenshot comparators, event-order suite, network lab, issue tracker, two-engine contract suite).',
  );
  out.push('');
  out.push('## Reading the results');
  out.push('');
  out.push(
    '- "reported by lite mode only" / "reported by full mode only": the subject is in one report only. The two engines do not yet report the same subject set (lite reports its own capability areas such as `area.*` and `surface.*`; full mode reports GPU sub-fields, browser identity and OS build entries), and ADR 6 report parity counts each such subject as a failing check.',
  );
  out.push(
    '- Profile-values coverage is low on GPU profiles because lite mode reads back the WebGL parameters and full mode does not: those keys are defined but not run.',
  );
  out.push(
    '- A failing probe value means the two pages observed different values. On the fake browser, values it does not compute from the overrides (for example the language list) fail for that reason, not because of either engine.',
  );
  const wptReports = runs.flatMap((run) => run.reports.filter((r) => r.wpt).map((r) => ({ run: run.label, r })));
  const firstWpt = wptReports[0]?.r.wpt;
  if (firstWpt) {
    out.push('');
    out.push('## Web-platform-tests input');
    out.push('');
    out.push(
      ...wptSection(
        firstWpt,
        wptReports.map((x) => `${x.run}/${x.r.profile.id}`),
      ),
    );
  }
  for (const run of runs) {
    out.push('');
    out.push(`## ${run.label}`);
    out.push('');
    out.push(run.description);
    out.push('');
    out.push(
      '| Profile | Platform surface (WPT) | Profile values | Report parity | Partial P (measured areas) | P(p) | Checks (failed) | Excluded | Parity bar |',
    );
    out.push('|---|---|---|---|---|---|---|---|---|');
    for (const r of run.reports) {
      const a = (id: string) => r.areas.find((x) => x.area === id);
      const ps = a('platform-surface');
      const pv = a('profile-values');
      const dx = a('developer-experience');
      const measured = r.areas.filter((x) => x.measured).length;
      out.push(
        `| ${r.profile.id} | ${ps?.measured ? `${pct(ps.score)} (${ps.passed}/${ps.checks})` : 'not measured'} | ${pct(pv?.score)} (${pv?.passed ?? 0}/${pv?.checks ?? 0}, coverage ${pct(pv?.coverage)}) | ${pct(dx?.score)} (${dx?.passed ?? 0}/${dx?.checks ?? 0}) | ${num(r.partialScore)} (${measured} of ${r.areas.length}) | ${r.score === null ? 'null (incomplete)' : num(r.score)} | ${r.totals.checks} (${r.totals.failed}) | ${r.totals.excluded} | ${barCell(r)} |`,
      );
    }
    out.push('');
    out.push(
      'Checks (failed) and Excluded count the profile-value and report checks; WPT rows are in the platform-surface column.',
    );
    out.push('');
    out.push(...barTable(run.reports));
    if (run.failed?.length) {
      out.push('');
      out.push('Not compared (the launch failed):');
      out.push('');
      for (const f of run.failed) out.push(`- ${f.id}: ${f.error}`);
    }
    const failures = run.reports.flatMap((r) => r.failures.map((f) => ({ profile: r.profile.id, f })));
    if (failures.length) {
      out.push('');
      out.push('Failing checks, by field (count of profiles):');
      out.push('');
      const byField = new Map<string, { count: number; note: string }>();
      for (const { f } of failures) {
        const k = `${f.area} ${f.id}`;
        const cur = byField.get(k);
        byField.set(k, { count: (cur?.count ?? 0) + 1, note: f.note ?? '' });
      }
      for (const [k, v] of [...byField].sort()) out.push(`- \`${k}\` (${v.count}): ${v.note}`);
    }
  }
  out.push('');
  out.push('## Files');
  out.push('');
  out.push(
    'One JSON file per profile under each run directory: area scores, coverage, Wilson intervals, the WPT input (per included directory, with its area and floor) where there is one, the ten parity-bar conditions with their status, the parts of each ADR 6 definition that were checked and their values, every profile-value and report check with both values, and the exclusions.',
  );
  out.push('');
  return out.join('\n');
}

const STATUS_LABEL: Readonly<Record<ParityBarStatus, string>> = {
  met: 'met',
  unmet: 'unmet',
  'not-measurable': 'not measurable',
  'not-measured': 'not measured',
};
const STATUS_ORDER: readonly ParityBarStatus[] = ['met', 'unmet', 'not-measurable', 'not-measured'];

function barCell(r: EngineParityReport): string {
  const parts = STATUS_ORDER.filter((s) => s !== 'met')
    .map((s) => [s, r.bar.conditions.filter((c) => c.status === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${STATUS_LABEL[s]}`);
  return `${r.bar.met}/${r.bar.total} met; ${parts.join(', ')}`;
}

const showValue = (v: ParityBarConditionReport['value']) =>
  v === null ? '-' : typeof v === 'number' ? (v <= 1 ? `${(100 * v).toFixed(1)}%` : String(v)) : String(v);

/** One row per condition: the statuses across the run's profiles, the values, and the notes. */
function barTable(reports: readonly EngineParityReport[]): string[] {
  if (reports.length === 0) return [];
  const out = [
    'Parity bar over the profiles of this run (ADR 6 §3):',
    '',
    '| # | Condition | Status (profiles) | Values | Note |',
    '|---|---|---|---|---|',
  ];
  const first = reports[0] as EngineParityReport;
  for (const c of first.bar.conditions) {
    const all = reports.map((r) => r.bar.conditions.find((x) => x.id === c.id)).filter((x) => x !== undefined);
    const statuses = STATUS_ORDER.map((s) => [s, all.filter((x) => x.status === s).length] as const)
      .filter(([, n]) => n > 0)
      .map(([s, n]) => `${STATUS_LABEL[s]} (${n})`)
      .join(', ');
    const values = [...new Set(all.map((x) => showValue(x.value)))];
    const notes = [...new Set(all.map((x) => x.note))];
    out.push(
      `| ${c.number} | ${c.requirement} | ${statuses} | ${values.length > 4 ? `${values.slice(0, 4).join('; ')}; ...` : values.join('; ')} | ${(notes.length > 2 ? `${notes[0]} (and ${notes.length - 1} other notes)` : notes.join(' / ')).replaceAll('|', '\\|')} |`,
    );
  }
  return out;
}

function wptSection(w: ParityWptSummary, attachedTo: readonly string[]): string[] {
  const out: string[] = [];
  out.push(
    `From \`${w.source}\` (generated ${w.generated}; WPT \`${w.revision ?? 'unknown'}\`): profile \`${w.profile}\`; lite: ${w.lite}; full: ${w.full}. ${w.protocol.runsPerEngine} run per engine, ${w.protocol.retries} retries, ${w.protocol.fullModeStabilityRuns === 1 ? 'no full-mode stability baseline' : `${w.protocol.fullModeStabilityRuns} full-mode stability runs`}. ${w.tests.compared} of ${w.tests.discovered} test files compared (${w.tests.skipped} skipped by the runner in both engines, ${w.tests.liteNotRun} not run in lite, ${w.tests.fullNotRun} not run in full).${w.exclude ? ` Left out of the run: tests whose id contains ${w.exclude.ids.map((x) => `\`${x}\``).join(', ')}${w.exclude.reason ? ` (${w.exclude.reason})` : ''}.` : ''}`,
  );
  out.push('');
  out.push(
    `Used for: ${attachedTo.map((a) => `\`${a}\``).join(', ')} (the runs whose full-mode browser and profile match the WPT run). Overall agreement ${pct(w.agreement)} (${w.rows.agree} of ${w.rows.compared} subtests).`,
  );
  out.push('');
  out.push('| Included directory | Area | Floor (ADR 6 condition 2) | Subtests | Agreement | At the floor |');
  out.push('|---|---|---|---|---|---|');
  for (const d of w.directories) {
    out.push(
      `| \`${d.directory}/\` | ${d.area ?? 'none'} | ${(100 * d.floor).toFixed(0)}% (${d.basis}) | ${d.compared} | ${pct(d.agreement)} | ${d.meetsFloor === null ? '-' : d.meetsFloor ? 'yes' : 'no'} |`,
    );
  }
  return out;
}

export function accuracyMarkdown(reports: readonly AccuracyProfileReport[], generated: string): string {
  const out: string[] = [];
  const scored = reports.filter((r) => r.status === 'scored');
  const none = reports.filter((r) => r.status !== 'scored');
  out.push('# Accuracy reports: profiles and devicelab sessions against real hardware');
  out.push('');
  out.push(
    `Generated ${generated} by \`devicelab report accuracy\`. Score definitions: docs/adr/0005-accuracy-score-definition.md and plans/08 "The accuracy score", implemented in \`packages/validate\` (\`accuracyReport\`, weights \`${reports[0]?.weightsVersion ?? 'plans/08@draft'}\`).`,
  );
  out.push('');
  out.push('## What is measured');
  out.push('');
  out.push(
    "The only real-hardware evidence is the GPU dataset captures in research/gpu-dataset: one card model, the NVIDIA GeForce RTX 5070 Ti, on one non-reference development host. A capture counts for a profile only when it ran on a card of the profile's GPU model. Each capture is compared with the profile's GPU values and the GPU part's dataset record (`compareCaptures`), and its gating fields become checks (`accuracyChecksFromGpuCompare`): layers A, C and E under `apis`, B and render under `graphics`, D under `performance`. Fields whose expected value is inferred are left out (ADR 5 A1). One check per capture x field (ADR 5 §8 #12, the amendment to one check per field is not applied).",
  );
  out.push('');
  out.push('Two evaluations:');
  out.push('');
  out.push(
    "- **profile-vs-device**: the profile's own browser, unmodified, on the card. It shows whether the profile's GPU values are what the real device shows.",
  );
  out.push(
    "- **devicelab-chromium-session**: devicelab's Chromium build with the GPU profile patches, presenting the card through a profile, on the same card model. It shows whether a devicelab session shows what the real device shows. These captures (kit 0.2.1) were launched with the pilot record's profile and are compared with the current part's values; layer D is not comparable with the record's kit 0.2.2 workloads.",
  );
  out.push('');
  out.push(ACCURACY_NOT_MEASURED);
  out.push('');
  out.push('## Scored profiles');
  out.push('');
  out.push(
    '| Profile | Evaluation | Captures | apis | graphics | performance | Partial A (measured areas) | A(p, e) | Checks (failed) |',
  );
  out.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of scored) {
    for (const e of r.evaluations) {
      const a = (id: string) => e.areas.find((x) => x.area === id);
      const cell = (id: string) => {
        const x = a(id);
        return x?.measured ? `${pct(x.score)} (${x.passed}/${x.checks})` : 'not measured';
      };
      out.push(
        `| ${r.profile.id} | ${e.id} | ${e.captures.length} (${[...new Set(e.captures.map((c) => `${c.browser} ${c.browserVersion}`))].join(', ')}) | ${cell('apis')} | ${cell('graphics')} | ${cell('performance')} | ${num(e.partialScore)} | ${e.score === null ? 'null (incomplete)' : num(e.score)} | ${e.totals.checks} (${e.totals.failed}) |`,
      );
    }
  }
  const failing = new Map<string, Set<string>>();
  for (const r of scored)
    for (const e of r.evaluations)
      for (const f of e.failures) {
        const k = `${e.id}: ${f.layer} ${f.id.split('#')[1] ?? f.id} (${f.status})`;
        const set = failing.get(k) ?? new Set<string>();
        set.add(r.profile.id);
        failing.set(k, set);
      }
  if (failing.size) {
    out.push('');
    out.push(
      'Failing fields (number of profiles). `mismatch`: a different value; `lower`: the capture shows a value below the expected one, which fails the check (ADR 8); `missing`: the capture has no value.',
    );
    out.push('');
    for (const [k, v] of [...failing].sort()) out.push(`- ${k} (${v.size})`);
  }
  const notUsed = new Map<string, Map<string, number>>();
  for (const r of reports)
    for (const n of r.notUsed) {
      const m = notUsed.get(n.captureId) ?? new Map<string, number>();
      m.set(n.reason, (m.get(n.reason) ?? 0) + 1);
      notUsed.set(n.captureId, m);
    }
  if (notUsed.size) {
    out.push('');
    out.push('Captures not used, with the reason and the number of profiles it applies to:');
    out.push('');
    for (const [id, reasons] of [...notUsed].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
      out.push(`- ${id}: ${[...reasons].map(([r, n]) => `${r} (${n})`).join('; ')}`);
  }
  out.push('');
  out.push('## No evidence');
  out.push('');
  out.push('These profiles are not scored: there is no real-hardware capture for them.');
  out.push('');
  out.push('| Profile | GPU | Reason |');
  out.push('|---|---|---|');
  for (const r of none) {
    out.push(`| ${r.profile.id} | ${r.profile.gpu?.name ?? r.profile.gpu?.ref ?? 'none'} | ${r.reason ?? ''} |`);
  }
  out.push('');
  out.push('## Files');
  out.push('');
  out.push(
    'One JSON file per profile: each evaluation with its captures, area scores, Wilson intervals, the GPU per-layer sub-scores and support levels, the fields left out (inferred, informational, not comparable) and every failing check with both values.',
  );
  out.push('');
  return out.join('\n');
}
