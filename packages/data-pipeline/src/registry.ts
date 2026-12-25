/**
 * Step 1 of the data pipeline (plans/03 section 5): the source registry. Every source has a licence, a refresh
 * cadence and the R3 ratings of research/data-sources.md (S1-S18, mirrored here; test/registry.test.ts fails when the
 * two drift apart). Sources that feed other parts than cpu, gpu and display (specs, project decisions) are added with
 * descriptive ids; they carry no R3 rating.
 */

/** How often devicelab re-collects a source (plans/03 section 5 step 8: monthly, release day for browsers). */
export type RefreshCadence =
  | 'browser-release' // re-read at every pinned browser release
  | 'os-release' // re-read when the pinned OS release changes
  | 'monthly' // monthly freshness job
  | 'per-probe-run' // a probe: fresh data only comes from a new run
  | 'per-device' // needs the device; refreshed when a device is added
  | 'on-demand'; // archived or static document; re-read only when a record needs it

/** R3 ratings, 1 (poor) to 5 (excellent). `overall` is the rounded mean as research/data-sources.md states it. */
export interface SourceRatings {
  coverage: number;
  licence: number;
  freshness: number;
  reliability: number;
  overall: number;
}

export type SourceKind = 'source-tree' | 'dataset' | 'vendor-doc' | 'spec' | 'probe' | 'benchmark' | 'decision';

export interface SourceDefinition {
  /** `S1`-`S18` for research/data-sources.md sources, otherwise a descriptive id. */
  id: string;
  name: string;
  kind: SourceKind;
  /** Licence of the source text (SPDX where there is one). Facts extracted from vendor pages are stored as facts. */
  licence: string;
  refresh: RefreshCadence;
  /** Pinned revision or retrieval note, as research/data-sources.md gives it. */
  pinnedAt: string;
  /** Date the source was last read for the stored records (YYYY-MM-DD), or null if it was never read. */
  retrieved: string | null;
  /** True when data was fetched and used in the first research pass. */
  consulted: boolean;
  /** True when the rating is a planning judgement (the source was not read). */
  provisional: boolean;
  /** Present for research/data-sources.md sources. */
  ratings?: SourceRatings;
  /** Part fields this source feeds. */
  feeds: string;
  /** False for sources that are not reference hosts (S8): their measured values are labelled non-reference. */
  reference?: boolean;
  /** URL or host patterns that identify a citation from this source (see {@link sourceIdForCitation}). */
  match?: readonly string[];
}

const PASS_DATE = '2026-12-20';

function r(coverage: number, licence: number, freshness: number, reliability: number, overall: number): SourceRatings {
  return { coverage, licence, freshness, reliability, overall };
}

