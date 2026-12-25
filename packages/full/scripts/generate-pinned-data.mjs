// Generates src/data/pinned.generated.ts from the research data (read only).
//
//   node packages/full/scripts/generate-pinned-data.mjs
//
// test/pinned-data.test.ts imports buildPinnedData() and compares it with the generated module, so a change in
// research/ that is not regenerated fails the tests.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '..', '..', '..');
const outFile = path.resolve(here, '..', 'src', 'data', 'pinned.generated.ts');

const CDP_DOMAINS = [
  'Browser',
  'DeviceAccess',
  'Emulation',
  'Fetch',
  'Input',
  'Network',
  'Page',
  'Runtime',
  'SystemInfo',
  'Target',
  'WebAuthn',
];

/** Prefs the Firefox planner writes that no emulation-support record names (graphics identity, scaling factor). */
const GECKO_EXTRA_PREFS = [
  'webgl.override-unmasked-renderer',
  'webgl.override-unmasked-vendor',
  'webgl.sanitize-unmasked-renderer',
  'layout.css.devPixelsPerPx',
  'layout.css.prefers-color-scheme.content-override',
  'dom.webgpu.enabled',
  'remote.prefs.recommended',
];

function readJson(root, rel) {
  return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
}

function fieldRecords(support, family) {
  const out = {};
  for (const r of support.records.filter((x) => x.family === family)) {
    const m = r.mechanism ?? {};
    const name = m.command ?? m.switch ?? m.policy ?? m.pref ?? m.name ?? m.key;
    const src = r.sources?.[0];
    const rec = { kind: m.kind ?? 'unknown', status: r.status };
    if (name) rec.name = String(name);
    if (m.scope) rec.scope = m.scope;
    if (m.note) rec.note = m.note;
    if (src?.path) rec.source = `${src.path}@${src.revision ?? src.retrieved ?? ''}`;
    out[r.field] = rec;
  }
  return out;
}

