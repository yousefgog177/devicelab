// input: pointer, hover and keyboard layout rules (plans/03 §1.9 and §6).

import { defineRule } from '../engine.js';
import type { OsName } from '../types.js';

export const pointerHoverAgree = defineRule({
  id: 'input.pointer-hover-agree',
  category: 'input',
  severity: 'error',
  title: 'Without a pointing device (`pointer: none`) nothing can hover (`hover: false`)',
  cites: [
    'https://drafts.csswg.org/mediaqueries-5/#descdef-media-hover',
    'https://drafts.csswg.org/mediaqueries-5/#descdef-media-pointer',
    'research/specs/media-queries.json',
  ],
  appliesTo: (p) => p.input?.pointer !== undefined && p.input.hover !== undefined,
  check(p, report) {
    if (p.input?.pointer === 'none' && p.input.hover === true) {
      report.fail(
        ['input.hover', 'input.pointer'],
        'pointer is "none" (no pointing device), but hover is true; Media Queries define hover: none for "the primary pointing system can\'t hover, or there is no pointing system"',
        { fix: { 'input.hover': false } },
      );
    }
  },
});

/** The keyboard-layout source research reads per OS (research/os/keyboard-layouts.json `engine`). */
const LAYOUT_ENGINE: Readonly<Partial<Record<OsName, string>>> = {
  windows: 'kbd-dll',
  macos: 'keylayout',
  linux: 'xkb',
};

// A warning, not an error: research covers 20 layouts per OS, and a layout outside them still exists on the OS; devicelab
// just has no key map to emulate it with. @devicelab/profiles derives the layout from the locale when none is given
// (`ja-JP`), so the fix names the one researched layout of that locale when there is exactly one (`ja-JP-jis`).
export const layoutKnown = defineRule({
  id: 'input.layout-known',
  category: 'input',
  severity: 'warning',
  title: "The keyboard layout is one research has a key map for on the profile's OS",
  cites: ['research/os/keyboard-layouts.json', 'https://wicg.github.io/keyboard-map/#keyboard-getlayoutmap'],
  appliesTo: (p, ctx) => {
    const engine = LAYOUT_ENGINE[p.os.name];
    return (
      p.input?.keyboardLayout !== undefined &&
      engine !== undefined &&
      ctx.data.platform.keyboardLayouts[engine] !== undefined
    );
  },
  check(p, report, ctx) {
    const engine = LAYOUT_ENGINE[p.os.name] as string;
    const known = ctx.data.platform.keyboardLayouts[engine] ?? [];
    const layout = p.input?.keyboardLayout as string;
    if (known.includes(layout)) return;
    const variants = known.filter((k) => k.startsWith(`${layout}-`));
    report.fail(
      'input.keyboardLayout',
      `"${layout}" is not a ${p.os.name} keyboard layout research has a key map for (${engine}: ${known.join(', ')}), so its key mapping cannot be emulated`,
      variants.length === 1 ? { fix: { 'input.keyboardLayout': variants[0] } } : {},
    );
  },
});

export const inputRules = [pointerHoverAgree, layoutKnown];
