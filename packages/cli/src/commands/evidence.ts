/**
 * `devicelab evidence show <id>` and `devicelab evidence list` (docs/adr/0010 section 4, plans/09 "CLI"): read the
 * evidence store (@devicelab/evidence) that report entries cite by id.
 *
 * The store is `--evidence-store <dir>`, else the configuration's `evidence.store` (`DEVICELAB_EVIDENCE_STORE`,
 * `devicelab.config.*`), else the default `<cache root>/evidence` (`DEVICELAB_CACHE`, else `~/.cache/devicelab`).
 * Session ids (`ev_session_<n>`, `ev_capture_<n>`) are never stored: they live in the report that wrote them.
 */
import path from 'node:path';
import { defaultEvidenceDir, EvidenceStore, type StoredEvidence } from 'devicelab';
import { type CliContext, UsageError } from '../context.js';
import { plural, table } from '../format.js';
import { type Command, str } from './shared.js';

/** The store directory a command reads (see the module header). */
export async function evidenceDir(ctx: CliContext, flag: string | undefined): Promise<string> {
  if (flag !== undefined) return path.resolve(ctx.cwd, flag);
  const { store } = (await ctx.config()).values.evidence;
  return store === false ? defaultEvidenceDir(ctx.env) : store;
}

const SHOW_USAGE = 'devicelab evidence show <id> [--evidence-store <dir>] [--json]';
const LIST_USAGE =
  'devicelab evidence list [--profile <id>] [--subject <field>] [--kind <kind>] [--evidence-store <dir>] [--json]';

const show = (v: unknown) => JSON.stringify(v) ?? 'undefined';

function renderRecord(r: StoredEvidence, dir: string): string {
  const rows: string[][] = [
    ['id', r.id],
    ['kind', r.kind],
    ['subject', r.subject],
    ['profile', r.profile ?? '(not recorded)'],
    ['profile hash', r.profileHash],
    ['at', r.at],
    ['realms', r.realms.join(', ')],
    ['match', r.match ? 'yes' : 'no'],
    ['expected', show(r.expected)],
    ['observed', show(r.observed)],
    ...Object.entries(r.engineConfig).map(([k, v]) => [`engine ${k}`, typeof v === 'string' ? v : show(v)]),
    ...Object.entries(r.components).map(([k, v]) => [`component ${k}`, v]),
  ];
  return [`evidence record (store ${dir})`, table(rows)].join('\n');
}

export const evidenceShow: Command = {
  name: 'evidence show',
  summary: 'Print an evidence record a report entry cites (from the evidence store)',
  usage: SHOW_USAGE,
  args: [1, 1],
  options: { 'evidence-store': { type: 'string' } },
  async run(ctx, args, values) {
    const id = args[0] as string;
    const dir = await evidenceDir(ctx, str(values['evidence-store']));
    if (/^ev_(session|capture|perf)_/.test(id)) {
      throw new UsageError(
        `${id} is a session record: it is in the report that wrote it (report evidence array), not in the store; launch with an evidence store to keep records`,
        SHOW_USAGE,
      );
    }
    const record = new EvidenceStore({ dir }).get(id);
    if (!record) {
      throw new UsageError(
        `no evidence record ${id} in ${dir}${/^ev_[0-9a-f]{64}$/.test(id) ? '' : ' (stored ids are ev_ and 64 hex digits)'}`,
        SHOW_USAGE,
      );
    }
    if (ctx.flags.json) ctx.json(record);
    else ctx.out(renderRecord(record, dir));
    return 0;
  },
};

export const evidenceList: Command = {
  name: 'evidence list',
  summary: 'List the records in the evidence store, newest first (filter by profile, subject or kind)',
  usage: LIST_USAGE,
  args: [0, 0],
  options: {
    'evidence-store': { type: 'string' },
    profile: { type: 'string' },
    subject: { type: 'string' },
    kind: { type: 'string' },
  },
  async run(ctx, _args, values) {
    const dir = await evidenceDir(ctx, str(values['evidence-store']));
    const profile = str(values.profile);
    const subject = str(values.subject);
    const kind = str(values.kind);
    const kinds = ['probe', 'wpt', 'parity', 'netlab', 'real-device', 'contract'];
    if (kind !== undefined && !kinds.includes(kind))
      throw new UsageError(`--kind must be one of ${kinds.join(', ')}`, LIST_USAGE);
    const records = new EvidenceStore({ dir }).query({
      ...(profile === undefined ? {} : { profile }),
      ...(subject === undefined ? {} : { subject }),
      ...(kind === undefined ? {} : { kind: kind as StoredEvidence['kind'] }),
    });
    if (ctx.flags.json) {
      ctx.json({ store: dir, records });
      return 0;
    }
    const filters = [profile && `profile ${profile}`, subject && `subject ${subject}`, kind && `kind ${kind}`].filter(
      Boolean,
    );
    const lines = [
      `evidence store ${dir}: ${plural(records.length, 'record')}${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ];
    if (records.length) {
      lines.push(
        table([
          ['id', 'kind', 'subject', 'profile', 'match', 'at'],
          ...records.map((r) => [r.id, r.kind, r.subject, r.profile ?? '', r.match ? 'yes' : 'no', r.at]),
        ]),
      );
    }
    ctx.out(lines.join('\n'));
    return 0;
  },
};
