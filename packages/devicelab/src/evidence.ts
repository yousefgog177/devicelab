/**
 * The evidence store in `launch()` (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md section 4;
 * @devicelab/evidence). Opt-in through the configuration's `evidence` keys (`evidence: { store: true | <dir>,
 * reuse }`, `DEVICELAB_EVIDENCE_STORE`, `--evidence-store <dir>`); off by default, and then nothing here runs.
 *
 * Every report a session builds (full or lite; after the read-back, and after each `env.capture()`) goes through
 * `applyEvidenceStore()`:
 *   1. with `reuse` (default true), `applyStoredEvidence()` reads the store: a planned-`exact` entry the session could
 *      not verify becomes `exact` from current stored evidence (same profile hash, engine configuration and component
 *      versions), or `approximate` / `readback-mismatch` when that evidence disagrees, or `approximate` /
 *      `stale-evidence` when the only stored evidence is stale (an edited profile, another browser build). The stored
 *      records it cites are added to the report's `evidence`, so the report stays self-contained;
 *   2. `persistSessionEvidence()` writes the session's own records (`ev_session_<n>` from the read-back,
 *      `ev_capture_<n>` from GPU captures) under their content ids (`ev_<sha256>`), and the entries and capture
 *      summaries cite the stored ids from then on. Performance-executor records (`ev_perf_*`) are not stored: they
 *      describe the job object of one browser process, not the profile in a browser build;
 *   3. the report gets `storedEvidence`: the store, the key, and which entries used stored evidence.
 *
 * Store errors (an unreadable directory, a corrupt record) do not fail the session: the report keeps its own
 * evidence and `storedEvidence.error` and a warning say what went wrong.
 */
import {
  applyStoredEvidence,
  canonicalJson,
  type EvidenceChange,
  type EvidenceKey,
  EvidenceStore,
  persistSessionEvidence,
} from '@devicelab/evidence';
import type { LiteEngineInfo } from '@devicelab/lite';
import type { Resolution } from '@devicelab/profiles';
import { countStatuses, type EvidenceRecord } from '@devicelab/schema';
import type { ResolvedConfig } from './config.js';
import { profileHash } from './profile-ref.js';
import type { AppliedReportDocument } from './report.js';
import { DEVICELAB_VERSION } from './version.js';

/** What the report says about the evidence store (`AppliedReportDocument.storedEvidence`). */
export interface StoredEvidenceSummary {
  /** The store directory. */
  dir: string;
  /** Whether stored evidence was applied to the entries (`evidence.reuse`). */
  reuse: boolean;
  /** What the session ran with: stored records are current when they match it. */
  key: EvidenceKey;
  /** Every entry whose status or reason came from the store, with the stored ids it now cites. */
  changes: EvidenceChange[];
  /** Entries that are `exact` from current stored evidence. */
  reused: string[];
  /** Entries whose only stored evidence is stale (`approximate` / `stale-evidence`). */
  stale: string[];
  /** Entries lowered by current stored evidence that disagrees (`approximate` / `readback-mismatch`). */
  mismatched: string[];
  /** The session's own records written to the store: session id -> stored id. */
  persisted: Record<string, string>;
  /** Set when the store could not be read or written; the report then keeps the session's own evidence. */
  error?: string;
}

/** The store settings of a session, from the resolved configuration; undefined when the store is off. */
export interface EvidenceSettings {
  dir: string;
  reuse: boolean;
}

export function evidenceSettings(config: ResolvedConfig): EvidenceSettings | undefined {
  const { store, reuse } = config.values.evidence;
  return store === false ? undefined : { dir: store, reuse };
}

const SESSION_RECORD = /^ev_(session|capture)_\d+$/;

/**
 * The key of a full-engine session: the engine configuration its read-back records carry (browser name, version,
 * product and executable, @devicelab/full lifecycle), and devicelab's version as the component version.
 */
export function fullEvidenceKey(
  resolution: Resolution,
  doc: AppliedReportDocument,
  executablePath: string | undefined,
): EvidenceKey {
  const own = doc.evidence.find((r) => r.id.startsWith('ev_session_'));
  const engineConfig = own?.engineConfig ?? {
    browser: doc.engine.browser.name,
    version: doc.engine.browser.version,
    product: doc.engine.browser.product,
    executable: executablePath,
  };
  return {
    profile: resolution.id,
    profileHash: profileHash(resolution),
    engineConfig: { ...engineConfig },
    components: { devicelab: DEVICELAB_VERSION },
  };
}

/**
 * The key of a lite session: the realm, DOM, GPU tier and transport, and the jsdom, Node and V8 versions, as
 * @devicelab/lite's read-back records carry them.
 */
