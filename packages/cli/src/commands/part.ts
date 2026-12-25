/**
 * `devicelab part show|where-used <ref>` (plans/03 section 2 "Usage").
 */
import { resolveProfile } from '@devicelab/profiles';
import { type PartFile, REF_SECTIONS } from '@devicelab/schema';
import { UsageError } from '../context.js';
import { Collapsed, flatten, fmtLeaf, getPath, table } from '../format.js';
import { type Command, intFlag, str, unknownId } from './shared.js';

type ProvenanceMap = NonNullable<PartFile['provenance']>;
type ProvenanceValue = ProvenanceMap[string];

/** The part provenance entry that applies at a `data.…` path: exact, or the nearest ancestor's. */
function entryAt(map: ProvenanceMap | undefined, path: string): ProvenanceValue | undefined {
  let best: { depth: number; entry: ProvenanceValue } | undefined;
  for (const [key, entry] of Object.entries(map ?? {})) {
    if ((path === key || path.startsWith(`${key}.`)) && (!best || key.length > best.depth)) {
      best = { depth: key.length, entry };
    }
  }
  return best?.entry;
}

function labelOf(entry: ProvenanceValue | undefined): string {
  if (!entry) return '';
  if ('provenance' in entry) return `${entry.provenance} ${entry.confidence.score}`;
  return 'record' in entry && typeof entry.record === 'string' ? entry.record : '';
}

/** For a collapsed subtree without its own entry: the weakest label among the entries under it. */
function subtreeLabel(map: ProvenanceMap | undefined, path: string): string {
  const below = Object.entries(map ?? {})
    .filter(([k]) => k.startsWith(`${path}.`))
    .map(([, e]) => ('provenance' in e ? e.provenance : undefined));
  const weakest = (['inferred', 'public', 'measured'] as const).find((l) => below.includes(l));
  return weakest ? `${weakest} (weakest of ${below.length})` : '';
}

