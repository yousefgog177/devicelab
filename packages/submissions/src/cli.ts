#!/usr/bin/env node
/**
 *   node dist/cli.js serve --config <config.json>
 *   node dist/cli.js consensus --data <dir> [--records <dir>] [--date YYYY-MM-DD] [--no-enqueue]
 *   node dist/cli.js retention --data <dir> [--date YYYY-MM-DD] [--months 12]
 *
 * serve config: { dataDir, publicKeyFile, releasesFile, consentTextVersions?: [..] (added to the published texts of
 *                 consent.ts), host?, port?, maxBodyBytes?,
 *                 allowedOrigins?: [..], repoRoot? (enables check-capture.mjs consistency checks) }
 *
 * Promotion is not here: a person approves consensus candidates with the data-pipeline review CLI, e.g.
 *   node packages/data-pipeline/dist/cli.js queue approve <rec-cons-...> --queue <dataDir>/queue/consensus --by <name>
 * The serve command prints only the bound address; requests are never logged.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stableStringify } from '@devicelab/data-pipeline';
import { loadAnchors } from './anchors.js';
import { runConsensus } from './consensus.js';
import { consentVersions } from './consent.js';
import { loadCheckCaptureChecker } from './ingest.js';
import { KitReleaseAllowList } from './releases.js';
import { runRetention } from './retention.js';
import { createSubmissionServer, listen } from './server.js';
import { SubmissionStore } from './store.js';
import { dateMidnight, isoDate } from './util.js';

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  if (cmd === 'serve') {
    const cfgFile = flag(args, '--config');
    if (!cfgFile) throw new Error('serve needs --config <file>');
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8')) as Record<string, unknown>;
    const releases = KitReleaseAllowList.fromFiles(String(cfg.publicKeyFile), String(cfg.releasesFile));
    const consistency =
      typeof cfg.repoRoot === 'string' ? await loadCheckCaptureChecker(resolve(cfg.repoRoot)) : undefined;
    const { server } = createSubmissionServer({
      store: new SubmissionStore(resolve(String(cfg.dataDir))),
      releases,
      consentTextVersions: consentVersions(
        Array.isArray(cfg.consentTextVersions) ? cfg.consentTextVersions.map(String) : [],
      ),
      ...(consistency ? { consistency } : {}),
      ...(typeof cfg.maxBodyBytes === 'number' ? { maxBodyBytes: cfg.maxBodyBytes } : {}),
      ...(Array.isArray(cfg.allowedOrigins) ? { allowedOrigins: cfg.allowedOrigins as string[] } : {}),
    });
    const a = await listen(
      server,
      typeof cfg.port === 'number' ? cfg.port : 8788,
      typeof cfg.host === 'string' ? cfg.host : '127.0.0.1',
    );
    console.log(
      `devicelab submissions: http://${a.host}:${a.port}/v1/ (${releases.accepted.size} signed kit release(s), ${releases.invalid.size} refused)`,
    );
    return new Promise(() => {});
  }
  const data = flag(args, '--data');
  if (!data) throw new Error(`${cmd ?? '(none)'}: --data <dir> is required`);
  const store = new SubmissionStore(resolve(data));
  const date = flag(args, '--date') ?? isoDate(new Date());
  if (cmd === 'consensus') {
    const records = flag(args, '--records') ?? join(process.cwd(), 'research', 'gpu-dataset', 'records');
    const { report } = runConsensus({
      store,
      anchors: loadAnchors(resolve(records)),
      date,
      enqueue: !args.includes('--no-enqueue'),
    });
    const dir = join(resolve(data), 'reports');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `consensus-${date}.json`);
    writeFileSync(file, `${stableStringify(report)}\n`);
    console.log(
      `${file}: ${report.totals.groups} group(s), ${report.totals.candidates} candidate(s), ${report.totals.replays} replay(s)`,
    );
    return 0;
  }
  if (cmd === 'retention') {
    const months = Number(flag(args, '--months') ?? 12);
    const r = runRetention({ store, clock: () => dateMidnight(date), retentionMonths: months });
    console.log(`retention ${r.today}: cutoff ${r.cutoff}, deleted ${r.deleted.length}, kept ${r.kept}`);
    return 0;
  }
  console.error('usage: cli.js serve --config <file> | consensus --data <dir> | retention --data <dir>');
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(1);
  },
);
