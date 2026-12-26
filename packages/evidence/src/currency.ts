/**
 * The current-versus-stale rule (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md section 4;
 * plans/08-validation.md "Expected behaviour"): evidence is current when it was produced with the same profile hash,
 * the same engine configuration and the same component versions as the session. Evidence that differs in any of the
 * three is stale.
 *
 * A record without a profile hash can never be shown to be current, so it is stale. Engine configuration and
 * component versions are compared as whole objects (canonical JSON): an added, removed or changed member makes the
 * record stale. A missing `components` map on a record counts as empty.
 */
import type { EvidenceRecord } from '@devicelab/schema';
import { canonicalJson, sameCanonical } from './canonical.js';

/** What the session ran with: the lookup key of plans/08 "How a report entry gets its status", minus the subject. */
export interface EvidenceKey {
  /** Profile id. Lets an edit of the same profile (a new hash) read as stale evidence instead of unrelated evidence. */
  profile?: string;
  /** Hash of the fully resolved profile. */
  profileHash: string;
  /** Browser name, version and executable hash, or the lite realm, GPU backend and transport (ADR 0010 section 4). */
  engineConfig: Readonly<Record<string, unknown>>;
  /** Component name -> version. */
  components: Readonly<Record<string, string>>;
}

/** The parts of the key whose change makes a record stale. */
export type StaleField = 'profileHash' | 'engineConfig' | 'components';

export interface Staleness {
  /** Empty when the record is current. */
  fields: StaleField[];
  /** One line per difference, such as `engineConfig.version: "134.0" -> "135.0"`. */
  differences: string[];
}

type KeyedRecord = Pick<EvidenceRecord, 'profileHash' | 'engineConfig' | 'components'>;

/** Which parts of the key differ between a record and the session, with a line per difference. */
export function staleness(record: KeyedRecord, key: EvidenceKey): Staleness {
  const fields: StaleField[] = [];
  const differences: string[] = [];
  if (record.profileHash === undefined || record.profileHash !== key.profileHash) {
    fields.push('profileHash');
    differences.push(`profileHash: ${show(record.profileHash)} -> ${show(key.profileHash)}`);
  }
  const engine = memberDifferences('engineConfig', record.engineConfig, key.engineConfig);
  if (engine.length) {
    fields.push('engineConfig');
    differences.push(...engine);
  }
  const components = memberDifferences('components', record.components ?? {}, key.components);
  if (components.length) {
    fields.push('components');
    differences.push(...components);
  }
  return { fields, differences };
}

/** ADR 0010 section 4: same profile hash, engine configuration and component versions. */
export function isCurrent(record: KeyedRecord, key: EvidenceKey): boolean {
  return staleness(record, key).fields.length === 0;
}

const FIELD_WORDS: Record<StaleField, string> = {
  profileHash: 'profile hash',
  engineConfig: 'engine configuration',
  components: 'component versions',
};

/** "a different profile hash and engine configuration". */
export function describeStaleFields(fields: readonly StaleField[]): string {
  const words = fields.map((f) => FIELD_WORDS[f]);
  if (words.length <= 1) return `a different ${words[0] ?? 'key'}`;
  return `a different ${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

function memberDifferences(
  prefix: string,
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): string[] {
  const out: string[] = [];
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (!sameCanonical(a[k], b[k])) out.push(`${prefix}.${k}: ${show(a[k])} -> ${show(b[k])}`);
  }
  return out;
}

const show = (v: unknown) => (v === undefined ? 'absent' : canonicalJson(v));
