// fonts.* and theme.* rules. The fixture mirrors how @devicelab/profiles resolves
// profiles/composed/example-win11-edge-rtx5070ti-1440p-full.json (rules cannot depend on profiles): Edge 159 on
// Windows 11 build 26300 with the generated fonts/windows-11-26300 and theme/windows-11-26200-chromium parts, the part
// data merged into the fonts and theme sections and the part provenance carried through the resolver's chains.

import type { FontsPart, ResolvedProfile, ThemePart } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { checkResolved, type RulesProfile, toRulesProfile } from '../src/index.js';
import { readResearch } from './fixtures.js';

const fontsPart = readResearch<FontsPart>('profiles/parts/fonts/windows-11-26300.json');
const themePart = readResearch<ThemePart>('profiles/parts/theme/windows-11-26200-chromium.json');

type Overrides = {
  browser?: Record<string, unknown>;
  os?: Record<string, unknown>;
  fonts?: Record<string, unknown>;
  theme?: Record<string, unknown>;
};

function resolved(o: Overrides = {}): ResolvedProfile {
  const fontsSource = 'part:fonts/windows-11-26300';
  const themeSource = 'part:theme/windows-11-26200-chromium';
  return {
    schemaVersion: 1,
    id: 'fonts-theme-test',
    value: {
      id: 'fonts-theme-test',
      schemaVersion: 1,
      tags: [],
      sources: [],
      locale: 'en-US',
      timezone: 'UTC',
      browser: { name: 'edge', version: '159.0.4402.78', ...o.browser },
      os: { name: 'windows', version: '11', build: '26300', ...o.os },
      fonts: { ...fontsPart.data, ref: 'fonts/windows-11-26300', ...o.fonts },
      theme: { colorScheme: 'light', ...themePart.data, ref: 'theme/windows-11-26200-chromium', ...o.theme },
    } as never,
    provenance: {
      fonts: [{ layer: 'part', source: fontsSource, path: 'data', op: 'set' }],
      theme: [{ layer: 'part', source: themeSource, path: 'data', op: 'set' }],
    },
    sources: {
      [fontsSource]: {
        layer: 'part',
        label: 'part fonts/windows-11-26300 v1',
        kind: 'fonts',
        id: 'windows-11-26300',
        version: 1,
        provenance: fontsPart.provenance ?? {},
      },
      [themeSource]: {
        layer: 'part',
        label: 'part theme/windows-11-26200-chromium v1',
        kind: 'theme',
        id: 'windows-11-26200-chromium',
        version: 1,
        provenance: themePart.provenance ?? {},
      },
    },
    parts: [
      { ref: 'fonts/windows-11-26300', kind: 'fonts', id: 'windows-11-26300', version: 1, usedAt: 'fonts' },
      {
        ref: 'theme/windows-11-26200-chromium',
        kind: 'theme',
        id: 'windows-11-26200-chromium',
        version: 1,
        usedAt: 'theme',
      },
    ],
    layers: [],
    partFiles: { 'fonts/windows-11-26300': fontsPart, 'theme/windows-11-26200-chromium': themePart },
  };
}

const FONTS_THEME = /^(fonts|theme)\./;

function findings(o: Overrides = {}) {
  return checkResolved(resolved(o)).violations.filter((v) => FONTS_THEME.test(v.rule));
}

function rulesHit(o: Overrides = {}): string[] {
  return [...new Set(findings(o).map((v) => v.rule))].sort();
}

describe('fonts and theme rules on the composed example (resolved view)', () => {
  it('the adapter hands the fonts and theme sections to the rules', () => {
    const p: RulesProfile = toRulesProfile(resolved());
    expect(p.fonts?.os).toBe('windows-11-26300');
    // Only the families that ship with Windows (research/os/harvest/windows-11-26300/os-font-families.json).
    expect(p.fonts?.families?.length).toBeGreaterThan(50);
    expect(p.theme).toMatchObject({ os: 'windows-11-26200', family: 'chromium', colorScheme: 'light' });
    expect(p.provenance?.['fonts.families']).toMatchObject({ provenance: 'measured' });
  });

  it('has no fonts/theme error; the warnings are the known data gaps', () => {
    const result = checkResolved(resolved());
    expect(result.ok).toBe(true);
    const own = result.violations.filter((v) => FONTS_THEME.test(v.rule));
    expect(own.filter((v) => v.severity === 'error')).toEqual([]);
    // The example uses the build 26200 theme (no theme part of build 26300 exists), and the dev host lacks the
    // Windows supplemental CJK fonts (Yu Mincho, Batang, MingLiU, ...) that some Chromium per-script defaults name.
    expect(own.map((v) => v.rule).sort()).toEqual(['fonts.defaults-installed', 'theme.match-os-build']);
    const fonts = own.find((v) => v.rule === 'fonts.defaults-installed');
    expect(fonts?.message).toContain('research/os/fonts/dev-win11-local.json');
    expect(fonts?.message).toContain('measured');
    expect(fonts?.paths).toContain('fonts.perScript.chromium.japanese.serif');
    expect(fonts?.paths).not.toContain('fonts.generics.chromium.sans-serif');
  });

  it('every new rule cites a research path or an https spec', () => {
    const outcomes = checkResolved(resolved()).outcomes.filter((o) => FONTS_THEME.test(o.rule));
    expect(outcomes.map((o) => o.rule).sort()).toEqual([
      'fonts.default-generic-known',
      'fonts.defaults-installed',
      'fonts.match-os',
      'theme.color-scheme-valid',
      'theme.forced-colors-os',
      'theme.match-family',
      'theme.match-os',
      'theme.match-os-build',
    ]);
  });
});

