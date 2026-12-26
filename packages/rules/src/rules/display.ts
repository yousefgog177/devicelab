// display: display.* rules (plans/03 §1.6 and §6), backed by research/hardware/display.json and the CSSOM View and
// Screen Orientation value rules in research/specs/value-rules.curated.json.

import { defineRule, type RuleContext } from '../engine.js';
import type { DisplayPartData, RulesProfile, Size } from '../types.js';
import { isChromiumFamily, nearlyEqual } from '../util.js';

function displayPart(p: RulesProfile, ctx: RuleContext): DisplayPartData | undefined {
  const ref = p.display?.ref;
  return ref?.startsWith('display/') ? ctx.part(ref as `display/${string}`)?.data : undefined;
}

function isUbuntuResearched(p: RulesProfile, ctx: RuleContext): boolean {
  return p.os.name === 'linux' && `${p.os.distribution ?? 'ubuntu'}-${p.os.version}` === ctx.data.display.ubuntu.os;
}

/** Chromium's gfx::ScaleToEnclosingRect for a rect at the origin: each side becomes ceil(side / scale). */
function enclosing(px: number, scale: number): number {
  return Math.ceil(px / scale - 1e-9);
}

export const availLtFull = defineRule({
  id: 'display.avail-lt-full',
  category: 'display',
  severity: 'error',
  title: 'Available area is smaller than the full area on desktop OSes with a taskbar or dock',
  cites: [
    'https://drafts.csswg.org/cssom-view-1/#web-exposed-available-screen-area',
    'research/specs/value-rules.curated.json',
    'research/hardware/display.json',
  ],
  appliesTo: (p) => p.display?.css !== undefined && p.display.avail !== undefined,
  check(p, report, ctx) {
    const { css, avail, physical, scaleFactor } = p.display ?? {};
    if (!css || !avail) return;
    // CSSOM View: availWidth <= width and availHeight <= height on every OS.
    if (avail.width > css.width) {
      report.fail(['display.avail.width', 'display.css.width'], `availWidth ${avail.width} exceeds width ${css.width}`);
    }
    if (avail.height > css.height) {
      report.fail(
        ['display.avail.height', 'display.css.height'],
        `availHeight ${avail.height} exceeds height ${css.height}`,
      );
    }
    // Windows 11 reserves the taskbar (display.json: 48 DIP, bottom, not auto-hidden).
    if (p.os.name === 'windows' && avail.width === css.width && avail.height === css.height) {
      const taskbar = ctx.data.display.windows.taskbarHeightDip;
      const fixed =
        physical && scaleFactor
          ? enclosing(physical.height - taskbar * scaleFactor, scaleFactor)
          : css.height - taskbar;
      report.fail(
        ['display.avail', 'display.css'],
        `on Windows the taskbar (${taskbar} DIP) takes part of the screen, but the available area equals the full area ${css.width}x${css.height}`,
        { fix: { 'display.avail.height': fixed } },
      );
    }
  },
});

export const scaleOffered = defineRule({
  id: 'display.scale-offered',
  category: 'display',
  severity: 'error',
  title: 'The scaling factor is one the OS offers',
  cites: ['research/hardware/display.json'],
  // Windows is not checked: display.json covers only the Windows 8.1 default-scaling table, not Windows 11's steps.
  appliesTo: (p, ctx) => p.display?.scaleFactor !== undefined && (isUbuntuResearched(p, ctx) || p.os.name === 'macos'),
  check(p, report, ctx) {
    const s = p.display?.scaleFactor as number;
    const physical = p.display?.physical;
    if (p.os.name === 'macos') {
      const offered = ctx.data.display.macos.backingScaleFactors;
      if (!offered.includes(s)) {
        report.fail('display.scaleFactor', `macOS backing scale factors are ${offered.join(' and ')}, not ${s}`);
      }
      return;
    }
    // mutter 46: 1.0-4.0 in quarter steps, each moved to the closest value giving an integral logical size, and the
    // logical size stays at least 800x480.
    const u = ctx.data.display.ubuntu;
    if (s < u.scaleMin || s > u.scaleMax) {
      report.fail('display.scaleFactor', `${u.os} offers scales ${u.scaleMin}-${u.scaleMax}, not ${s}`);
      return;
    }
    const step = 1 / u.stepsPerInteger;
    const nearestStep = Math.round(s / step) * step;
    if (Math.abs(s - nearestStep) >= step / 2 - 1e-12) {
      report.fail('display.scaleFactor', `${s} is not near a ${step} step of ${u.os}'s scale list`);
    }
    if (physical) {
      const lw = physical.width / s;
      const lh = physical.height / s;
      if (!nearlyEqual(lw, Math.round(lw)) || !nearlyEqual(lh, Math.round(lh))) {
        report.fail(
          ['display.scaleFactor', 'display.physical'],
          `${u.os} offers only scales that give an integral logical size; ${physical.width}x${physical.height} / ${s} = ${lw}x${lh}`,
        );
      } else if (Math.round(lw) < u.minimumLogicalWidth || Math.round(lh) < u.minimumLogicalHeight) {
        report.fail(
          ['display.scaleFactor', 'display.physical'],
          `logical size ${Math.round(lw)}x${Math.round(lh)} is below ${u.os}'s minimum ${u.minimumLogicalWidth}x${u.minimumLogicalHeight}`,
        );
      }
    }
  },
});

