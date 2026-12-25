// theme: theme.* rules for the theme section and its part (plans/03 §1.10 and §6; research/os/harvest-status.json).

import { defineRule } from '../engine.js';
import { compareOs, engineFamily, osKey } from '../util.js';

const COLOR_SCHEMES: readonly string[] = ['light', 'dark'];

export const themeMatchOs = defineRule({
  id: 'theme.match-os',
  category: 'theme',
  severity: 'error',
  title: "The native theme is the one of the profile's OS and OS version",
  cites: ['research/os/harvest-status.json', 'https://drafts.csswg.org/css-color-4/#css-system-colors'],
  appliesTo: (p) => p.theme?.os !== undefined,
  check(p, report) {
    const os = p.theme?.os;
    if (os !== undefined && compareOs(p, os) === 'other-os') {
      report.fail(['theme.os', 'os.name', 'os.version'], `theme is for ${os}, not the profile OS ${osKey(p).base}`);
    }
  },
});

// plans/03 §6 lists the engine-family half of `theme.match-os` as an error.
export const themeMatchFamily = defineRule({
  id: 'theme.match-family',
  category: 'theme',
  severity: 'error',
  title: "The native theme is the one of the browser's engine family",
  cites: ['research/os/harvest-status.json', 'https://drafts.csswg.org/css-color-4/#css-system-colors'],
  appliesTo: (p) => p.theme?.family !== undefined,
  check(p, report) {
    const family = p.theme?.family;
    const engine = engineFamily(p.browser.name);
    if (family !== undefined && family !== engine) {
      report.fail(
        ['theme.family', 'browser.name'],
        `theme is for the ${family} engine family, but ${p.browser.name} is ${engine}`,
      );
    }
  },
});

export const themeMatchOsBuild = defineRule({
  id: 'theme.match-os-build',
  category: 'theme',
  severity: 'warning',
  title: 'The native theme was harvested on the profile OS build',
  cites: ['research/os/harvest-status.json'],
  appliesTo: (p) => p.theme?.os !== undefined && p.os.build !== undefined,
  check(p, report) {
    const os = p.theme?.os;
    if (os !== undefined && compareOs(p, os) === 'other-build') {
      report.fail(
        ['theme.os', 'os.build'],
        `theme is for ${os}, a different build than the profile OS ${osKey(p).full}; no theme part of that build is used`,
      );
    }
  },
});

export const themeColorSchemeValid = defineRule({
  id: 'theme.color-scheme-valid',
  category: 'theme',
  severity: 'error',
  title: '`theme.colorScheme` is `light` or `dark`, and a harvested system-colour set exists for it when any is given',
  cites: ['https://drafts.csswg.org/mediaqueries-5/#prefers-color-scheme', 'research/os/harvest-status.json'],
  appliesTo: (p) => p.theme?.colorScheme !== undefined,
  check(p, report) {
    const scheme = p.theme?.colorScheme as string | undefined;
    if (scheme === undefined) return;
    if (!COLOR_SCHEMES.includes(scheme)) {
      report.fail('theme.colorScheme', `colorScheme "${scheme}" is not one of ${COLOR_SCHEMES.join(', ')}`, {
        fix: { 'theme.colorScheme': 'light' },
      });
      return;
    }
    const sets = p.theme?.colorSchemes;
    if (sets !== undefined && Object.keys(sets).length > 0 && !Object.hasOwn(sets, scheme)) {
      report.fail(
        ['theme.colorScheme', 'theme.colorSchemes'],
        `colorScheme is "${scheme}" but theme.colorSchemes has only ${Object.keys(sets).sort().join(', ')}`,
      );
    }
  },
});

export const themeForcedColorsOs = defineRule({
  id: 'theme.forced-colors-os',
  category: 'theme',
  severity: 'error',
  title: '`theme.contrastTheme` (a Windows contrast theme) needs Windows and `forcedColors: active`',
  cites: [
    'https://learn.microsoft.com/en-us/windows/apps/design/accessibility/high-contrast-themes',
    'https://drafts.csswg.org/mediaqueries-5/#forced-colors',
  ],
  appliesTo: (p) => p.theme?.contrastTheme !== undefined,
  check(p, report) {
    const t = p.theme;
    if (t?.contrastTheme === undefined) return;
    if (p.os.name !== 'windows') {
      report.fail(
        ['theme.contrastTheme', 'os.name'],
        `contrast theme "${t.contrastTheme}" is a Windows theme, not ${p.os.name}`,
      );
    }
    if (t.forcedColors !== 'active') {
      report.fail(
        ['theme.contrastTheme', 'theme.forcedColors'],
        `contrastTheme "${t.contrastTheme}" is set but forcedColors is ${t.forcedColors ?? 'unset'}`,
        { fix: { 'theme.forcedColors': 'active' } },
      );
    }
  },
});

export const themeRules = [
  themeMatchOs,
  themeMatchFamily,
  themeMatchOsBuild,
  themeColorSchemeValid,
  themeForcedColorsOs,
];
