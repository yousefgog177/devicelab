/**
 * `devicelab compare <captures...> --profile <id>`: compares GPU dataset captures with what a profile says, through
 * @devicelab/validate (`compareCaptures`, the TypeScript port of tools/collectors/gpu-dataset/compare.mjs).
 * Exit code 1 when the aggregate verdict is `fail`.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  type CaptureDoc,
  type CaptureInput,
  compareCaptures,
  type DatasetRecordsFile,
  gpuProfileFromResolved,
  parseGpuArg,
  summarise,
} from '@devicelab/validate';
import { devicelabError } from 'devicelab';
import { UsageError } from '../context.js';
import { type Command, intFlag, profileArgument, readJsonFile, resolveForCommand, str } from './shared.js';

const usage =
  'devicelab compare <capture.json|dir>... --profile <id> [--host-gpu 0xVVVV:0xDDDD] [--profile-only] [--records <file> --record <id>] [--verbose] [--max-lines <n>] [--json]';

/** Capture files from the arguments: files as given, directories expanded to their `*.json` files. */
async function captureFiles(cwd: string, args: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const a of args) {
    const p = path.resolve(cwd, a);
    let s: Awaited<ReturnType<typeof stat>>;
    try {
      s = await stat(p);
    } catch {
      throw new UsageError(`capture ${a} not found`, usage);
    }
    if (s.isDirectory()) {
      const files = (await readdir(p)).filter((f) => f.endsWith('.json')).sort();
      if (files.length === 0) throw new UsageError(`no *.json captures in ${a}`, usage);
      out.push(...files.map((f) => path.join(p, f)));
    } else {
      out.push(p);
    }
  }
  return out;
}

export const compareCommand: Command = {
  name: 'compare',
  summary: 'Compare GPU dataset captures with a profile (@devicelab/validate); exit 1 on a failing verdict',
  usage,
  args: [1, Number.POSITIVE_INFINITY],
  options: {
    profile: { type: 'string' },
    'host-gpu': { type: 'string' },
    'profile-only': { type: 'boolean' },
    records: { type: 'string' },
    record: { type: 'string' },
    'max-lines': { type: 'string' },
  },
  async run(ctx, args, values) {
    const id = await profileArgument(ctx, [], values, usage);
    const hostGpu = str(values['host-gpu']);
    if (hostGpu !== undefined && !parseGpuArg(hostGpu))
      throw new UsageError(`--host-gpu must look like 0x10de:0x2c05`, usage);
    const recordsFile = str(values.records);
    const recordId = str(values.record);
    if ((recordsFile === undefined) !== (recordId === undefined)) {
      throw new UsageError('--records and --record go together', usage);
    }
    const maxLines = intFlag(values['max-lines'], 'max-lines', 1);

    const files = await captureFiles(ctx.cwd, args);
    const captures: CaptureInput[] = [];
    for (const file of files) {
      const doc = (await readJsonFile(file, 'capture')) as CaptureDoc;
      if (typeof doc !== 'object' || doc === null || typeof doc.captureId !== 'string') {
        throw new UsageError(`${file} is not a GPU dataset capture (no captureId)`, usage);
      }
      captures.push({ doc, file });
    }

    const res = await resolveForCommand(ctx, id);
    let profile: ReturnType<typeof gpuProfileFromResolved>;
    try {
      profile = gpuProfileFromResolved(res.resolved);
    } catch (e) {
      throw devicelabError('EB_PROFILE_INVALID', (e as Error).message, { cause: e });
    }
    const records =
      recordsFile === undefined
        ? undefined
        : ((await readJsonFile(path.resolve(ctx.cwd, recordsFile), 'records file')) as DatasetRecordsFile);

    // The profile file, for the report's `expected.profile.file` (made relative to the working directory).
    const repository = await ctx.repository();
    const source = Object.values(res.resolved.sources).find((s) => s.layer === 'profile');
    const profileFile =
      source?.file !== undefined && repository.root !== undefined
        ? path.join(repository.root, source.file)
        : path.resolve(ctx.cwd, id);
    const report = compareCaptures({
      captures,
      profile,
      profileFile,
      rootDir: ctx.cwd,
      ...(hostGpu === undefined ? {} : { hostGpu }),
      ...(records === undefined ? {} : { records, recordsFile: path.resolve(ctx.cwd, recordsFile as string) }),
      ...(recordId === undefined ? {} : { recordId }),
      options: { profileOnly: values['profile-only'] === true, verbose: ctx.flags.verbose },
    });

    if (ctx.flags.json) ctx.json(report);
    else ctx.out(summarise(report, maxLines === undefined ? {} : { maxLines }));
    return report.aggregate.verdict === 'fail' ? 1 : 0;
  },
};
