// fonts: fonts.* rules for the fonts section and its part (plans/03 §1.10 and §6; research/os/font-defaults.json).

import { defineRule } from '../engine.js';
import type { RulesProfile } from '../types.js';
import { compareOs, engineFamily, osKey } from '../util.js';

/** Every default family list of the profile's engine family: `generics.<generic>` and `perScript.<script>.<generic>`. */
function defaultLists(p: RulesProfile): { path: string; list: readonly string[] }[] {
  const family = engineFamily(p.browser.name);
  const out: { path: string; list: readonly string[] }[] = [];
  for (const [generic, list] of Object.entries(p.fonts?.generics?.[family] ?? {})) {
    out.push({ path: `fonts.generics.${family}.${generic}`, list });
  }
  for (const [script, generics] of Object.entries(p.fonts?.perScript?.[family] ?? {})) {
    for (const [generic, list] of Object.entries(generics)) {
      out.push({ path: `fonts.perScript.${family}.${script}.${generic}`, list });
    }
  }
  return out;
}

/** How the inventory was obtained, for messages: its provenance label, record and host note. */
function inventorySource(p: RulesProfile): string {
  const e = p.provenance?.['fonts.families'];
  if (!e) return 'the fonts inventory (no provenance recorded)';
  const parts = [e.provenance ?? 'unlabelled', e.record ?? e.from].filter((x) => x !== undefined);
  const os = e.validFor?.os?.join(', ');
  return `the ${parts.join(' inventory ')}${os ? ` (read on ${os})` : ''}`;
}

export const fontsMatchOs = defineRule({
  id: 'fonts.match-os',
  category: 'fonts',
  severity: 'error',
  title: 'The font set is the one of the profile OS build',
  cites: ['research/os/font-defaults.json', 'research/os/font-sets', 'research/os/fonts'],
  appliesTo: (p) => p.fonts?.os !== undefined,
  check(p, report) {
    const partOs = p.fonts?.os;
    if (partOs === undefined) return;
    const cmp = compareOs(p, partOs);
    if (cmp === 'match') return;
    const { full } = osKey(p);
    report.fail(
      ['fonts.os', 'os.build'],
      cmp === 'other-build'
        ? `fonts are from ${partOs}, a different build than the profile OS ${full}`
        : `fonts are from ${partOs}, not the profile OS ${full}`,
    );
  },
});

export const fontsDefaultGenericKnown = defineRule({
  id: 'fonts.default-generic-known',
  category: 'fonts',
  severity: 'error',
  title: "The default generic of the profile's engine family has a family list in `fonts.generics`",
  cites: ['research/os/font-defaults.json', 'https://drafts.csswg.org/css-fonts-4/#generic-font-families'],
  appliesTo: (p) => {
    const family = engineFamily(p.browser.name);
    return p.fonts?.defaultGeneric?.[family] !== undefined && p.fonts.generics?.[family] !== undefined;
  },
  check(p, report) {
    const family = engineFamily(p.browser.name);
    const generic = p.fonts?.defaultGeneric?.[family];
    const generics = p.fonts?.generics?.[family];
    if (generic === undefined || generics === undefined || Object.hasOwn(generics, generic)) return;
    report.fail(
      [`fonts.defaultGeneric.${family}`, `fonts.generics.${family}`],
      `default generic "${generic}" has no list in fonts.generics.${family} (has ${Object.keys(generics).sort().join(', ')})`,
    );
  },
});

export const fontsDefaultsInstalled = defineRule({
  id: 'fonts.defaults-installed',
  category: 'fonts',
  severity: 'warning',
  title:
    "Every default family list of the profile's engine family (`fonts.generics`, `fonts.perScript`) names at least one family of the `fonts.families` inventory",
  cites: [
    'research/os/font-defaults.json',
    'research/os/fonts',
    'https://drafts.csswg.org/css-fonts-4/#font-matching-algorithm',
  ],
  appliesTo: (p) => p.fonts?.families !== undefined && defaultLists(p).length > 0,
  check(p, report) {
    const families = p.fonts?.families;
    if (families === undefined) return;
    const installed = new Set(families.map((f) => f.toLowerCase()));
    const missing = defaultLists(p).filter(({ list }) => !list.some((f) => installed.has(f.toLowerCase())));
    if (missing.length === 0) return;
    const shown = missing.map(({ path, list }) => `${path} (${list.join(', ')})`).join('; ');
    report.fail(
      [...missing.map((m) => m.path), 'fonts.families'],
      `${missing.length} default family list(s) name no family of ${inventorySource(p)}, so the browser falls back to another font: ${shown}`,
    );
  },
});

export const fontsRules = [fontsMatchOs, fontsDefaultGenericKnown, fontsDefaultsInstalled];