export function liteEvidenceKey(
  resolution: Resolution,
  doc: AppliedReportDocument,
  liteEngine: LiteEngineInfo,
): EvidenceKey {
  const own = doc.evidence.find((r) => r.id.startsWith('ev_session_'));
  return {
    profile: resolution.id,
    profileHash: profileHash(resolution),
    engineConfig: {
      ...(own?.engineConfig ?? {
        engine: 'lite',
        realm: liteEngine.realm.id,
        v8: liteEngine.realm.version,
        dom: `${liteEngine.dom.name}@${liteEngine.dom.version}`,
        gpu: liteEngine.gpu.tier,
        transport: liteEngine.transport,
      }),
    },
    components: {
      ...(own?.components ?? {
        jsdom: liteEngine.dom.version,
        node: liteEngine.realm.node,
        v8: liteEngine.realm.version,
      }),
    },
  };
}

/**
 * One environment's view of the store. Records without a timestamp (a capture whose kit gave none) get the time they
 * were first persisted, so building the report again stores nothing new.
 */
export class SessionEvidence {
  readonly store: EvidenceStore;
  readonly #firstSeen = new Map<string, string>();

  constructor(readonly settings: EvidenceSettings) {
    this.store = new EvidenceStore({ dir: settings.dir });
  }

  /** Applies stored evidence to the report and persists the session's records (see the module header). */
  apply(doc: AppliedReportDocument, key: EvidenceKey): void {
    const summary: StoredEvidenceSummary = {
      dir: this.settings.dir,
      reuse: this.settings.reuse,
      key,
      changes: [],
      reused: [],
      stale: [],
      mismatched: [],
      persisted: {},
    };
    try {
      if (this.settings.reuse) {
        const applied = applyStoredEvidence(doc.entries, this.store, key);
        doc.entries = applied.entries;
        const known = new Set(doc.evidence.map((r) => r.id));
        for (const r of applied.evidence) if (!known.has(r.id)) doc.evidence.push(r);
        summary.changes = applied.changes;
        for (const c of applied.changes) {
          if (c.to.status === 'exact') summary.reused.push(c.field);
          else if (c.to.reason?.code === 'stale-evidence') summary.stale.push(c.field);
          else if (c.to.reason?.code === 'readback-mismatch') summary.mismatched.push(c.field);
        }
      }
      const own = doc.evidence.filter((r) => SESSION_RECORD.test(r.id)).map((r) => this.#timed(r));
      const persisted = persistSessionEvidence(this.store, { entries: doc.entries, evidence: own }, key);
      doc.entries = persisted.entries;
      const stored = new Map(persisted.evidence.map((r, i) => [own[i]?.id ?? r.id, r]));
      doc.evidence = dedupe(doc.evidence.map((r) => stored.get(r.id) ?? r));
      summary.persisted = Object.fromEntries(persisted.ids);
      const rename = (id: string) => persisted.ids.get(id) ?? id;
      for (const c of doc.captures ?? []) {
        c.evidence = c.evidence.map(rename);
        for (const e of c.entries) if (e.evidence !== undefined) e.evidence = rename(e.evidence);
      }
    } catch (e) {
      summary.error = (e as Error).message;
      doc.warnings.push(`evidence store ${this.settings.dir}: ${summary.error}`);
    }
    doc.summary = countStatuses(doc.entries);
    doc.storedEvidence = summary;
    doc.notes.push(storeNote(summary));
  }

  #timed(r: EvidenceRecord): EvidenceRecord {
    if (r.at !== undefined) return r;
    const k = canonicalJson(r);
    let at = this.#firstSeen.get(k);
    if (at === undefined) {
      at = new Date().toISOString();
      this.#firstSeen.set(k, at);
    }
    return { ...r, at };
  }
}

function dedupe(records: EvidenceRecord[]): EvidenceRecord[] {
  const seen = new Set<string>();
  return records.filter((r) => !seen.has(r.id) && seen.add(r.id));
}

function storeNote(s: StoredEvidenceSummary): string {
  const persisted = Object.keys(s.persisted).length;
  const parts = [`evidence store ${s.dir}: ${persisted} session record(s) stored under content ids`];
  if (s.reuse) {
    parts.push(
      `${s.reused.length} entr${s.reused.length === 1 ? 'y' : 'ies'} exact from current stored evidence, ${s.stale.length} with only stale stored evidence (stale-evidence), ${s.mismatched.length} lowered by stored evidence`,
    );
  } else {
    parts.push('stored evidence not applied (evidence.reuse is false)');
  }
  return `${parts.join('; ')} (ADR 0010 section 4)`;
}