export const sizeMatchesScale = defineRule({
  id: 'display.size-matches-scale',
  category: 'display',
  severity: 'error',
  title: 'Screen size in CSS px and devicePixelRatio follow from the resolution, scale factor and zoom',
  cites: [
    'https://drafts.csswg.org/cssom-view-1/#dom-window-devicepixelratio',
    'https://drafts.csswg.org/cssom-view-1/#web-exposed-screen-area',
    'research/hardware/display.json',
  ],
  appliesTo: (p) =>
    p.display?.scaleFactor !== undefined && (p.display.css !== undefined || p.display.devicePixelRatio !== undefined),
  check(p, report, ctx) {
    const { physical, scaleFactor, css, devicePixelRatio } = p.display ?? {};
    if (scaleFactor === undefined) return;
    const sizeRuleApplies = (p.os.name === 'windows' && isChromiumFamily(p)) || isUbuntuResearched(p, ctx);
    if (physical && css && sizeRuleApplies) {
      const want: Size = {
        width: enclosing(physical.width, scaleFactor),
        height: enclosing(physical.height, scaleFactor),
      };
      if (css.width !== want.width || css.height !== want.height) {
        report.fail(
          ['display.css', 'display.physical', 'display.scaleFactor'],
          `${physical.width}x${physical.height} at scale ${scaleFactor} is ${want.width}x${want.height} CSS px, not ${css.width}x${css.height}`,
          { fix: { 'display.css': want } },
        );
      }
    }
    if (devicePixelRatio !== undefined) {
      const zoom = p.browser.settings?.zoom ?? 1;
      const want = scaleFactor * zoom;
      if (!nearlyEqual(devicePixelRatio, want)) {
        report.fail(
          ['display.devicePixelRatio', 'display.scaleFactor', 'browser.settings.zoom'],
          `devicePixelRatio ${devicePixelRatio} is not scale ${scaleFactor} x zoom ${zoom} = ${want}`,
          { fix: { 'display.devicePixelRatio': want } },
        );
      }
    }
  },
});

export const gamutHdr = defineRule({
  id: 'display.gamut-hdr',
  category: 'display',
  severity: 'error',
  title: 'Gamut, HDR and colour depth agree with each other and with the display part',
  cites: [
    'https://drafts.csswg.org/cssom-view-1/#dom-screen-colordepth',
    'research/hardware/display.json',
    'parts/display/*#gamut',
  ],
  appliesTo: (p) => {
    const d = p.display;
    return d !== undefined && [d.colorDepth, d.pixelDepth, d.gamut, d.hdr].some((v) => v !== undefined);
  },
  check(p, report, ctx) {
    const d = p.display;
    if (!d) return;
    if (d.colorDepth !== undefined && d.pixelDepth !== undefined && d.colorDepth !== d.pixelDepth) {
      report.fail(
        ['display.colorDepth', 'display.pixelDepth'],
        `pixelDepth ${d.pixelDepth} must equal colorDepth ${d.colorDepth}`,
      );
    }
    if (isChromiumFamily(p) && d.colorDepth !== undefined) {
      const { sdr, hdr } = ctx.data.display.colorDepth;
      const want = d.hdr === true ? hdr : sdr;
      if (d.colorDepth !== want) {
        report.fail(
          ['display.colorDepth', 'display.hdr'],
          `Chromium reports colorDepth ${want} ${d.hdr === true ? 'with' : 'without'} HDR, not ${d.colorDepth}`,
          { fix: { 'display.colorDepth': want, 'display.pixelDepth': want } },
        );
      }
    }
    const part = displayPart(p, ctx);
    if (part) {
      for (const key of ['gamut', 'hdr'] as const) {
        if (part[key] !== undefined && d[key] !== undefined && part[key] !== d[key]) {
          report.fail(`display.${key}`, `${key} is ${String(d[key])} but ${d.ref} has ${String(part[key])}`, {
            fix: { [`display.${key}`]: part[key] },
          });
        }
      }
    }
  },
});