/** research/data-sources.md, first pass 2026-12-20, plus the non-hardware sources the generators cite. */
export const SOURCE_REGISTRY: readonly SourceDefinition[] = [
  {
    id: 'S1',
    name: 'Chromium gpu/config software_rendering_list.json and gpu_driver_bug_list.json',
    kind: 'source-tree',
    licence: 'BSD-3-Clause',
    refresh: 'browser-release',
    pinnedAt: 'chromium 159.0.8154.112',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(4, 5, 5, 5, 5),
    feeds: 'blocklist and workaround entries; which path a GPU takes',
    match: ['chromium/src:gpu/config/'],
  },
  {
    id: 'S2',
    name: 'ANGLE renderer-string code',
    kind: 'source-tree',
    licence: 'BSD-3-Clause',
    refresh: 'browser-release',
    pinnedAt: 'angle a7c669049dfa (from Chromium DEPS)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(3, 5, 5, 5, 5),
    feeds: 'unmasked renderer/vendor format per backend',
    match: ['angle'],
  },
  {
    id: 'S3',
    name: 'Blink WebGL and command-buffer code, Chromium GL display selection',
    kind: 'source-tree',
    licence: 'BSD-3-Clause',
    refresh: 'browser-release',
    pinnedAt: 'chromium 159.0.8154.112',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(4, 5, 5, 5, 5),
    feeds: 'masked strings; default ANGLE backend per OS',
    match: ['chromium/src:third_party/blink/renderer/modules/webgl/', 'chromium/src:ui/gl/'],
  },
  {
    id: 'S4',
    name: 'Firefox SanitizeRenderer.cpp, ClientWebGLContext.cpp, StaticPrefList.yaml',
    kind: 'source-tree',
    licence: 'MPL-2.0',
    refresh: 'browser-release',
    pinnedAt: 'FIREFOX_162_0_1_RELEASE',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(4, 5, 5, 5, 5),
    feeds: 'Firefox renderer buckets',
    match: ['mozilla-firefox/firefox:dom/canvas/'],
  },
  {
    id: 'S5',
    name: 'Dawn Limits.cpp, Adapter.cpp, gpu_info.json; Chromium webgpu_decoder_impl.cc',
    kind: 'source-tree',
    licence: 'BSD-3-Clause',
    refresh: 'browser-release',
    pinnedAt: 'dawn 0538bada48ba (from DEPS)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(5, 5, 5, 5, 5),
    feeds: 'WebGPU limit tiers; adapter vendor/architecture',
    match: ['dawn'],
  },
  {
    id: 'S6',
    name: 'PCI ID Repository pci.ids',
    kind: 'dataset',
    licence: 'GPL-2.0-or-later OR BSD-3-Clause',
    refresh: 'monthly',
    pinnedAt: 'pciutils/pciids 7ee17872 (Version 2026.12.19)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(4, 4, 5, 4, 4),
    feeds: 'PCI vendor/device ids and names',
    match: ['github.com/pciutils/pciids', 'pci.ids'],
  },
  {
    id: 'S7',
    name: 'Harvest probe on reference hosts',
    kind: 'probe',
    licence: 'devicelab own data',
    refresh: 'browser-release',
    pinnedAt: 'per browser version',
    retrieved: null,
    consulted: false,
    provisional: true,
    ratings: r(5, 5, 4, 5, 5),
    feeds: 'every value a browser exposes: strings, limits, extensions, screen values',
    reference: true,
    match: ['harvest/'],
  },
  {
    id: 'S8',
    name: 'Dev-host probe (dev-win11-local: Edge 159, RTX 5070 Ti, 2560x1440 at 125%)',
    kind: 'probe',
    licence: 'devicelab own data',
    refresh: 'per-probe-run',
    pinnedAt: PASS_DATE,
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(1, 5, 3, 3, 3),
    feeds: 'format confirmation only; taskbar size sample',
    reference: false,
    match: ['host:dev-win11-local'],
  },
  {
    id: 'S9',
    name: 'gpuinfo.org (Vulkan, OpenGL, OpenGL ES, Metal databases)',
    kind: 'dataset',
    licence: 'site terms (user-submitted reports; facts)',
    refresh: 'monthly',
    pinnedAt: 'per report',
    retrieved: null,
    consulted: false,
    provisional: true,
    ratings: r(4, 3, 5, 3, 4),
    feeds: 'device limits and extensions per driver, cross-check for S7',
    match: ['gpuinfo.org'],
  },
  {
    id: 'S10',
    name: 'Intel product specifications (ARK)',
    kind: 'vendor-doc',
    licence: 'Intel terms of use (facts only)',
    refresh: 'monthly',
    pinnedAt: 'pages retrieved 2026-12-20',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(5, 3, 4, 5, 4),
    feeds: 'cpu parts (cores, threads, clocks, cache, ISA, iGPU device id)',
    match: ['www.intel.com/'],
  },
  {
    id: 'S11',
    name: 'AMD processor specifications pages',
    kind: 'vendor-doc',
    licence: 'AMD terms of use (facts only)',
    refresh: 'monthly',
    pinnedAt: 'not yet',
    retrieved: null,
    consulted: false,
    provisional: true,
    ratings: r(5, 3, 4, 5, 4),
    feeds: 'cpu parts',
    match: ['www.amd.com/'],
  },
  {
    id: 'S12',
    name: "DeviceLab's own benchmark runs (Speedometer 3, JetStream, MotionMark) on device-farm hardware",
    kind: 'benchmark',
    licence: 'devicelab own data',
    refresh: 'per-device',
    pinnedAt: 'per device',
    retrieved: null,
    consulted: false,
    provisional: true,
    ratings: r(5, 5, 4, 5, 5),
    feeds: 'calibration targets',
    reference: true,
  },
  {
    id: 'S13',
    name: 'Published Speedometer/JetStream/MotionMark results (vendor and press)',
    kind: 'benchmark',
    licence: 'varies per publisher',
    refresh: 'monthly',
    pinnedAt: 'n/a',
    retrieved: null,
    consulted: false,
    provisional: true,
    ratings: r(2, 2, 3, 2, 2),
    feeds: 'rough calibration cross-check only',
  },
  {
    id: 'S14',
    name: 'Microsoft Learn: "DPI-related APIs and registry settings"',
    kind: 'vendor-doc',
    licence: 'Microsoft Learn terms of use (facts)',
    refresh: 'on-demand',
    pinnedAt: 'retrieved 2026-12-20 (page updated 2021-01-18)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(3, 3, 2, 4, 3),
    feeds: 'Windows scale factors and DPI',
    match: ['learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/dpi-related-apis-and-registry-settings'],
  },
  {
    id: 'S15',
    name: 'Chromium display code (ui/display/win/screen_win.cc, ui/display/display.h/.cc, Blink screen.cc)',
    kind: 'source-tree',
    licence: 'BSD-3-Clause',
    refresh: 'browser-release',
    pinnedAt: 'chromium 159.0.8154.112',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(4, 5, 5, 5, 5),
    feeds: 'CSS screen size, avail area, colour depth, forced colour profiles',
    match: ['chromium/src:ui/display/', 'chromium/src:third_party/blink/renderer/core/frame/screen.cc'],
  },
  {
    id: 'S16',
    name: 'GNOME mutter (meta-monitor.c, org.gnome.mutter.gschema.xml.in)',
    kind: 'source-tree',
    licence: 'GPL-2.0-or-later (facts)',
    refresh: 'os-release',
    pinnedAt: 'mutter 46.0',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(4, 4, 5, 5, 5),
    feeds: 'Linux scale factors and logical sizes',
    match: ['GNOME/mutter:'],
  },
  {
    id: 'S17',
    name: 'Apple "High Resolution Guidelines for OS X" (archived)',
    kind: 'vendor-doc',
    licence: 'Apple terms of use (facts)',
    refresh: 'on-demand',
    pinnedAt: 'retrieved 2026-12-20',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    ratings: r(2, 3, 1, 4, 3),
    feeds: 'macOS backing scale (later families)',
    match: ['developer.apple.com/library/archive/documentation/GraphicsAnimation/Conceptual/HighResolutionOSX'],
  },
  {
    id: 'S18',
    name: 'StatCounter, Steam Hardware Survey',
    kind: 'dataset',
    licence: 'site terms',
    refresh: 'monthly',
    pinnedAt: 'monthly',
    retrieved: null,
    consulted: false,
    provisional: true,
    ratings: r(3, 2, 5, 3, 3),
    feeds: 'usage share for choosing profiles',
    match: ['statcounter.com', 'store.steampowered.com/hwsurvey'],
  },
  // --- sources outside research/data-sources.md (no R3 rating) ---
  {
    id: 'wicg-ua-client-hints',
    name: 'WICG User-Agent Client Hints specification',
    kind: 'spec',
    licence: 'W3C Software and Document License',
    refresh: 'monthly',
    pinnedAt: 'checked 2026-12-20 (research/specs/value-rules.curated.json)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    feeds: 'os.uaPlatformVersion rule',
    match: ['wicg.github.io/ua-client-hints'],
  },
  {
    id: 'devicelab-pins',
    name: 'research/pins.json assumedM1ProfileSet (project decision, plans/03 section 8)',
    kind: 'decision',
    licence: 'devicelab own data',
    refresh: 'on-demand',
    pinnedAt: 'checked 2026-12-20',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    feeds: 'which OS builds and displays the M1 profile set uses (subject definitions)',
    match: ['research/pins.json'],
  },
  {
    id: 'chromium-font-defaults',
    name: 'Chromium default font resources (chrome/app/resources/locale_settings_{win,mac,linux}.grd, prefs_tab_helper.cc)',
    kind: 'source-tree',
    licence: 'BSD-3-Clause',
    refresh: 'browser-release',
    pinnedAt: 'chromium 159.0.8154.112 (research/os/font-defaults.json)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    feeds: 'fonts parts: Chromium default family per generic and per script',
    match: [
      'chromium/src:chrome/app/resources/locale_settings',
      'chromium/src:chrome/browser/ui/prefs/prefs_tab_helper.cc',
    ],
  },
  {
    id: 'gecko-font-prefs',
    name: 'Firefox font preferences (modules/libpref/init/all.js font.name-list.*)',
    kind: 'source-tree',
    licence: 'MPL-2.0',
    refresh: 'browser-release',
    pinnedAt: 'FIREFOX_162_0_1_RELEASE (research/os/font-defaults.json)',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    feeds: 'fonts parts: Gecko default family per generic',
    match: ['mozilla-firefox/firefox:modules/libpref/init/all.js'],
  },
  {
    id: 'devicelab-harvest-plan',
    name: 'research/os/harvest-status.json (required OS x browser harvests, first pass)',
    kind: 'decision',
    licence: 'devicelab own data',
    refresh: 'on-demand',
    pinnedAt: 'checked 2026-12-20',
    retrieved: PASS_DATE,
    consulted: true,
    provisional: false,
    feeds: 'which theme parts exist (OS and engine family of each planned harvest)',
    match: ['research/os/harvest-status.json'],
  },
];