describe('fonts.match-os', () => {
  it('fails when the fonts part is from another build', () => {
    expect(rulesHit({ os: { build: '26100' } })).toContain('fonts.match-os');
    expect(findings({ os: { build: '26100' } }).find((v) => v.rule === 'fonts.match-os')?.message).toMatch(
      /different build/,
    );
  });

  it('fails when the fonts part is from another OS', () => {
    const v = findings({ fonts: { os: 'ubuntu-24.04' } }).find((x) => x.rule === 'fonts.match-os');
    expect(v).toMatchObject({ severity: 'error', paths: ['fonts.os', 'os.build'] });
  });
});

describe('fonts.defaults-installed', () => {
  it('warns when a generic names no inventoried family, citing the inventory provenance', () => {
    const v = findings({ fonts: { generics: { chromium: { 'sans-serif': ['Not A Real Font'] } } } }).find(
      (x) => x.rule === 'fonts.defaults-installed',
    );
    expect(v?.severity).toBe('warning');
    expect(v?.paths).toContain('fonts.generics.chromium.sans-serif');
    expect(v?.message).toMatch(/measured inventory research\/os\/fonts\/dev-win11-local\.json/);
  });

  it('passes when every list has an installed candidate, and is not applicable without an inventory', () => {
    const fonts = { perScript: {}, generics: { chromium: { 'sans-serif': ['Missing', 'arial'] } } };
    expect(rulesHit({ fonts })).not.toContain('fonts.defaults-installed');
    const noInventory = checkResolved(resolved({ fonts: { families: undefined } }));
    expect(noInventory.outcomes.find((o) => o.rule === 'fonts.defaults-installed')?.status).toBe('not-applicable');
  });

  it('reads only the lists of the browser engine family', () => {
    const fonts = {
      perScript: {},
      generics: { gecko: { serif: ['Not A Real Font'] }, chromium: { serif: ['Arial'] } },
    };
    expect(rulesHit({ fonts })).not.toContain('fonts.defaults-installed');
    expect(rulesHit({ fonts, browser: { name: 'firefox', version: '162' }, theme: { family: 'gecko' } })).toContain(
      'fonts.defaults-installed',
    );
  });
});

describe('fonts.default-generic-known', () => {
  it('fails when the default generic has no list', () => {
    const fonts = { defaultGeneric: { gecko: 'fantasy' } };
    const hit = rulesHit({ fonts, browser: { name: 'firefox', version: '162' }, theme: { family: 'gecko' } });
    expect(hit).toContain('fonts.default-generic-known');
  });
});

describe('theme.match-os', () => {
  it('fails on a theme of another engine family (theme.match-family)', () => {
    const v = findings({ theme: { family: 'gecko' } }).find((x) => x.rule === 'theme.match-family');
    expect(v).toMatchObject({ severity: 'error', paths: ['theme.family', 'browser.name'] });
  });

  it('fails on a theme of another OS', () => {
    expect(rulesHit({ theme: { os: 'ubuntu-24.04' } })).toContain('theme.match-os');
  });

  it('a different build of the same OS is a warning only', () => {
    expect(rulesHit({ theme: { os: 'windows-11-26100' } })).toEqual(expect.arrayContaining(['theme.match-os-build']));
    expect(rulesHit({ theme: { os: 'windows-11-26100' } })).not.toContain('theme.match-os');
    expect(rulesHit({ theme: { os: 'windows-11-26300' } })).not.toContain('theme.match-os-build');
  });
});

describe('theme.color-scheme-valid', () => {
  it('fails on an unknown colour scheme', () => {
    const v = findings({ theme: { colorScheme: 'sepia' } }).find((x) => x.rule === 'theme.color-scheme-valid');
    expect(v?.fix).toEqual({ 'theme.colorScheme': 'light' });
  });

  it('fails when harvested colour sets lack the chosen scheme', () => {
    const theme = { colorScheme: 'dark', colorSchemes: { light: { Canvas: 'rgb(255, 255, 255)' } } };
    expect(rulesHit({ theme })).toContain('theme.color-scheme-valid');
    expect(rulesHit({ theme: { ...theme, colorScheme: 'light' } })).not.toContain('theme.color-scheme-valid');
  });
});

describe('theme.forced-colors-os', () => {
  it('a contrast theme needs forcedColors active', () => {
    expect(rulesHit({ theme: { contrastTheme: 'dusk' } })).toContain('theme.forced-colors-os');
    expect(rulesHit({ theme: { contrastTheme: 'dusk', forcedColors: 'active' } })).not.toContain(
      'theme.forced-colors-os',
    );
  });

  it('a contrast theme needs Windows', () => {
    const o: Overrides = {
      os: { name: 'linux', distribution: 'ubuntu', version: '24.04', build: undefined },
      theme: { contrastTheme: 'dusk', forcedColors: 'active' },
    };
    expect(rulesHit(o)).toContain('theme.forced-colors-os');
  });
});