export const orientationMatchesSize = defineRule({
  id: 'display.orientation-matches-size',
  category: 'display',
  severity: 'error',
  title: 'The screen orientation type matches the screen size',
  cites: [
    'https://w3c.github.io/screen-orientation/#dfn-screen-orientation-values-lists',
    'research/hardware/display.json',
  ],
  appliesTo: (p) => p.display?.orientation !== undefined && (p.display.css ?? p.display.physical) !== undefined,
  check(p, report) {
    const d = p.display;
    const size = d?.css ?? d?.physical;
    if (!d?.orientation || !size || size.width === size.height) return;
    const want = size.width > size.height ? 'landscape' : 'portrait';
    if (!d.orientation.startsWith(want)) {
      report.fail(
        ['display.orientation', d.css ? 'display.css' : 'display.physical'],
        `a ${size.width}x${size.height} screen is ${want}, but orientation is ${d.orientation}`,
        { fix: { 'display.orientation': `${want}-primary` } },
      );
    }
  },
});

export const viewportWithinAvail = defineRule({
  id: 'display.viewport-within-avail',
  category: 'display',
  severity: 'error',
  title: 'The viewport fits in the available screen area',
  cites: [
    'https://drafts.csswg.org/cssom-view-1/#dom-window-innerwidth',
    'https://drafts.csswg.org/cssom-view-1/#web-exposed-available-screen-area',
  ],
  appliesTo: (p) => p.display?.viewport !== undefined && (p.display.avail ?? p.display.css) !== undefined,
  check(p, report) {
    const d = p.display;
    const area = d?.avail ?? d?.css;
    const vp = d?.viewport;
    if (!area || !vp) return;
    const areaPath = d?.avail ? 'display.avail' : 'display.css';
    if (vp.width > area.width || vp.height > area.height) {
      report.fail(
        ['display.viewport', areaPath],
        `viewport ${vp.width}x${vp.height} does not fit in the available area ${area.width}x${area.height}`,
      );
    }
  },
});

interface ScreenEntry {
  readonly left?: number;
  readonly top?: number;
  readonly width?: number;
  readonly height?: number;
  readonly isPrimary?: boolean;
  readonly avail?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
}

export const screensLayout = defineRule({
  id: 'display.screens-layout',
  category: 'display',
  severity: 'error',
  title: "A screen list has at most one primary screen, and each screen's available area lies inside the screen",
  cites: [
    'https://w3c.github.io/window-management/#dom-screendetailed-isprimary',
    'https://drafts.csswg.org/cssom-view-1/#web-exposed-available-screen-area',
    'research/specs/window-management.json',
  ],
  appliesTo: (p) => Array.isArray(p.display?.screens),
  check(p, report) {
    const screens = (p.display?.screens ?? []) as readonly ScreenEntry[];
    const primaries = screens.flatMap((s, i) => (s.isPrimary === true ? [i] : []));
    if (primaries.length > 1) {
      report.fail(
        primaries.map((i) => `display.screens.${i}.isPrimary`),
        `${primaries.length} screens are marked primary; the OS designates one primary screen`,
      );
    }
    screens.forEach((s, i) => {
      const a = s.avail;
      if (
        a === undefined ||
        s.left === undefined ||
        s.top === undefined ||
        s.width === undefined ||
        s.height === undefined
      ) {
        return;
      }
      const inside =
        a.left >= s.left &&
        a.top >= s.top &&
        a.left + a.width <= s.left + s.width &&
        a.top + a.height <= s.top + s.height;
      if (!inside) {
        report.fail(
          `display.screens.${i}.avail`,
          `screen ${i}'s available area (${a.left},${a.top} ${a.width}x${a.height}) is not inside the screen (${s.left},${s.top} ${s.width}x${s.height})`,
        );
      }
    });
  },
});

export const displayRules = [
  availLtFull,
  scaleOffered,
  sizeMatchesScale,
  gamutHdr,
  orientationMatchesSize,
  viewportWithinAvail,
  screensLayout,
];
