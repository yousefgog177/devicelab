/**
 * Cold-resolve benchmark (plans/03 section 7 "Performance": resolve one profile cold <= 50 ms, warm <= 5 ms).
 * Spawns fresh node processes and times resolveProfile on the example profiles; reports the median of N runs.
 *
 *   node scripts/bench-cold.ts [runs=10] [modes=total,phases]      after `pnpm --filter @devicelab/profiles build`
 *
 * BENCH_DIST=<path to an index.js> benchmarks another build of this package (for before/after comparisons).
 *
 * Each child run is a fresh process:
 *   total   import the package, then resolveProfile(id) with the default rules; then a second resolve in the same
 *           process (new repository, so files are read and validated again, but schemas and code are warm)
 *   phases  the steps of one resolve timed apart, with nothing warmed up first: module load (schema, rules,
 *           profiles), repository index, file reads, JSON.parse, profile and part validation, compose (merge, derive,
 *           final validation) and the first rules run
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const profilesDir = join(here, '..', '..', '..', 'profiles');
const distUrl = pathToFileURL(process.env.BENCH_DIST ?? join(here, '..', 'dist', 'index.js')).href;
const PROFILES = ['example-win11-edge-rtx5070ti-1440p', 'example-win11-edge-rtx5070ti-1440p-full'];

const now = () => performance.now();

async function childTotal(id: string): Promise<Record<string, number>> {
  const t0 = now();
  const mod = await import(distUrl);
  const t1 = now();
  const cpu = process.cpuUsage();
  await mod.resolveProfile(id, { repository: profilesDir });
  const t2 = now();
  const { user, system } = process.cpuUsage(cpu);
  await mod.resolveProfile(id, { repository: profilesDir });
  const t3 = now();
  return {
    'import @devicelab/profiles': t1 - t0,
    'resolve (cold)': t2 - t1,
    'resolve (cold), CPU time': (user + system) / 1000,
    'import + resolve': t2 - t0,
    'resolve again': t3 - t2,
  };
}

async function childPhases(id: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  let t = now();
  const lap = (k: string) => {
    const n = now();
    out[k] = n - t;
    t = n;
  };
  const schema = await import('@devicelab/schema');
  lap('module load: @devicelab/schema');
  const rules = await import('@devicelab/rules');
  lap('module load: @devicelab/rules');
  const mod = await import(distUrl);
  lap('module load: @devicelab/profiles');
  const repo = await mod.openRepository(profilesDir);
  lap('repository index');

  // The files the resolve touches: the extends chain and the parts its sections name.
  const texts = new Map<string, string>();
  const chain: string[] = [];
  for (let cur: string | undefined = id; cur !== undefined; ) {
    const text = readFileSync(join(profilesDir, 'composed', `${cur}.json`), 'utf8');
    texts.set(`profile:${cur}`, text);
    chain.push(cur);
    const ext = (JSON.parse(text) as { extends?: unknown }).extends;
    cur = typeof ext === 'string' ? ext : undefined;
  }
  const refs = new Set<string>();
  for (const pid of chain) {
    for (const v of Object.values(JSON.parse(texts.get(`profile:${pid}`) as string) as Record<string, unknown>)) {
      const ref = (v as { ref?: unknown } | null)?.ref;
      if (typeof ref === 'string') refs.add(ref);
    }
  }
  for (const ref of refs) {
    const [kind = '', pid = ''] = ref.split('/');
    texts.set(`part:${ref}`, readFileSync(join(profilesDir, 'parts', kind, `${pid}.json`), 'utf8'));
  }
  lap('file reads');
  const raw = new Map([...texts].map(([k, v]) => [k, JSON.parse(v)]));
  lap('JSON.parse');
  const loadedProfiles = new Map(chain.map((pid) => [pid, mod.parseProfile(raw.get(`profile:${pid}`))]));
  lap('validate profiles (first Zod parse)');
  const loadedParts = new Map([...refs].map((ref) => [ref, mod.parsePart(raw.get(`part:${ref}`))]));
  lap('validate parts');
  const memRepo = {
    ...repo,
    getProfile: async (pid: string) => loadedProfiles.get(pid) ?? repo.getProfile(pid),
    getPart: async (ref: string) => loadedParts.get(ref) ?? repo.getPart(ref),
  };
  const r = await mod.resolveProfile(id, { repository: memRepo, check: false });
  lap('compose: merge, derive, final validation');
  schema.ResolvedProfileValue.safeParse(r.resolved.value);
  lap('  final validation alone, again');
  await rules.createRuleCheck()(r.resolved);
  lap('rules (first run)');
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

function runChild(mode: string, id: string): Record<string, number> {
  const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), `--child=${mode}`, id], {
    cwd: join(here, '..'),
    encoding: 'utf8',
  });
  return JSON.parse(out.trim().split('\n').pop() as string);
}

const childArg = process.argv.find((a) => a.startsWith('--child='));
if (childArg) {
  const id = process.argv[process.argv.indexOf(childArg) + 1] as string;
  const result = childArg === '--child=total' ? await childTotal(id) : await childPhases(id);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} else {
  const runs = Number(process.argv[2] ?? 10);
  for (const id of PROFILES) {
    for (const mode of (process.argv[3] ?? 'total,phases').split(',')) {
      const samples = new Map<string, number[]>();
      for (let i = 0; i < runs; i++) {
        for (const [k, v] of Object.entries(runChild(mode, id))) samples.set(k, [...(samples.get(k) ?? []), v]);
      }
      console.log(`\n${id} [${mode}]: median of ${runs} fresh processes, ms`);
      for (const [k, v] of samples) console.log(`  ${k.padEnd(44)} ${median(v).toFixed(1)}`);
    }
  }
}