export function buildPinnedData(root = repoRoot) {
  const pins = readJson(root, 'research/pins.json');
  const support = readJson(root, 'research/emulation-support.json');
  const policies = readJson(root, 'research/emulation/chromium-policies.json');
  const edge = readJson(root, 'research/browsers/edge-policies.json');
  const switches = readJson(root, 'research/emulation/chromium-switches.json');
  const cdp = readJson(root, 'research/emulation/cdp-protocol.json');
  const brave = readJson(root, 'research/browsers/brave-diff.json');
  const geckoPolicies = readJson(root, 'research/emulation/gecko-policies.json');
  const geckoPrefs = readJson(root, 'research/browsers/gecko-prefs.json');
  const bidi = readJson(root, 'research/emulation/bidi-support.json');

  const b = pins.browsers;
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

  const chromiumPolicies = {};
  for (const r of policies.records) {
    chromiumPolicies[r.id] = {
      scope: r.scope,
      deprecated: Boolean(r.deprecated),
      supportedOn: (r.supportedOn ?? []).map((s) => pick(s, ['platform', 'since', 'until'])),
      supportedAtPinnedTag: Boolean(r.supportedAtPinnedTag),
      ...(r.schema?.type ? { type: r.schema.type } : {}),
    };
  }

  const edgeOnlyPolicies = {};
  for (const r of edge.records.filter((x) => x.edgeOnly)) edgeOnlyPolicies[r.name] = r.supportedOn ?? null;

  const cdpCommands = {};
  for (const d of cdp.records.filter((x) => CDP_DOMAINS.includes(x.domain))) {
    for (const c of d.commands) {
      const params = c.parameters ?? [];
      cdpCommands[`${d.domain}.${c.name}`] = {
        params: params.map((p) => p.name),
        required: params.filter((p) => !p.optional).map((p) => p.name),
        experimental: Boolean(c.experimental || d.experimental),
        deprecated: Boolean(c.deprecated),
      };
    }
  }

  // Gecko: policy names with their first release, the Preferences policy's allow-list, BiDi command support in
  // Firefox at the pinned tag, and the defaults of the prefs the Firefox planner writes.
  const geckoPolicyRecords = {};
  for (const r of geckoPolicies.records) {
    geckoPolicyRecords[r.id] = {
      since: String(r.since ?? r.compatibility?.firefox?.version_added ?? ''),
      ...(r.type ? { type: [r.type].flat().join('|') } : {}),
      ...(r.keys ? { keys: [...r.keys] } : {}),
    };
  }
  const pp = geckoPolicies.preferencesPolicy;
  const firefoxBidiCommands = {};
  for (const r of bidi.records.filter((x) => x.kind === 'command')) {
    firefoxBidiCommands[r.id] = {
      firefox: r.firefox,
      ...(r.firefoxPartialLines?.length ? { partialLines: r.firefoxPartialLines.flat().map(String) } : {}),
    };
  }
  const wantedPrefs = new Set([
    ...Object.values(fieldRecords(support, 'gecko'))
      .filter((r) => r.kind === 'gecko-pref' && r.name)
      .map((r) => r.name),
    ...GECKO_EXTRA_PREFS,
  ]);
  const geckoPrefDefaults = {};
  for (const r of geckoPrefs.records) {
    if (!wantedPrefs.has(r.name)) continue;
    const def = r.definitions?.[0];
    geckoPrefDefaults[r.name] = {
      default: r.default?.parsed ?? null,
      ...(def?.file ? { source: `${def.file}:${def.line}@${geckoPrefs.revision ?? geckoPolicies.revision}` } : {}),
    };
  }

  return {
    checked: pins.checked,
    browsers: {
      chrome: pick(b.chrome, ['stable', 'beta', 'endpoint']),
      edge: pick(b.edge, ['stable', 'beta', 'endpoint']),
      brave: pick(b.brave, ['stable', 'endpoint']),
      firefox: pick(b.firefox, ['stable', 'beta', 'esr', 'endpoint']),
    },
    chromiumRevision: switches.revision,
    devtoolsProtocol: pins.datasets['devtools-protocol'],
    braveChromiumMajor: Number(brave.chromiumMajor),
    firefoxRevision: b.firefox.sourceTag,
    chromiumFields: fieldRecords(support, 'chromium'),
    geckoFields: fieldRecords(support, 'gecko'),
    chromiumPolicies,
    chromiumPolicyNames: policies.index.map((i) => i.name).sort(),
    edgeOnlyPolicies,
    chromiumSwitches: [...new Set(switches.records.filter((r) => r.kind === 'switch').map((r) => r.switch))].sort(),
    removedGpuTestingSwitches: switches.gpuTestingHistory.flatMap((h) => h.gpuTestingSwitches),
    cdpCommands,
    geckoPolicies: geckoPolicyRecords,
    geckoPreferencesPolicy: {
      allowedPrefixes: [...pp.allowedPrefixes],
      allowedSecurityPrefs: [...pp.allowedSecurityPrefs],
      blockedPrefs: [...pp.blockedPrefs],
    },
    firefoxBidiCommands,
    geckoPrefDefaults,
  };
}

function render(data) {
  return [
    '// GENERATED by scripts/generate-pinned-data.mjs from research/ (pins.json, emulation-support.json,',
    '// emulation/chromium-policies.json, browsers/edge-policies.json, emulation/chromium-switches.json,',
    '// emulation/cdp-protocol.json, browsers/brave-diff.json). Do not edit by hand.',
    "import type { PinnedData } from './pinned-types.js';",
    '',
    `export const PINNED: PinnedData = ${JSON.stringify(data, null, 2)};`,
    '',
  ].join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(outFile, render(buildPinnedData()));
  console.log(`wrote ${path.relative(repoRoot, outFile)}; format it with: pnpm exec biome format --write ${outFile}`);
}
