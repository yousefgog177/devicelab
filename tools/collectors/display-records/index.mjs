// display-records: composes the normalised display records (research/hardware/display.json) for the
// M1 display set from cited OS documentation, the Chromium and mutter source anchors located by the
// rendering-sources collector (run it first), and the dev-host display probe. Values that need a
// reference host are marked needs-probe; assumptions are marked assumed.
// Usage: node tools/collectors/display-records/index.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeRecords } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const anchors = JSON.parse(await readFile(path.join(root, 'research', 'notes', 'R4-source-anchors.json'), 'utf8')).anchors;
const C = '2026-12-20';
const a = (k) => { if (!anchors[k]) throw new Error(`anchor ${k} missing; run rendering-sources`); const { text, ...x } = anchors[k]; return x; };
const msDoc = { kind: 'vendor-doc', url: 'https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/dpi-related-apis-and-registry-settings', retrieved: C };
const appleDoc = { kind: 'vendor-doc', url: 'https://developer.apple.com/library/archive/documentation/GraphicsAnimation/Conceptual/HighResolutionOSX/Explained/Explained.html', retrieved: C };
const devDisp = { kind: 'probe', run: 'research/notes/R4-probes/dev-host-text-display.json', host: 'dev-win11-local' };
const mut = [a('gn:meta-monitor.c:scaleConstants'), a('gn:meta-monitor.c:closestScale'), a('gn:meta-monitor.c:validForSize')];
const TASKBAR_DIP = 48; // observed on the dev host only; needs-probe on reference hosts

const depth = {
  value: 24,
  rule: 'Chromium reports 24 bits (8 per component) unless the display colour spaces support HDR, then 30; Blink returns 24 when the depth is unknown. pixelDepth equals colorDepth.',
  sources: [a('cr:display.h:bitsPerPixel'), a('cr:display.cc:hdrDepth'), a('cr:screen.cc:colorDepth')],
};

function display(id, w, h, scale, windowsDefaultNote) {
  const cssW = Math.ceil(w / scale), cssH = Math.ceil(h / scale);
  const availH = Math.ceil((h - TASKBAR_DIP * scale) / scale);
  return {
    kind: 'display', display: id, physical: { width: w, height: h }, scaleFactor: scale, devicePixelRatio: scale,
    css: { width: cssW, height: cssH, derivation: 'gfx::ScaleToEnclosingRect(physical, 1/scale)', sources: [a('cr:screen_win.cc:bounds')] },
    colorDepth: depth,
    gamut: { value: 'srgb', status: 'assumed', note: 'Generic SDR desktop monitor assumed for M1; confirm the device-farm monitor with matchMedia("(color-gamut: p3)") by probe' },
    hdr: { value: false, status: 'assumed', note: 'HDR off assumed; with HDR on Chromium reports colorDepth 30' },
    refreshRate: { value: 60, status: 'assumed', note: 'Not fixed by the M1 profile set; record the device-farm monitor rate by probe' },
    orientation: 'landscape-primary',
    perOs: {
      'windows-11': {
        defaultScaleNote: windowsDefaultNote,
        avail: { width: cssW, height: availH, status: id === '1440p-125pct' ? 'observed-on-dev-host' : 'needs-probe', derivation: `enclosing((physical height - ${TASKBAR_DIP} DIP taskbar x scale) / scale); taskbar at the bottom, default size, not auto-hidden` },
        sources: [msDoc, a('cr:screen_win.cc:workArea'), devDisp],
      },
      'ubuntu-24.04': {
        logicalSize: { width: cssW, height: cssH },
        exactScale: Number.isInteger(w / scale) && Number.isInteger(h / scale),
        note: scale === 1 ? 'Integer scale; no experimental feature needed.' : 'Fractional scale. mutter keeps s when w and h are multiples of s (true here), so the logical size is exact. GNOME 46 lists fractional layout (scale-monitor-framebuffer) as an experimental feature, so the reference host must enable it under Wayland; confirm by probe.',
        avail: { status: 'needs-probe', note: 'Depends on the GNOME Shell top bar and Ubuntu dock and on how each browser reads the work area under Wayland or X11' },
        sources: scale === 1 ? mut : [...mut, a('gn:org.gnome.mutter.gschema.xml.in:experimentalFramebuffer')],
      },
    },
    sources: [msDoc, a('cr:screen_win.cc:bounds'), mut[0]],
    review: 'draft',
  };
}

