#!/usr/bin/env node
/**
 *   node dist/cli.js serve --dir <data> [--port 8788] [--host 127.0.0.1] [--no-checks] [--allow-build <ver>:<sha256>]..
 *        local run mode (local.ts): the kit's submit page + the intake API on loopback, throwaway test key;
 *        --allow-build also signs another kit build with that key (for example a reference capture's kit build)
 *   node dist/cli.js serve --config <config.json>
 *        service mode: the real release key and kit-releases.json (TODO-owner: hosting and key, see README)
 *   node dist/cli.js review list --data <dir> [--queue submissions|consensus] [--state pending|approved|rejected]
 *   node dist/cli.js review show <sub-id> --data <dir>
 *   node dist/cli.js review approve|reject <id> --data <dir> [--queue submissions|consensus] --by <name> [--note <t>]
 *   node dist/cli.js consensus --data <dir> [--records <dir>] [--date YYYY-MM-DD] [--no-enqueue]
 *   node dist/cli.js retention --data <dir> [--date YYYY-MM-DD] [--months 12]
 *   node dist/cli.js export --data <dir> --out <file> [--date YYYY-MM-DD] [--min-group 3]
 *   node dist/cli.js keys create --out <file>          a contributor key for scripted uploads (keep it private)
 *   node dist/cli.js keys id <key-file>                the id the server records for the key
 *   node dist/cli.js keys revoke --key <key-file> --endpoint <base-url>      the contributor revokes their own key
 *   node dist/cli.js keys revoke <ck-id> --data <dir> --by <name> --reason <text>  an operator revokes a key
 *   node dist/cli.js keys list --data <dir>
 *   node dist/cli.js submit <capture.json> --endpoint <base-url> [--key <key-file>]
 *
 * serve config: { dataDir, publicKeyFile, releasesFile, consentTextVersions?: [..] (added to the published texts of
 *                 consent.ts), host?, port?, maxBodyBytes?, maxStoredSubmissions?, retentionMonths? (12),
 *                 allowedOrigins?: [..], repoRoot? (enables check-capture.mjs consistency checks) }
 *
 * Review decisions need an interactive terminal and a person's name (ReviewQueue refuses automated names). The serve
 * commands print only the bound address and retention counts; requests are never logged.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { QueueState } from '@devicelab/data-pipeline';
import { stableStringify } from '@devicelab/data-pipeline';
import { loadAnchors } from './anchors.js';
import { runConsensus } from './consensus.js';
import { consentVersions } from './consent.js';
import { buildPublishedDataset, writePublishedDataset } from './export.js';
import { loadCheckCaptureChecker } from './ingest.js';
import {
  ContributorKeyRegistry,
  contributorHeaders,
  createContributorKey,
  parseContributorKey,
  revocationBody,
} from './keys.js';
import { LOCAL_DEFAULT_PORT, startLocalServer } from './local.js';
import { KitReleaseAllowList } from './releases.js';
import { runRetention, scheduleRetention } from './retention.js';
import { decide, listForReview, type ReviewQueueName, showSubmission } from './review.js';
import { createSubmissionServer, listen } from './server.js';
import { SubmissionStore } from './store.js';
import { dateMidnight, isoDate } from './util.js';

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
/** Positional arguments: everything that is not a flag or a flag's value. */
const positional = (args: string[], boolFlags: string[] = []): string[] => {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith('--')) {
      if (!boolFlags.includes(a)) i++;
    } else out.push(a);
  }
  return out;
};

function requireTerminal(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('review decisions need an interactive terminal: a person approves or rejects');
}

const retentionLine = (r: { today: string; cutoff: string; deleted: string[]; kept: number }) =>
  `retention ${r.today}: cutoff ${r.cutoff}, deleted ${r.deleted.length}, kept ${r.kept}`;

