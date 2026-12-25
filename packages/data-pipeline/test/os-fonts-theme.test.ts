import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type PartFile, ThemePart } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import {
  checkPart,
  collectDevHostOs,
  collectFonts,
  collectTheme,
  engineFamilyOf,
  FONT_DEFAULTS_FILE,
  type FontDefaultsRecord,
  type FontInventory,
  type FontsCollectorInput,
  fontList,
  GENERATOR,
  generateParts,
  getPath,
  mergePart,
  type OsFontSet,
  type OsInfoProbe,
  parseFontSmoothingType,
  publicValue,
  type ResearchFile,
  type ResearchVerdict,
  RULE_CLEARTYPE_FIXED,
  type UaChObservationFile,
} from '../src/index.js';
import { REPO_ROOT } from './helpers.js';

const readJson = <T>(file: string): T => JSON.parse(readFileSync(join(REPO_ROOT, file), 'utf8')) as T;

const result = generateParts({ repoRoot: REPO_ROOT });
const partOf = (ref: string) => {
  const g = result.parts.find((p) => `${p.part.kind}/${p.part.id}` === ref);
  if (!g) throw new Error(`no generated part ${ref}`);
  return g;
};
type Meta = Record<string, unknown> & {
  missing?: Record<string, { status: string; reason: string }>;
  schemaPending?: {
    data: Record<string, unknown>;
    provenance: Record<string, Record<string, unknown>>;
    missing?: Record<string, { status: string; reason: string }>;
  };
};
const metaOf = (ref: string) => partOf(ref).part.meta as Meta;

const UA_CH = 'research/gpu-dataset/pilot/ua-ch-dev-host-2026-12-25.json';
const OS_INFO = 'research/os/probes/dev-win11-local/os-info.json';

describe('os/windows-11-26300 (dev host)', () => {
  const g = partOf('os/windows-11-26300');

  it('has the measured identity and UA-CH platformVersion 19.0.0 with capture metadata', () => {
    expect(g.part.data).toEqual({
      name: 'windows',
      version: '11',
      build: '26300',
      displayName: 'Windows 11 26H2 (build 26300.10251)',
      uaPlatformVersion: '19.0.0',
    });
    const entry = g.part.provenance?.['data.uaPlatformVersion'] as Record<string, unknown>;
    expect(entry).toMatchObject({
      provenance: 'measured',
      status: 'unverified',
      record: `${UA_CH}#observations`,
      validFor: { os: ['windows-11-26300'], browsers: ['edge-159', 'chrome-158'] },
      capture: {
        browser: 'edge, chrome',
        browserVersion: '159.0.4402.78, 158.0.8127.110',
        date: '2026-12-25',
        os: 'windows-11-26300',
        osVersion: '10.0.26300.10251',
        reference: false,
      },
    });
    expect(entry.note).toMatch(/NON-REFERENCE host dev-win11-local/);
    expect((g.part.meta as Meta).reference).toBe(false);
    // Edge is the record, Chrome the independent second observation.
    expect(g.crossChecks.find((c) => c.path === 'uaPlatformVersion')?.verdict).toBe('agree');
    expect(g.crossChecks.find((c) => c.path === 'build')?.verdict).toBe('agree');
  });

  it('carries the record sources: one probe per browser with host, os and date', () => {
    const rec = g.values.find((v) => v.record.path === 'uaPlatformVersion')?.record;
    expect(rec?.sources).toEqual([
      {
        kind: 'probe',
        run: UA_CH,
        host: 'dev-win11-local',
        os: 'windows-11-26300',
        browser: 'edge 159.0.4402.78',
        date: '2026-12-25',
      },
      {
        kind: 'probe',
        run: UA_CH,
        host: 'dev-win11-local',
        os: 'windows-11-26300',
        browser: 'chrome 158.0.8127.110',
        date: '2026-12-25',
      },
    ]);
  });

  it('does not carry platformVersion to other Windows builds', () => {
    for (const ref of ['os/windows-11-26100-generated', 'os/windows-11-26200']) {
      expect(getPath(partOf(ref).part.data, 'uaPlatformVersion')).toBeUndefined();
      expect(metaOf(ref).missing?.['data.uaPlatformVersion']?.status).toBe('needs-probe');
    }
  });

  const uaCh = readJson<UaChObservationFile>(UA_CH);
  const osInfo = readJson<OsInfoProbe>(OS_INFO);

  it('leaves platformVersion missing when browsers disagree or report nothing', () => {
    const conflict = structuredClone(uaCh);
    (conflict.observations[1] as { values: { platformVersion: string } }).values.platformVersion = '18.0.0';
    const a = collectDevHostOs({ uaCh: conflict, osInfo }).subjects[0];
    expect(a?.normalised.values.some((v) => v.record.path === 'uaPlatformVersion')).toBe(false);
    expect(a?.normalised.missing.find((m) => m.path === 'uaPlatformVersion')?.status).toBe('needs-decision');

    const none = { ...structuredClone(uaCh), observations: uaCh.observations.map((o) => ({ ...o, values: {} })) };
    const b = collectDevHostOs({ uaCh: none, osInfo }).subjects[0];
    expect(b?.normalised.missing.find((m) => m.path === 'uaPlatformVersion')?.status).toBe('needs-probe');
  });

  it('skips the host when there is no Windows os-info probe', () => {
    const out = collectDevHostOs({ uaCh });
    expect(out.subjects).toEqual([]);
    expect(out.skipped[0]?.status).toBe('needs-probe');
  });
});