export function getSource(id: string, registry: readonly SourceDefinition[] = SOURCE_REGISTRY): SourceDefinition {
  const s = registry.find((d) => d.id === id);
  if (!s) throw new Error(`unknown source ${id}`);
  return s;
}

/** Validates a registry: unique ids, dates, ratings in 1-5. Returns problems (empty when valid). */
export function validateRegistry(registry: readonly SourceDefinition[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const s of registry) {
    if (seen.has(s.id)) problems.push(`${s.id}: duplicate id`);
    seen.add(s.id);
    if (s.licence.trim() === '') problems.push(`${s.id}: no licence`);
    if (s.retrieved !== null && !/^\d{4}-\d{2}-\d{2}$/.test(s.retrieved)) problems.push(`${s.id}: bad retrieved date`);
    if (s.consulted && s.retrieved === null) problems.push(`${s.id}: consulted but never retrieved`);
    if (s.ratings) {
      for (const [k, v] of Object.entries(s.ratings)) {
        if (!Number.isInteger(v) || v < 1 || v > 5) problems.push(`${s.id}: rating ${k}=${v} outside 1-5`);
      }
    }
  }
  return problems;
}

/** Text that identifies a research citation for registry matching: `repo:path`, a URL, a run path or `host:<host>`. */
export function citationKeys(citation: Readonly<Record<string, unknown>>): string[] {
  const keys: string[] = [];
  if (typeof citation.repo === 'string' && typeof citation.path === 'string') {
    keys.push(`${citation.repo}:${citation.path}`);
  }
  if (typeof citation.url === 'string') keys.push(citation.url.replace(/^https?:\/\//, ''));
  if (typeof citation.host === 'string') keys.push(`host:${citation.host}`);
  if (typeof citation.run === 'string') keys.push(citation.run);
  return keys;
}

/** Registry id of a research citation, or undefined when no registered source matches. */
export function sourceIdForCitation(
  citation: Readonly<Record<string, unknown>>,
  registry: readonly SourceDefinition[] = SOURCE_REGISTRY,
): string | undefined {
  const keys = citationKeys(citation);
  // Most specific pattern wins, so ui/display/ (S15) beats a broader chromium/src pattern.
  let best: { id: string; len: number } | undefined;
  for (const s of registry) {
    for (const m of s.match ?? []) {
      if (keys.some((k) => k.includes(m)) && (best === undefined || m.length > best.len)) {
        best = { id: s.id, len: m.length };
      }
    }
  }
  return best?.id;
}
