/**
 * Read-back of the identity tier's GPU values (ADR 0008 section 5, ADR 0010): the same reads run in the page's main
 * world, where the @devicelab/graphics GPU values script is installed (what the page sees), and in devicelab's
 * isolated world, which has its own prototypes and so the browser's own values (the host ceiling). Each read-back
 * field then gets one evidence record and a status:
 * - the page reads the profile value: the planned status stays (`reported` for a value only the script sets; a
 *   planned `exact` browser value becomes `exact`);
 * - the page reads the profile value clamped to the browser's lower one: `approximate`, `host-limited`, with the
 *   requested value, the ceiling and what the page reads (never silent, ADR 0008 section 5);
 * - anything else: `approximate`, `readback-mismatch`.
 * Video capability answers (`gpu.video.decodingInfo`, ...) are read the same way: the page's answers come from the
 * script's wrapped MediaCapabilities / WebCodecs entry points, the isolated world's from the browser itself; an
 * answer the browser does not back (lowered from true to false) is `host-limited`, naming the configurations.
 */

import {
  classifyGpuReadback,
  type GpuReadbackValues,
  gpuReadbackExpression,
  gpuReadbackValue,
  mediaApiOf,
  mediaLoweredKeys,
} from '@devicelab/graphics';
import type { CdpProbeWorld, CdpConnection as InstrumentedConnection } from '@devicelab/instrumentation';
import type { EvidenceRecord } from '@devicelab/schema';
import { type ReportEntry, setStatus } from '../report.js';
import type { LaunchPlan } from '../types.js';

type ProbeSession = NonNullable<ReturnType<InstrumentedConnection['session']>>;

export interface GpuReadback {
  page?: GpuReadbackValues;
  host?: GpuReadbackValues;
  warnings: string[];
}

/** Reads the overlay's fields in the main world and in the isolated world of the page's main frame. */
export async function readGpuValues(
  session: ProbeSession,
  world: CdpProbeWorld,
  frameId: string,
  overlay: NonNullable<LaunchPlan['gpu']['overlay']>,
): Promise<GpuReadback> {
  const expression = `/*devicelab:gpu*/${gpuReadbackExpression(overlay.readback, overlay.sampleFormats, overlay.mediaKeys)}`;
  const warnings: string[] = [];
  const out: GpuReadback = { warnings };
  try {
    const r = (await session.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as { result?: { value?: GpuReadbackValues }; exceptionDetails?: { text: string } };
    if (r.exceptionDetails) warnings.push(`GPU read-back in the page failed: ${r.exceptionDetails.text}`);
    else if (r.result?.value) out.page = r.result.value;
  } catch (e) {
    warnings.push(`GPU read-back in the page failed: ${(e as Error).message}`);
  }
  try {
    const r = await world.evaluate(frameId, expression);
    if (r.ok) out.host = r.value as GpuReadbackValues;
    else warnings.push(`GPU read-back of the browser's own values failed: ${r.error}`);
  } catch (e) {
    warnings.push(`GPU read-back of the browser's own values failed: ${(e as Error).message}`);
  }
  for (const [where, v] of [
    ['page', out.page],
    ['isolated world', out.host],
  ] as const) {
    for (const err of v?.errors ?? []) warnings.push(`GPU read-back (${where}): ${err}`);
  }
  return out;
}

const show = (v: unknown) => {
  const s = JSON.stringify(v);
  return s && s.length > 300 ? `${s.slice(0, 297)}...` : s;
};

/**
 * Turns a GPU read-back into evidence and statuses. `record` writes one evidence record, `cite` attaches it to the
 * entry (the session's own helpers).
 */
export function applyGpuReadback(
  entries: Record<string, ReportEntry>,
  overlay: NonNullable<LaunchPlan['gpu']['overlay']>,
  rb: GpuReadback,
  record: (subject: string, realm: string, expected: unknown, observed: unknown, match: boolean) => EvidenceRecord,
  cite: (e: ReportEntry, r: EvidenceRecord) => void,
): void {
  if (!rb.page) return;
  const fromScript = new Set(overlay.fields);
  for (const field of overlay.readback) {
    const e = entries[field];
    if (!e || e.status === 'unsupported') continue;
    const page = gpuReadbackValue(rb.page, field, e.requested);
    if (page === undefined) continue;
    const host = gpuReadbackValue(rb.host, field, e.requested);
    const v = classifyGpuReadback(field, e.requested, page, host);
    const r = record(field, 'window', e.requested, page, v.kind === 'match');
    cite(e, r);
    e.observed = page;
    if (v.kind === 'match') {
      if (e.expected === 'exact') setStatus(e, 'exact');
      continue;
    }
    if (v.kind === 'host-limited') {
      e.applied = page;
      e.deviation = `the page reads ${show(page)}; the profile has ${show(e.requested)} and the browser reports ${show(host)}`;
      const media = mediaApiOf(field) !== undefined;
      setStatus(e, 'approximate', {
        code: 'host-limited',
        detail: media
          ? `the browser itself does not back ${mediaLoweredKeys(e.requested, page).join(', ')}: the GPU values script only lowers its answers (lower-only, ADR 0008 section 2)`
          : v.kept
            ? "execution property: the browser's own value stays (ADR 0008 section 2)"
            : fromScript.has(field)
              ? 'the host GPU does not reach the profile value: the GPU values script reports the host value (clamp-only, ADR 0008 section 2)'
              : 'the browser reports the host GPU value, below the profile value',
      });
      continue;
    }
    e.deviation = `the page reads ${show(page)}, expected ${show(v.expected)} (profile ${show(e.requested)}, browser ${show(host)})`;
    setStatus(e, 'approximate', { code: 'readback-mismatch' });
  }
}