describe('fonts parts', () => {
  const ref = 'fonts/windows-11-26300';
  const g = partOf(ref);
  const inventory = readJson<FontInventory>('research/os/fonts/dev-win11-local.json');
  const data = g.part.data;
  const provenance = g.part.provenance ?? {};

  it('lists the measured families and files of the dev-host inventory', () => {
    const d = g.part.data as {
      os: string;
      families: string[];
      files: { family: string; file: string; sha256: string }[];
    };
    expect(d.os).toBe('windows-11-26300');
    expect(d.families).toEqual(inventory.families);
    const arial = d.files.find((f) => f.file === 'arial.ttf');
    expect(arial).toEqual({
      family: 'Arial',
      file: 'arial.ttf',
      sha256: inventory.records.find((r) => r.file === 'arial.ttf')?.sha256,
    });
    // A collection appears once per family it holds.
    expect(d.files.filter((f) => f.file === 'cambria.ttc').map((f) => f.family)).toEqual(['Cambria', 'Cambria Math']);
    for (const p of ['data.os', 'data.families', 'data.files']) {
      expect(g.part.provenance?.[p]).toMatchObject({ provenance: 'measured', status: 'unverified' });
    }
  });

  it('puts generic and per-script defaults into data with public labels', () => {
    expect(getPath(data, 'generics')).toMatchObject({
      chromium: {
        standard: ['Times New Roman'],
        serif: ['Times New Roman'],
        'sans-serif': ['Arial'],
        cursive: ['Comic Sans MS'],
        fantasy: ['Impact'],
        math: ['Cambria Math'],
      },
      gecko: { emoji: ['Segoe UI Emoji', 'Twemoji Mozilla'], monospace: ['Consolas'] },
    });
    expect(getPath(data, 'defaultGeneric.gecko')).toBe('serif');
    expect(getPath(data, 'perScript.chromium.japanese.sans-serif')).toEqual([
      'Noto Sans JP',
      'Noto Sans CJK JP',
      'Meiryo',
      'Yu Gothic',
    ]);
    const serif = provenance['data.generics.chromium.serif'];
    expect(serif).toMatchObject({
      provenance: 'public',
      record: `${FONT_DEFAULTS_FILE}#blink/windows`,
      validFor: { os: ['windows-11-26300'], browsers: ['chrome-159', 'brave-1.101'] },
    });
    expect(serif?.note).toMatch(/edge-159 listed unverified/);
    expect(g.part.meta).not.toHaveProperty('schemaPending');
    expect(g.part.meta).not.toHaveProperty('schemaNeeds');
  });

  it('infers the Chromium monospace default from the measured ClearType setting', () => {
    expect(getPath(data, 'generics.chromium.monospace')).toEqual(['Consolas']);
    expect(provenance['data.generics.chromium.monospace']).toMatchObject({
      provenance: 'inferred',
      method: RULE_CLEARTYPE_FIXED,
      status: 'unverified',
    });
    const rec = g.values.find((v) => v.record.path === 'generics.chromium.monospace')?.record as Record<
      string,
      unknown
    >;
    expect(rec.basis).toEqual([
      `${FONT_DEFAULTS_FILE}#blink/windows.alternates`,
      'research/os/probes/dev-win11-local/font-smoothing.txt#FontSmoothingType',
    ]);
    expect((rec.sources as { kind: string }[]).some((s) => s.kind === 'probe')).toBe(false);
  });

  it('keeps the emoji family and the fallback chains missing (needs-probe)', () => {
    expect(metaOf(ref).missing?.['data.generics.chromium.emoji']?.status).toBe('needs-probe');
    expect(metaOf(ref).missing?.['data.fallback']?.status).toBe('needs-probe');
    expect(data).not.toHaveProperty('fallback');
  });

  it('cross-checks the defaults against the independent R9 verdicts', () => {
    const agree = g.crossChecks
      .filter((c) => c.verdict === 'agree')
      .map((c) => c.path)
      .sort();
    expect(agree).toEqual([
      'defaultGeneric.gecko',
      'generics.chromium.cursive',
      'generics.chromium.fantasy',
      'generics.chromium.math',
      'generics.chromium.sans-serif',
      'generics.chromium.serif',
      'generics.chromium.standard',
      'generics.gecko.cursive',
      'generics.gecko.monospace',
      'generics.gecko.sans-serif',
      'generics.gecko.serif',
    ]);
    expect(g.crossChecks.some((c) => c.verdict === 'conflict')).toBe(false);
  });

  it('passes the part checks', () => {
    expect(checkPart(g.part, ref)).toEqual([]);
  });

  it('writes parts for OS builds without an inventory, with their public defaults', () => {
    expect(result.skippedSubjects.filter((s) => s.kind === 'fonts')).toEqual([]);
    const win = partOf('fonts/windows-11-26100');
    expect(win.part.data).not.toHaveProperty('families');
    expect(getPath(win.part.data, 'os')).toBe('windows-11-26100');
    expect(getPath(win.part.data, 'generics.chromium.serif')).toEqual(['Times New Roman']);
    expect(win.part.provenance?.['data.generics.chromium.serif']).toMatchObject({
      provenance: 'public',
      validFor: { os: ['windows-11-26100'] },
    });
    const winMissing = (win.part.meta as Meta).missing ?? {};
    expect(winMissing['data.families']?.status).toBe('needs-probe');
    expect(winMissing['data.files']?.status).toBe('needs-probe');
    // Without a ClearType reading, the Chromium monospace default stays missing.
    expect(getPath(win.part.data, 'generics.chromium.monospace')).toBeUndefined();
    expect(winMissing['data.generics.chromium.monospace']?.status).toBe('needs-probe');
    expect(checkPart(win.part, 'fonts/windows-11-26100')).toEqual([]);

    const ubuntu = partOf('fonts/ubuntu-24-04');
    expect(getPath(ubuntu.part.data, 'generics.gecko.serif')).toEqual(['serif']);
    expect(ubuntu.part.provenance?.['data.generics.gecko.serif']?.note).toMatch(/fontconfig alias/);
    expect(checkPart(ubuntu.part, 'fonts/ubuntu-24-04')).toEqual([]);
    expect(partOf('fonts/windows-11-26200').part.data).toHaveProperty('perScript.chromium.japanese');
  });

  const baseInput = (): FontsCollectorInput => ({
    fontSets: [
      {
        file: 'research/os/font-sets/dev-win11-local.json',
        set: readJson<OsFontSet>('research/os/font-sets/dev-win11-local.json'),
      },
    ],
    fontDefaults: readJson<ResearchFile<FontDefaultsRecord>>(FONT_DEFAULTS_FILE),
    readInventory: () => inventory,
    readProbeText: () => undefined,
    verdicts: readJson<ResearchVerdict[]>('research/crosscheck/R9-verdicts.json'),
  });

  it('applies the ClearType rule both ways and leaves the value missing without a reading', () => {
    const off = collectFonts({ ...baseInput(), readProbeText: () => 'FontSmoothingType    REG_DWORD    0x1' });
    expect(
      off.subjects[0]?.normalised.values.find((v) => v.record.path === 'generics.chromium.monospace')?.record.value,
    ).toEqual(['Courier New']);
    const none = collectFonts(baseInput());
    expect(none.subjects[0]?.normalised.missing.find((m) => m.path === 'generics.chromium.monospace')?.status).toBe(
      'needs-probe',
    );
  });

  it('parses font lists and the font-smoothing probe', () => {
    expect(fontList(',Noto Sans JP,Noto Sans CJK JP,Meiryo')).toEqual(['Noto Sans JP', 'Noto Sans CJK JP', 'Meiryo']);
    expect(fontList('Segoe UI Emoji, Twemoji Mozilla')).toEqual(['Segoe UI Emoji', 'Twemoji Mozilla']);
    expect(parseFontSmoothingType('    FontSmoothingType    REG_DWORD    0x2\r\n')).toBe(2);
    expect(parseFontSmoothingType('nothing')).toBeUndefined();
  });
});

