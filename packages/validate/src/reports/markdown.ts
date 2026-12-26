/**
 * Markdown summaries of the parity and accuracy reports (reports/parity/README.md, reports/accuracy/README.md).
 * Everything here is derived from the JSON reports; nothing machine-specific is added.
 */
import type { AccuracyProfileReport } from './accuracy.js';
import type { EngineParityReport } from './parity.js';

const pct = (x: number | null | undefined) =>
  x === null || x === undefined ? 'not measured' : `${(100 * x).toFixed(1)}%`;
const num = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : x.toFixed(2));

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
    '- **Full-mode stability** (ADR 6 §1): a check whose full-mode value differs between the two full-mode runs is excluded and listed.',
  );
  out.push('');
  out.push(
    'Not measured (score null, not 0 or 100): platform surface, CSS and layout, rendering, events and timing, networking and storage, media and devices. P(p) therefore stays null for every profile; the partial score is an indicator over the two measured areas only and is never the published score. No parity-bar condition can be evaluated: each is listed as "not measured" with the missing input.',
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
  for (const run of runs) {
    out.push('');
    out.push(`## ${run.label}`);
    out.push('');
    out.push(run.description);
    out.push('');
    out.push(
      '| Profile | Profile values | Report parity | Partial P (2 of 8 areas) | P(p) | Checks (failed) | Excluded | Parity bar |',
    );
    out.push('|---|---|---|---|---|---|---|---|');
    for (const r of run.reports) {
      const a = (id: string) => r.areas.find((x) => x.area === id);
      const pv = a('profile-values');
      const dx = a('developer-experience');
      out.push(
        `| ${r.profile.id} | ${pct(pv?.score)} (${pv?.passed ?? 0}/${pv?.checks ?? 0}, coverage ${pct(pv?.coverage)}) | ${pct(dx?.score)} (${dx?.passed ?? 0}/${dx?.checks ?? 0}) | ${num(r.partialScore)} | ${r.score === null ? 'null (incomplete)' : num(r.score)} | ${r.totals.checks} (${r.totals.failed}) | ${r.totals.excluded} | ${r.bar.met}/${r.bar.total} met, ${r.bar.conditions.filter((c) => c.met === null).length} not measured |`,
      );
    }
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
    'One JSON file per profile under each run directory: area scores, coverage, Wilson intervals, the parity-bar conditions with the reason each is not measured, every check with both values, and the exclusions.',
  );
  out.push('');
  return out.join('\n');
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
  out.push(
    'Not measured (score null): layout, text, network and consistency. A(p, e) therefore stays null (incomplete) for every profile; the partial score covers `apis`, `graphics` and, where a reference measurement gates it, `performance`, and is an indicator only. The host card is the card the profiles present, so none of this shows that devicelab can make one card look like another.',
  );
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
