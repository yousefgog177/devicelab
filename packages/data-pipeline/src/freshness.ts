/**
 * Step 8 (freshness): which registered sources are due for a re-check (plans/03 section 5: monthly; browser sources
 * on release day). Probe and device sources are never due by date: only a new run refreshes them, so they are
 * reported as `run-needed` when they were never run.
 */
import { compareStrings } from './json.js';
import { type RefreshCadence, SOURCE_REGISTRY, type SourceDefinition } from './registry.js';

/** Days between re-checks per cadence; null means not date-driven. Browser releases ship every four weeks. */
export const CADENCE_DAYS: Readonly<Record<RefreshCadence, number | null>> = {
  'browser-release': 28,
  'os-release': 182,
  monthly: 31,
  'per-probe-run': null,
  'per-device': null,
  'on-demand': null,
};

export type FreshnessState = 'fresh' | 'due' | 'never-retrieved' | 'run-needed' | 'not-date-driven';

export interface FreshnessItem {
  id: string;
  name: string;
  refresh: RefreshCadence;
  retrieved: string | null;
  /** Date the next re-check is due, when the cadence is date-driven and the source was read. */
  nextDue: string | null;
  state: FreshnessState;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Freshness of every source on `asOf` (YYYY-MM-DD), sorted with due items first, then by id. */
export function freshnessReport(
  asOf: string,
  registry: readonly SourceDefinition[] = SOURCE_REGISTRY,
): FreshnessItem[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error(`asOf "${asOf}" is not YYYY-MM-DD`);
  const items = registry.map((s): FreshnessItem => {
    const days = CADENCE_DAYS[s.refresh];
    let state: FreshnessState;
    let nextDue: string | null = null;
    if (days === null) {
      state =
        s.retrieved === null && (s.refresh === 'per-probe-run' || s.refresh === 'per-device')
          ? 'run-needed'
          : 'not-date-driven';
    } else if (s.retrieved === null) {
      state = 'never-retrieved';
    } else {
      nextDue = addDays(s.retrieved, days);
      state = compareStrings(asOf, nextDue) >= 0 ? 'due' : 'fresh';
    }
    return { id: s.id, name: s.name, refresh: s.refresh, retrieved: s.retrieved, nextDue, state };
  });
  const rank: Record<FreshnessState, number> = {
    due: 0,
    'never-retrieved': 1,
    'run-needed': 2,
    fresh: 3,
    'not-date-driven': 4,
  };
  return items.sort((a, b) => rank[a.state] - rank[b.state] || compareStrings(a.id, b.id));
}