describe('theme parts', () => {
  const refs = [
    'theme/ubuntu-24-04-chromium',
    'theme/ubuntu-24-04-gecko',
    'theme/windows-11-26100-chromium',
    'theme/windows-11-26200-chromium',
  ];

  it('define only the subject and keep every appearance value missing (no harvest has run)', () => {
    for (const ref of refs) {
      const g = partOf(ref);
      expect(ThemePart.safeParse(g.part).success, ref).toBe(true);
      expect(Object.keys(g.part.data).sort(), ref).toEqual(['family', 'os']);
      const meta = metaOf(ref);
      for (const p of [
        'data.systemColors',
        'data.accentColor',
        'data.scrollbarWidth',
        'data.colorSchemes',
        'data.contrastThemes',
        'data.focusAndSelection',
        'data.controls',
        'data.scrollbar',
      ]) {
        expect(meta.missing?.[p]?.status, `${ref} ${p}`).toBe('needs-probe');
      }
      expect(meta, ref).not.toHaveProperty('schemaPending');
      expect(checkPart(g.part, ref)).toEqual([]);
    }
    expect(partOf('theme/ubuntu-24-04-gecko').part.data).toEqual({ os: 'ubuntu-24.04', family: 'gecko' });
  });

  it('maps browsers to engine families and groups harvests per OS and family', () => {
    expect(engineFamilyOf('edge-159')).toBe('chromium');
    expect(engineFamilyOf('brave-1.101')).toBe('chromium');
    expect(engineFamilyOf('firefox-162')).toBe('gecko');
    expect(engineFamilyOf('safari-26')).toBe('webkit');
    const out = collectTheme({
      harvestStatus: {
        generated: '2026-12-20',
        records: [
          { os: 'windows-11-26100', browser: 'chrome-159', status: 'needs-probe' },
          { os: 'windows-11-26100', browser: 'edge-159', status: 'needs-probe' },
          { os: 'windows-11-26100', browser: 'netscape-4', status: 'needs-probe' },
        ],
      },
    });
    expect(out.subjects.map((s) => s.partId)).toEqual(['windows-11-26100-chromium']);
    expect(out.skipped.map((s) => s.status)).toEqual(['unparsed']);
  });
});

