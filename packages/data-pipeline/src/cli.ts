#!/usr/bin/env node
/**
 * Pipeline CLI (built to dist/cli.js).
 *
 *   node dist/cli.js generate [--check] [--queue <dir>] [--root <repo>]   build cpu/display/os/fonts/theme parts
 *   node dist/cli.js check [--root <repo>]                                 CI checks over profiles/parts
 *   node dist/cli.js freshness [--as-of YYYY-MM-DD]                        sources due for a re-check
 *   node dist/cli.js queue enqueue --queue <dir> --by <actor> [--root <repo>]
 *   node dist/cli.js queue list --queue <dir> [--state pending|approved|rejected]
 *   node dist/cli.js queue approve|reject <record-id> --queue <dir> --by <name> [--note <text>]
 *   node dist/cli.js queue correct <record-id> <json-value> --queue <dir> --by <name> [--note <text>]
 *
 * Decisions (approve, correct, reject) need an interactive terminal and a reviewer name: a script cannot approve.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPartsDirectory } from './ci.js';
import { freshnessReport } from './freshness.js';
import { CROSSCHECK_ACTOR, generateParts, staleParts, writeGeneratedParts } from './generate.js';
import { ReviewQueue } from './review.js';

function defaultRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function requireTerminal(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('review decisions need an interactive terminal: a person approves, corrects or rejects');
  }
}

function main(argv: string[]): number {
  const [cmd, ...args] = argv;
  const root = flag(args, '--root') ?? defaultRoot();
  const queueDir = flag(args, '--queue');
  const queue = queueDir === undefined ? undefined : new ReviewQueue(resolve(queueDir));
  switch (cmd) {
    case 'generate': {
      const result = generateParts({ repoRoot: root, ...(queue ? { queue } : {}) });
      for (const s of result.skippedSubjects) console.log(`skip ${s.kind}/${s.subjectId}: ${s.status} (${s.note})`);
      for (const g of result.parts) {
        const conflicts = g.crossChecks.filter((c) => c.verdict === 'conflict');
        for (const c of conflicts) console.log(`CONFLICT ${g.part.kind}/${g.part.id} ${c.path}: ${c.note}`);
      }
      if (args.includes('--check')) {
        const stale = staleParts(root, result.parts);
        for (const f of stale) console.log(`stale: ${f}`);
        return stale.length === 0 ? 0 : 1;
      }
      for (const w of writeGeneratedParts(root, result.parts)) console.log(`${w.outcome}: ${w.file}`);
      return 0;
    }
    case 'check': {
      const issues = checkPartsDirectory(join(root, 'profiles', 'parts'));
      for (const i of issues) console.log(`${i.file}${i.path ? ` ${i.path}` : ''}: ${i.message}`);
      console.log(issues.length === 0 ? 'parts: no issues' : `parts: ${issues.length} issue(s)`);
      return issues.length === 0 ? 0 : 1;
    }
    case 'freshness': {
      for (const f of freshnessReport(flag(args, '--as-of') ?? today())) {
        console.log(
          `${f.state.padEnd(16)} ${f.id.padEnd(22)} ${f.refresh.padEnd(16)} ${f.retrieved ?? '-'} ${f.nextDue ?? ''}`,
        );
      }
      return 0;
    }
    case 'queue': {
      if (!queue) throw new Error('--queue <dir> is required');
      const [sub, id, value] = args;
      const by = flag(args, '--by');
      const note = flag(args, '--note');
      if (sub === 'list') {
        const state = flag(args, '--state') as 'pending' | 'approved' | 'rejected' | undefined;
        for (const e of queue.list(state)) {
          console.log(
            `${e.state.padEnd(9)} ${e.id} ${JSON.stringify(e.record.value)} [${e.record.crossCheck?.verdict ?? 'unchecked'}]`,
          );
        }
        return 0;
      }
      if (sub === 'enqueue') {
        const result = generateParts({ repoRoot: root });
        let n = 0;
        for (const g of result.parts) {
          for (const v of g.values) {
            queue.enqueue(v.record, { by: by ?? CROSSCHECK_ACTOR, at: today(), origin: v.origin });
            n++;
          }
        }
        console.log(`enqueued or refreshed ${n} records`);
        return 0;
      }
      if (sub === 'approve' || sub === 'reject' || sub === 'correct') {
        requireTerminal();
        if (id === undefined || by === undefined) throw new Error(`queue ${sub} <record-id> --by <name> is required`);
        const decision = { by, at: today(), ...(note === undefined ? {} : { note }) };
        if (sub === 'approve') queue.approve(id, decision);
        else if (sub === 'reject') queue.reject(id, decision);
        else {
          if (value === undefined) throw new Error('queue correct <record-id> <json-value> is required');
          queue.correct(id, JSON.parse(value), decision);
        }
        console.log(`${id}: ${queue.get(id)?.state}`);
        return 0;
      }
      throw new Error(`unknown queue command ${sub ?? ''}`);
    }
    default:
      console.log('usage: cli.js generate|check|freshness|queue ... (see the header of src/cli.ts)');
      return cmd === undefined || cmd === '--help' ? 0 : 2;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
