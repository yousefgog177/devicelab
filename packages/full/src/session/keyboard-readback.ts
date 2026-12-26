/**
 * Read-back of `input.keyboardLayout` (plans/12 §5, ADR 0010): `navigator.keyboard.getLayoutMap()` is read in the
 * page's main world, where the layout-map script answers (what a page sees), and in devicelab's isolated world,
 * which has its own prototypes and so the browser's own answer (the host OS user's layout). The entry keeps its
 * planned status (`reported`, or `approximate` when the tables are another OS's) when the page reads the planned map,
 * and becomes `approximate` / `readback-mismatch` with the differing keys otherwise. Read on devicelab's https probe
 * origin: the Keyboard API needs a secure context.
 */
import type { CdpProbeWorld, CdpConnection as InstrumentedConnection } from '@devicelab/instrumentation';
import type { EvidenceRecord } from '@devicelab/schema';
import { type ReportEntry, setStatus } from '../report.js';
import type { KeyboardPlan } from '../types.js';

type ProbeSession = NonNullable<ReturnType<InstrumentedConnection['session']>>;

export const KEYBOARD_READBACK_EXPRESSION = `/*devicelab:keyboard*/(async () => {
  if (!navigator.keyboard || typeof navigator.keyboard.getLayoutMap !== 'function') return { origin: location.origin, error: 'no navigator.keyboard.getLayoutMap' };
  try {
    const map = await navigator.keyboard.getLayoutMap();
    const out = {};
    for (const [code, key] of map) out[code] = key;
    return { origin: location.origin, map: out, size: map.size, get: map.get('KeyA') ?? null };
  } catch (e) {
    return { origin: location.origin, error: String(e && e.name ? e.name + ': ' + e.message : e) };
  }
})()`;

export interface KeyboardReadbackValues {
  origin?: string;
  map?: Record<string, string>;
  size?: number;
  get?: string | null;
  error?: string;
}

export interface KeyboardReadback {
  page?: KeyboardReadbackValues;
  host?: KeyboardReadbackValues;
  warnings: string[];
}

/** Reads the layout map in the main world and in the isolated world of the page's main frame. */
export async function readKeyboardLayout(
  session: ProbeSession,
  world: CdpProbeWorld,
  frameId: string,
): Promise<KeyboardReadback> {
  const warnings: string[] = [];
  const out: KeyboardReadback = { warnings };
  try {
    const r = (await session.send('Runtime.evaluate', {
      expression: KEYBOARD_READBACK_EXPRESSION,
      returnByValue: true,
      awaitPromise: true,
    })) as { result?: { value?: KeyboardReadbackValues }; exceptionDetails?: { text: string } };
    if (r.exceptionDetails) warnings.push(`keyboard read-back in the page failed: ${r.exceptionDetails.text}`);
    else if (r.result?.value) out.page = r.result.value;
  } catch (e) {
    warnings.push(`keyboard read-back in the page failed: ${(e as Error).message}`);
  }
  try {
    const r = await world.evaluate(frameId, KEYBOARD_READBACK_EXPRESSION);
    if (r.ok) out.host = r.value as KeyboardReadbackValues;
    else warnings.push(`keyboard read-back of the browser's own layout map failed: ${r.error}`);
  } catch (e) {
    warnings.push(`keyboard read-back of the browser's own layout map failed: ${(e as Error).message}`);
  }
  if (out.page?.error) warnings.push(`keyboard read-back in the page: ${out.page.error}`);
  return out;
}

/** The keys whose values differ between two maps (`code: page vs expected`). */
export function layoutMapDifferences(page: Record<string, string>, expected: Record<string, string>): string[] {
  const codes = [...new Set([...Object.keys(expected), ...Object.keys(page)])];
  return codes
    .filter((c) => page[c] !== expected[c])
    .map((c) => `${c}: ${JSON.stringify(page[c] ?? null)} (expected ${JSON.stringify(expected[c] ?? null)})`);
}

/** Turns the read-back into an evidence record and the entry's status. */
export function applyKeyboardReadback(
  entries: Record<string, ReportEntry>,
  keyboard: KeyboardPlan,
  rb: KeyboardReadback,
  record: (subject: string, realm: string, expected: unknown, observed: unknown, match: boolean) => EvidenceRecord,
  cite: (e: ReportEntry, r: EvidenceRecord) => void,
): void {
  const e = entries['input.keyboardLayout'];
  if (!e || e.status === 'unsupported' || !rb.page) return;
  const observed = rb.page.map ?? { error: rb.page.error ?? 'no layout map' };
  const diff = rb.page.map ? layoutMapDifferences(rb.page.map, keyboard.layoutMap) : [];
  const match = rb.page.map !== undefined && diff.length === 0;
  const r = record('input.keyboardLayout', 'window', keyboard.layoutMap, observed, match);
  cite(e, r);
  e.observed = { layoutMap: observed, ...(rb.host?.map ? { browserLayoutMap: rb.host.map } : {}) };
  if (match) return;
  e.deviation = rb.page.map
    ? `getLayoutMap() in the page differs from the ${keyboard.layoutMapFrom} map at ${diff.length} key(s): ${diff.slice(0, 8).join(', ')}${diff.length > 8 ? ', ...' : ''}`
    : `getLayoutMap() in the page failed: ${rb.page.error ?? 'no map'}`;
  setStatus(e, 'approximate', { code: 'readback-mismatch' });
}
