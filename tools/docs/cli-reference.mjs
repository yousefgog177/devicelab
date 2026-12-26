// CLI reference generator (plans/09-developer-experience-and-release.md "Docs": the CLI reference, generated).
// Runs the built CLI's own help, `node packages/cli/dist/bin.js --help` and `<command> --help` for every command the
// top-level help lists, and writes docs/cli.md from that output, so the page never drifts from the code.
// The examples below are hand-written: each was run against the repository on `main` when it was added.
// Needs a build of the CLI first (`pnpm turbo run build --filter=@devicelab/cli`).
// Usage: node tools/docs/cli-reference.mjs [--check]   (--check: exit 1 when docs/cli.md is out of date)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'packages', 'cli', 'dist', 'bin.js');
const OUT = path.join(ROOT, 'docs', 'cli.md');

/** One example per command, run from the repository root. Commands with no example need a browser or a download. */
const EXAMPLES = {
  'profile show': [
    'devicelab profile show example-win11-edge-rtx5070ti-1440p',
    'devicelab profile show win11-26200-edge-rtx5080-1440p --sources --only gpu',
  ],
  'profile resolve': ['devicelab profile resolve example-win11-chromium-base --provenance'],
  'profile check': [
    'devicelab profile check win11-26200-edge-rtx5080-1440p',
    'devicelab profile check docs/examples/example-win11-edge-iris-xe-1080p-de-dark.json',
  ],
  'profile matrix': [
    'devicelab profile matrix example-win11-chromium-gpus',
    'devicelab profile matrix example-win11-chromium-gpus --sample pairwise --seed 7 --out <dir> --dry-run',
  ],
  'part show': ['devicelab part show display/1440p-125pct', 'devicelab part show gpu/nvidia-rtx-5080 --only pci'],
  'part where-used': ['devicelab part where-used cpu/intel-core-i7-1165g7'],
  'gpu info': ['devicelab gpu info example-win11-edge-rtx5070ti-1440p'],
  launch: [
    'devicelab launch example-win11-edge-rtx5070ti-1440p --dry-run',
    'devicelab launch example-win11-edge-rtx5070ti-1440p --engine lite',
    'devicelab launch example-win11-edge-rtx5070ti-1440p --engine lite --dry-run --set theme.colorScheme=dark',
  ],
  'browsers list': ['devicelab browsers list'],
  compare: [
    'devicelab compare research/gpu-dataset/reference/captures/cap-2026-12-25-nvidia-2c05-edge159-d3d11-042113.json --profile example-win11-edge-rtx5070ti-1440p',
  ],
  doctor: ['devicelab doctor', 'devicelab doctor --json --out doctor.json'],
  'perf plan': [
    'devicelab perf plan example-win11-edge-rtx5070ti-1440p-full',
    'devicelab perf plan example-win11-edge-rtx5070ti-1440p-full --cap-mhz 2400 --doctor doctor.json',
  ],
  'profile lint': ['devicelab profile lint --all', 'devicelab profile lint example-win11-chromium-base --fix'],
  'rules list': ['devicelab rules list --category network/TLS'],
  'rules explain': ['devicelab rules explain net.tls-version-supported'],
  'profile diff': ['devicelab profile diff win11-26200-edge-rtx5070-1440p win11-26200-edge-rtx5080-1440p --only gpu'],
  'profile export': ['devicelab profile export example-win11-edge-rtx5070ti-1440p --out <file>'],
  'perf calibrate': ['devicelab perf calibrate --quick --out <file>'],
  'netlab list': ['devicelab netlab list', 'devicelab netlab list --packs'],
  'netlab run': ['devicelab netlab run alpn-negotiation'],
  'report accuracy': ['devicelab report accuracy example-win11-edge-rtx5070ti-1440p --out <dir>'],
  'report matrix': ['devicelab report matrix example-win11-edge-rtx5070ti-1440p --out <dir>'],
  'evidence list': ['devicelab evidence list --evidence-store <dir>'],
  'evidence show': ['devicelab evidence show ev_<64 hex digits> --evidence-store <dir>'],
};