const records = [
  display('1080p-100pct', 1920, 1080, 1, '100% is 96 DPI. The Windows 8.1 default-scaling table lists 100% only for low-density panels; a 1080p desktop monitor at 100% is a common user/OEM choice.'),
  display('1440p-125pct', 2560, 1440, 1.25, 'The documented default for a 24-inch QHD (2560x1440, 122 DPI) panel is 125%.'),
  display('4k-150pct', 3840, 2160, 1.5, 'The documented default for a 23-inch 4K panel is 200%; 150% is allowed (>= 1440 lines) and is the M1 choice, so the device-farm monitor size decides whether it is the OS default or a user setting.'),
  {
    kind: 'rules', os: 'windows-11',
    rules: {
      scaleToDpi: { value: { '1': 96, '1.25': 120, '1.5': 144, '2': 192 }, rule: '96 DPI corresponds to 100%', sources: [msDoc] },
      allowedScaleFactorsByVerticalLines: { value: { '<900': [1], '900-1079': [1, 1.25], '1080-1439': [1, 1.25, 1.5], '>=1440': [1, 1.25, 1.5, 2] }, rule: 'Default scale factors keep at least 720 effective lines (documented for the Windows 8.1 scaling mode; Windows 11 Settings offers more steps, not covered by this document)', status: 'partial', sources: [msDoc] },
      cssScreenFromPhysical: { rule: 'Chromium on Windows: screen bounds and work area in DIPs are gfx::ScaleToEnclosingRect(physical rect, 1/scale); screen.avail* comes from the work area (MONITORINFO.rcWork)', sources: [a('cr:screen_win.cc:bounds'), a('cr:screen_win.cc:workArea'), a('cr:screen.cc:availHeight')] },
      taskbarHeight: { value: TASKBAR_DIP, unit: 'DIP', status: 'needs-probe', observed: 'Dev host (Windows build 26300, 2560x1440 at 120 DPI, default taskbar): work area 2560x1380 physical px, so the taskbar is 60 px = 48 DIP. Confirm on windows-11-26100/26200 reference hosts at 100% and 150%.', sources: [devDisp] },
      colorDepth: depth,
    },
    sources: [msDoc, devDisp], review: 'draft',
  },
  {
    kind: 'rules', os: 'ubuntu-24.04',
    rules: {
      scaleSteps: { value: { min: 1, max: 4, stepsPerInteger: 4, minimumLogicalArea: '800x480' }, rule: 'Supported scales are 1.0-4.0 in steps of 0.25, each moved to the closest value giving an integral logical size; the logical size must stay at least 800x480', sources: mut },
      defaultScale: { rule: 'The default picks the supported scale whose logical DPI along the diagonal is closest to 135 (panels under 20 in) or 110 (20 in and over); with the no-fractional constraint it is floored to an integer', sources: [a('gn:meta-monitor.c:calculateScale')] },
      fractionalLayout: { rule: 'scale-monitor-framebuffer is an experimental mutter feature in GNOME 46', sources: [a('gn:org.gnome.mutter.gschema.xml.in:experimentalFramebuffer')] },
    },
    status: 'partial', note: 'Pinned to the mutter 46.0 tag on the assumption that Ubuntu 24.04 ships GNOME 46; read the exact mutter package version on the reference host (needs-probe)',
    sources: mut, review: 'draft',
  },
  {
    kind: 'rules', os: 'macos (later families)',
    rules: { backingScaleFactor: { value: [1, 2], rule: 'The backing scale factor of a window, view or layer is 1.0 or 2.0; screen sizes are in points', sources: [appleDoc] } },
    status: 'partial', note: 'Archived Apple guide; scaled ("looks like") modes are not covered and need a probe on a Mac',
    sources: [appleDoc], review: 'draft',
  },
];
const out = await writeRecords('hardware/display.json', { collector: 'display-records', revision: 'chromium 159.0.8154.112; mutter 46.0', generated: C }, records);
console.log('wrote', out);
for (const r of records.filter((r) => r.kind === 'display')) console.log(r.display, r.css, r.perOs['windows-11'].avail);