function labelCounts(map: ProvenanceMap | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of Object.values(map ?? {})) {
    const k = 'provenance' in e ? e.provenance : 'unlabelled';
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

async function loadPart(ctx: Parameters<Command['run']>[0], ref: string) {
  const repository = await ctx.repository();
  if (!repository.listParts().includes(ref)) throw unknownId('part', ref, repository.listParts());
  return { repository, loaded: await repository.getPart(ref) };
}

// ---------------------------------------------------------------------------------------------------------------

export const partShow: Command = {
  name: 'part show',
  summary: 'Print a part with the provenance of each value',
  usage: 'devicelab part show <kind/id> [--only <path>] [--depth <n>] [--json]',
  args: [1, 1],
  options: { only: { type: 'string' }, depth: { type: 'string' } },
  async run(ctx, [ref = ''], values) {
    const { loaded } = await loadPart(ctx, ref);
    const part = loaded.part;
    if (ctx.flags.json) {
      ctx.json({ ref: loaded.ref, file: loaded.file ?? null, part });
      return 0;
    }
    const only = str(values.only);
    const depth = intFlag(values.depth, 'depth', 1);
    const root = only === undefined ? part.data : getPath(part.data, only);
    if (only !== undefined && root === undefined) throw new UsageError(`part ${ref} has no data at ${only}`);
    const leaves = flatten(root, {
      ...(only === undefined ? {} : { prefix: only }),
      ...(depth !== undefined ? { maxDepth: depth } : only === undefined ? { maxDepth: 2 } : {}),
    });
    const meta = (part.meta ?? {}) as Record<string, unknown>;
    const counts = labelCounts(part.provenance);
    const head: string[][] = [];
    if (typeof meta.name === 'string') head.push(['name', meta.name]);
    if (typeof meta.status === 'string') head.push(['status', meta.status]);
    if (typeof meta.label === 'string') head.push(['label', meta.label]);
    head.push([
      'provenance',
      `${Object.entries(counts)
        .map(([k, n]) => `${n} ${k}`)
        .join(' · ')} (${Object.keys(part.provenance ?? {}).length} entries)`,
    ]);
    if (Array.isArray(meta.attribution)) head.push(['attribution', meta.attribution.join('; ')]);
    const rows = leaves.map(([p, v]) => [
      p,
      fmtLeaf(v, 70),
      labelOf(entryAt(part.provenance, `data.${p}`)) || subtreeLabel(part.provenance, `data.${p}`),
    ]);
    ctx.out(
      [
        `${loaded.ref}  v${part.version}${loaded.file ? `  ${loaded.file}` : ''}`,
        table(head),
        'data:',
        table(rows),
      ].join('\n'),
    );
    if (leaves.some(([, v]) => v instanceof Collapsed))
      ctx.info('(objects shown as {N keys}: use --only <path> or --depth <n>)');
    return 0;
  },
};

// ---------------------------------------------------------------------------------------------------------------

/** Profile paths that name parts by plain string (mirrors @devicelab/profiles' resolver). */
const STRING_REF_PATHS = [
  'gpu.secondary',
  'devices.cameras',
  'devices.microphones',
  'devices.speakers',
  'devices.gamepads',
  'devices.bluetooth',
  'devices.xr',
];

interface ProfileUse {
  profile: string;
  file: string | null;
  at: string[];
  via: 'direct' | 'extends';
}

interface MatrixUse {
  matrix: string;
  at: string[];
}

export const partWhereUsed: Command = {
  name: 'part where-used',
  summary: 'List every profile and matrix that uses a part',
  usage: 'devicelab part where-used <kind/id> [--json]',
  args: [1, 1],
  options: {},
  async run(ctx, [ref = '']) {
    const { repository } = await loadPart(ctx, ref);
    const profiles: ProfileUse[] = [];
    for (const id of repository.listProfiles()) {
      const lp = await repository.getProfile(id);
      const raw = lp.profile as Record<string, unknown>;
      const direct: string[] = [];
      for (const section of REF_SECTIONS) {
        const v = raw[section] as { ref?: unknown } | null | undefined;
        if (v && typeof v === 'object' && v.ref === ref) direct.push(`${section}.ref`);
      }
      for (const p of STRING_REF_PATHS) {
        const v = getPath(raw, p);
        if (v === ref || (Array.isArray(v) && v.includes(ref))) direct.push(p);
      }
      if (direct.length) {
        profiles.push({ profile: id, file: lp.file ?? null, at: direct, via: 'direct' });
        continue;
      }
      // Inherited through extends: the resolved part list says where the part ends up.
      const res = await resolveProfile(id, { repository, check: false });
      const used = res.resolved.parts.filter((p) => p.ref === ref).map((p) => p.usedAt);
      if (used.length) profiles.push({ profile: id, file: lp.file ?? null, at: used, via: 'extends' });
    }
    const matrices: MatrixUse[] = [];
    for (const name of repository.listMatrices()) {
      const { matrix } = await repository.getMatrix(name);
      const at: string[] = [];
      for (const [axis, vals] of Object.entries(matrix.axes)) if (vals.includes(ref)) at.push(`axis ${axis}`);
      (matrix.include ?? []).forEach((entry, i) => {
        for (const [k, v] of Object.entries(entry)) if (v === ref) at.push(`include[${i}] ${k}`);
      });
      if (profiles.some((p) => p.profile === matrix.base)) at.push(`base profile ${matrix.base}`);
      if (at.length) matrices.push({ matrix: name, at });
    }

    if (ctx.flags.json) {
      ctx.json({ ref, profiles, matrices });
      return 0;
    }
    const lines = [`${ref} is used by`];
    lines.push(profiles.length ? 'profiles:' : 'profiles: none');
    if (profiles.length) lines.push(table(profiles.map((p) => [p.profile, p.at.join(', '), `(${p.via})`])));
    lines.push(matrices.length ? 'matrices:' : 'matrices: none');
    if (matrices.length) lines.push(table(matrices.map((m) => [m.matrix, m.at.join(', ')])));
    ctx.out(lines.join('\n'));
    return 0;
  },
};