/** Notes that the help text does not carry, checked against the command source. */
const NOTES = {
  'profile matrix':
    'With `--out <dir>` it writes one profile file per kept combination and `<matrix>.pruned.json`; without `--out` it writes nothing.',
  launch:
    'Without `--dry-run`, full mode opens a browser and waits until Ctrl+C; `--capture` runs the GPU capture kit instead and exits 1 on a failing comparison. With the lite engine, the browser-process flags (`--executable-path`, `--build`, `--cdp-transport`, `--headed`, `--host-*`, `--capture`) are refused.',
  'perf calibrate': 'Starts an installed Edge or Chromium and writes a host calibration record.',
  'netlab run': 'Without `--browser`, the scenarios are checked with Node clients; with it, in that browser.',
  'report parity':
    'Launches each profile twice in full mode and once in lite mode. Without `--out` it rewrites `reports/parity/`.',
  'report accuracy': 'Without `--out` it rewrites `reports/accuracy/`; with `--out <dir>` it writes `<dir>/accuracy/`.',
  'report matrix':
    'Without `--out` it rewrites `reports/capability-matrix/`. `--executable-path` adds full-mode sessions on a real browser.',
  'report wpt':
    'Needs a sparse web-platform-tests checkout (`--wpt-dir`, default `.cache/sources/wpt`) and, unless `--lite-only`, a browser. Without `--out` it rewrites `reports/wpt/`.',
  'evidence show':
    'Session ids (`ev_session_<n>`, `ev_capture_<n>`) are not in the store: they are in the report that wrote them.',
};

function help(args) {
  try {
    return execFileSync(process.execPath, [BIN, ...args, '--help'], { cwd: ROOT, encoding: 'utf8' }).replace(
      /\r\n/g,
      '\n',
    );
  } catch (e) {
    throw new Error(`devicelab ${args.join(' ')} --help failed: ${e.stderr || e.message}`);
  }
}

/** The command names and summaries of the top-level help (`  profile show     Print ...`). */
function commandsOf(top) {
  const lines = top.split('\n');
  const start = lines.indexOf('commands:');
  if (start < 0) throw new Error('the top-level help has no "commands:" section');
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') break;
    const m = /^ {2}(\S+(?: \S+)?) {2,}(.+)$/.exec(line);
    if (!m) throw new Error(`cannot read the command line "${line}"`);
    out.push({ name: m[1], summary: m[2].trim() });
  }
  return out;
}

const anchor = (name) => `devicelab-${name.replace(/ /g, '-')}`;

function render() {
  if (!existsSync(BIN)) {
    throw new Error(`${path.relative(ROOT, BIN)} is missing: run pnpm turbo run build --filter=@devicelab/cli first`);
  }
  const top = help([]);
  const commands = commandsOf(top);
  const groups = new Map();
  for (const c of commands) {
    const group = c.name.split(' ')[0];
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(c);
  }

  const md = [
    '# CLI reference',
    '',
    '<!-- Generated by tools/docs/cli-reference.mjs from the CLI help output. Do not edit by hand: run `pnpm docs:cli`. -->',
    '',
    '> devicelab is not ready for use yet. Nothing is published to npm, so the CLI runs from a checkout:',
    '> `node packages/cli/dist/bin.js <command>` after `pnpm turbo run build --filter=@devicelab/cli`. The examples',
    '> below write `devicelab` for that.',
    '',
    "The usage lines and summaries are the CLI's own `--help` output. `<dir>` and `<file>` in an example stand for a path of",
    'your choice.',
    '',
    '## Commands',
    '',
    '| Command | Summary |',
    '|---|---|',
    ...commands.map((c) => `| [\`${c.name}\`](#${anchor(c.name)}) | ${c.summary.replace(/\|/g, '\\|')} |`),
    '',
    '## Global options and exit codes',
    '',
    '```text',
    top.trimEnd(),
    '```',
    '',
  ];

  for (const [group, list] of groups) {
    md.push(`## ${group}`, '');
    for (const c of list) {
      const text = help(c.name.split(' ')).trimEnd();
      const usage = /^usage: (.+)$/m.exec(text)?.[1];
      if (!usage) throw new Error(`devicelab ${c.name} --help printed no usage line`);
      md.push(`### devicelab ${c.name}`, '', c.summary, '', '```text', `usage: ${usage}`, '```', '');
      if (NOTES[c.name]) md.push(NOTES[c.name], '');
      const examples = EXAMPLES[c.name];
      if (examples) md.push('Examples:', '', '```bash', ...examples, '```', '');
    }
  }
  return `${md.join('\n').trimEnd()}\n`;
}

const text = render();
if (process.argv.includes('--check')) {
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (current !== text) {
    console.error(`${path.relative(ROOT, OUT)} is out of date: run pnpm docs:cli`);
    process.exit(1);
  }
  console.log(`${path.relative(ROOT, OUT)} is up to date`);
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(ROOT, OUT)}`);
}