describe('meta.schemaPending in merge and the part checks', () => {
  const subject = { kind: 'fonts' as const, id: 'test-os' };
  const value = publicValue({
    subject,
    path: 'textMetrics.serif',
    value: ['Times New Roman'],
    sources: [
      { kind: 'source', ref: 'chromium/src@159:chrome/app/resources/locale_settings_win.grd', retrieved: '2026-12-20' },
    ],
    sourceIds: [],
    origin: { file: FONT_DEFAULTS_FILE, key: 'blink/windows', field: 'defaults.serif' },
    basis: 'test',
    target: 'schemaPending',
  });
  const families = publicValue({
    subject,
    path: 'families',
    value: ['Arial'],
    sources: [{ kind: 'source', ref: 'test', retrieved: '2026-12-20' }],
    sourceIds: [],
    origin: { file: 'test', key: 'test', field: 'families' },
    basis: 'test',
  });
  const merge = (values = [families, value], missing: Parameters<typeof mergePart>[0]['missing'] = []) =>
    mergePart({
      kind: 'fonts',
      id: 'test-os',
      values,
      missing,
      generator: GENERATOR,
      generated: '2026-12-20',
      requireApproved: false,
    }).part as PartFile & { meta: Meta };

  it('writes pending values with provenance outside data and hashes them', () => {
    const part = merge();
    expect(part.data).toEqual({ families: ['Arial'] });
    expect(part.meta.schemaPending?.data).toEqual({ textMetrics: { serif: ['Times New Roman'] } });
    expect(part.meta.schemaPending?.provenance['data.textMetrics.serif']).toMatchObject({ provenance: 'public' });
    expect(checkPart(part, 'fonts/test-os')).toEqual([]);
    expect(merge([families]).meta.contentSha256).not.toBe(part.meta.contentSha256);
  });

  it('refuses a pending path that is both missing and valued', () => {
    expect(() =>
      merge(undefined, [
        {
          subject,
          path: 'textMetrics',
          status: 'needs-probe',
          reason: 'test',
          origin: { file: 'test', key: 'test', field: 'x' },
          target: 'schemaPending',
        },
      ]),
    ).toThrow(/schemaPending/);
  });

  it('flags pending values without provenance and invalid entries', () => {
    const part = merge();
    const broken = structuredClone(part);
    const sp = broken.meta.schemaPending as NonNullable<Meta['schemaPending']>;
    sp.data.extra = 1;
    (sp.provenance['data.textMetrics.serif'] as Record<string, unknown>).provenance = 'guessed';
    const issues = checkPart(broken, 'fonts/test-os').map((i) => `${i.path}: ${i.message}`);
    expect(issues).toContain('meta.schemaPending.data.extra: value without provenance');
    expect(issues).toContain('meta.schemaPending.provenance.data.textMetrics.serif: not a valid provenance entry');
  });
});