async function serve(args: string[]): Promise<number> {
  const dir = flag(args, '--dir');
  if (dir) {
    const port = Number(flag(args, '--port') ?? LOCAL_DEFAULT_PORT);
    const extraBuilds = args.flatMap((a, i) => {
      if (a !== '--allow-build') return [];
      const m = /^(\d+\.\d+\.\d+):([0-9a-f]{64})$/.exec(args[i + 1] ?? '');
      if (!m) throw new Error('--allow-build <version>:<sha256> (64 lower-case hex)');
      return [{ version: m[1] as string, buildSha256: m[2] as string }];
    });
    const s = await startLocalServer({
      dataDir: dir,
      port,
      host: flag(args, '--host') ?? '127.0.0.1',
      extraBuilds,
      ...(args.includes('--no-checks') ? { consistency: false as const } : {}),
      onRetention: (r) => console.log(retentionLine(r)),
    });
    console.log(
      [
        'devicelab submissions: LOCAL RUN MODE (throwaway test key, loopback only; not the production service)',
        `  submit page   ${s.pageUrl}`,
        `  intake API    ${s.url}/v1/submissions`,
        `  data          ${s.store.dataDir}`,
        `  kit build     ${s.build.version} ${s.build.buildSha256} (signed with the throwaway key)`,
        ...extraBuilds.map((b) => `  extra build   ${b.version} ${b.buildSha256} (signed with the throwaway key)`),
        `  checks        ${s.consistencyChecks ? 'check-capture.mjs consistency checks on' : 'consistency checks off'}`,
        `  review        node packages/submissions/dist/cli.js review list --data ${dir}`,
      ].join('\n'),
    );
    return new Promise(() => {});
  }
  const cfgFile = flag(args, '--config');
  if (!cfgFile) throw new Error('serve needs --dir <data> (local run mode) or --config <file>');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8')) as Record<string, unknown>;
  const releases = KitReleaseAllowList.fromFiles(String(cfg.publicKeyFile), String(cfg.releasesFile));
  const consistency =
    typeof cfg.repoRoot === 'string' ? await loadCheckCaptureChecker(resolve(cfg.repoRoot)) : undefined;
  const store = new SubmissionStore(resolve(String(cfg.dataDir)));
  const keys = new ContributorKeyRegistry(store.dataDir);
  const { server } = createSubmissionServer({
    store,
    releases,
    keys,
    consentTextVersions: consentVersions(
      Array.isArray(cfg.consentTextVersions) ? cfg.consentTextVersions.map(String) : [],
    ),
    ...(consistency ? { consistency } : {}),
    ...(typeof cfg.maxBodyBytes === 'number' ? { maxBodyBytes: cfg.maxBodyBytes } : {}),
    ...(typeof cfg.maxStoredSubmissions === 'number' ? { maxStoredSubmissions: cfg.maxStoredSubmissions } : {}),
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
  scheduleRetention({
    store,
    retentionMonths: typeof cfg.retentionMonths === 'number' ? cfg.retentionMonths : 12,
    refresh: () => {
      keys.reload();
      return { excludeContributors: keys.excluded() };
    },
    onRun: (r) => console.log(retentionLine(r)),
    onError: (e) => console.error(`retention failed: ${e.message}`),
  });
  return new Promise(() => {});
}

function review(args: string[]): number {
  const [sub, id] = positional(args);
  const data = flag(args, '--data');
  if (!data) throw new Error('review: --data <dir> is required');
  const store = new SubmissionStore(resolve(data));
  const queue = (flag(args, '--queue') ?? 'submissions') as ReviewQueueName;
  if (queue !== 'submissions' && queue !== 'consensus') throw new Error('--queue is submissions or consensus');
  if (sub === 'list') {
    const items = listForReview(store, queue, flag(args, '--state') as QueueState | undefined);
    for (const i of items) {
      const facts =
        queue === 'submissions'
          ? `${i.received} ${i.group} checks=${i.checks?.verdict} flags=${i.flags?.join(',') || '-'}${i.contributor ? ` ${i.contributor}` : ''}`
          : `${i.path} = ${JSON.stringify(i.value)}${i.flags?.length ? ` flags=${i.flags.join(',')}` : ''}`;
      console.log(`${i.state.padEnd(9)} ${i.id} ${facts}`);
    }
    console.log(`${items.length} item(s) in ${queue}`);
    return 0;
  }
  if (sub === 'show') {
    if (!id) throw new Error('review show <sub-id> is required');
    const s = showSubmission(store, id);
    if (!s) throw new Error(`no submission ${id}`);
    console.log(stableStringify(s));
    return 0;
  }
  if (sub === 'approve' || sub === 'reject') {
    requireTerminal();
    const by = flag(args, '--by');
    if (!id || !by) throw new Error(`review ${sub} <id> --by <name> is required`);
    const note = flag(args, '--note');
    const e = decide(store, queue, id, sub, { by, at: isoDate(new Date()), ...(note ? { note } : {}) });
    console.log(`${id}: ${e.state}`);
    return 0;
  }
  throw new Error('review list|show|approve|reject');
}

async function keys(args: string[]): Promise<number> {
  const [sub, arg] = positional(args);
  if (sub === 'create') {
    const out = flag(args, '--out');
    if (!out) throw new Error('keys create --out <file> is required');
    const k = createContributorKey();
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, `${JSON.stringify(k, null, 2)}\n`, { mode: 0o600 });
    console.log(`${out}: contributor key ${k.id} (keep this file private; it is never sent)`);
    return 0;
  }
  if (sub === 'id') {
    if (!arg) throw new Error('keys id <key-file> is required');
    console.log(parseContributorKey(readFileSync(arg, 'utf8')).id);
    return 0;
  }
  if (sub === 'list') {
    const data = flag(args, '--data');
    if (!data) throw new Error('keys list --data <dir> is required');
    for (const r of new ContributorKeyRegistry(resolve(data)).list())
      console.log(`${r.id} ${r.date} ${r.by}${r.reason ? ` ${r.reason}` : ''}`);
    return 0;
  }
  if (sub === 'revoke') {
    const keyFile = flag(args, '--key');
    if (keyFile) {
      const endpoint = flag(args, '--endpoint');
      if (!endpoint) throw new Error('keys revoke --key <file> --endpoint <base-url> is required');
      const k = parseContributorKey(readFileSync(keyFile, 'utf8'));
      const body = revocationBody(k.id);
      const r = await fetch(`${endpoint.replace(/\/+$/, '')}/v1/contributor-keys/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...contributorHeaders(k, body) },
        body,
      });
      console.log(`${r.status} ${await r.text()}`.trim());
      return r.ok ? 0 : 1;
    }
    const data = flag(args, '--data');
    const by = flag(args, '--by');
    const reason = flag(args, '--reason');
    if (!arg || !data || !by || !reason)
      throw new Error('keys revoke <ck-id> --data <dir> --by <name> --reason <text> is required');
    const r = new ContributorKeyRegistry(resolve(data)).revoke({
      id: arg,
      date: isoDate(new Date()),
      by: 'operator',
      reason: `${reason} (${by})`,
    });
    console.log(`${r.id}: revoked by ${r.by} on ${r.date}; its submissions no longer count`);
    return 0;
  }
  throw new Error('keys create|id|list|revoke');
}

async function submit(args: string[]): Promise<number> {
  const [file] = positional(args);
  const endpoint = flag(args, '--endpoint');
  if (!file || !endpoint) throw new Error('submit <capture.json> --endpoint <base-url> is required');
  const body = readFileSync(file);
  const keyFile = flag(args, '--key');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(keyFile ? contributorHeaders(parseContributorKey(readFileSync(keyFile, 'utf8')), body) : {}),
  };
  const r = await fetch(`${endpoint.replace(/\/+$/, '')}/v1/submissions`, { method: 'POST', headers, body });
  console.log(`${r.status} ${await r.text()}`.trim());
  return r.ok ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  if (cmd === 'serve') return serve(args);
  if (cmd === 'review') return review(args);
  if (cmd === 'keys') return keys(args);
  if (cmd === 'submit') return submit(args);
  const data = flag(args, '--data');
  if (!data) {
    console.error(
      'usage: cli.js serve|review|consensus|retention|export|keys|submit ... (see the header of src/cli.ts)',
    );
    return 2;
  }
  const store = new SubmissionStore(resolve(data));
  const exclude = new ContributorKeyRegistry(store.dataDir).excluded();
  const date = flag(args, '--date') ?? isoDate(new Date());
  if (cmd === 'consensus') {
    const records = flag(args, '--records') ?? join(process.cwd(), 'research', 'gpu-dataset', 'records');
    const { report } = runConsensus({
      store,
      anchors: loadAnchors(resolve(records)),
      date,
      enqueue: !args.includes('--no-enqueue'),
      excludeContributors: exclude,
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
    const r = runRetention({
      store,
      clock: () => dateMidnight(date),
      retentionMonths: months,
      excludeContributors: exclude,
    });
    console.log(retentionLine(r));
    return 0;
  }
  if (cmd === 'export') {
    const out = flag(args, '--out');
    if (!out) throw new Error('export --out <file> is required');
    const min = flag(args, '--min-group');
    const ds = buildPublishedDataset({
      store,
      date,
      excludeContributors: exclude,
      ...(min ? { minGroupSubmissions: Number(min) } : {}),
    });
    writePublishedDataset(resolve(out), ds);
    console.log(
      `${out}: ${ds.groups.length} group(s) published, ${ds.withheldGroups} withheld (< ${ds.minGroupSubmissions} submissions), ${ds.accepted.length} accepted value(s)`,
    );
    return 0;
  }
  console.error(`unknown command ${cmd ?? ''}`);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(1);
  },
);
