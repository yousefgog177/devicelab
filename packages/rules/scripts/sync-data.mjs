#!/usr/bin/env node
// Copies the research data that @devicelab/rules needs into src/data/*.json.
//
// Every value in the output is read from a file under research/ (read only); nothing is typed in by hand.
// Run with no arguments to (re)write the files, or with --check to fail when the committed files are stale.
// The output is deterministic: it carries the research files' own dates and revisions, never the current time.
//
//   node scripts/sync-data.mjs           write src/data/*.json, then format them with the workspace's Biome
//   node scripts/sync-data.mjs --check   exit 1 if src/data/*.json differ (as parsed JSON) from a fresh build

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const packageDir = resolve(here, '..');
export const repoRoot = resolve(packageDir, '..', '..');
export const dataDir = join(packageDir, 'src', 'data');

/** Research inputs, as repo-relative paths (these strings are also what the rules cite). */
export const inputs = {
  angle: 'research/hardware/angle-strings.json',
  webgpuTiers: 'research/hardware/webgpu-tiers.json',
  display: 'research/hardware/display.json',
  valueRules: 'research/specs/value-rules.curated.json',
  deviceMemory: 'research/specs/device-memory.json',
  netKnobs: 'research/network/net-knobs.json',
  hardwareConcurrency: 'research/specs/hardware-concurrency.json',
  geckoPrefs: 'research/browsers/gecko-prefs.json',
  uaClientHints: 'research/specs/ua-client-hints.json',
  uaChObservation: 'research/gpu-dataset/pilot/ua-ch-dev-host-2026-12-25.json',
  bcdRanges: 'research/browsers/bcd-ranges.json',
  emulationSupport: 'research/emulation-support.json',
  icuVersions: 'research/os/icu-versions.json',
  keyboardLayouts: 'research/os/keyboard-layouts.json',
  uaCh: 'research/browsers/ua-ch.json',
  pins: 'research/pins.json',
  encodingLabels: 'research/intl/encoding-labels.json',
  /** Measured Intl data per browser release (research/intl/harvest/run.mjs), one directory per release. */
  intlReleases: ['research/intl/edge-159'],
};

function readResearch(rel) {
  return JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'));
}

function fail(message) {
  throw new Error(`sync-data: ${message}`);
}

function sortedObject(entries) {
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// ---------------------------------------------------------------------------------------------------------------
// ANGLE string formats (gpu.backend-for-os, gpu.renderer-format)

function buildAngle() {
  const src = readResearch(inputs.angle);
  const formats = src.records
    .filter((r) => r.kind === 'format')
    .map((r) => ({
      id: r.id,
      family: r.family,
      ...(r.backend ? { backend: r.backend } : {}),
      // "windows, linux" and "all" in the research file become arrays; records without os apply everywhere.
      os: r.os
        ? r.os
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : ['all'],
      template: r.template,
      rules: r.rules ?? [],
      ...(r.applies ? { applies: r.applies } : {}),
      ...(r.confirmedOnDevHost ? { confirmedOnDevHost: r.confirmedOnDevHost } : {}),
      ...(r.mOneScope === false ? { mOneScope: false } : {}),
      review: r.review,
      sources: r.sources,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));

  // PCI vendor id -> ANGLE vendor name, read from the subject-strings records' fixed parts.
  const pciVendorShort = new Map();
  for (const r of src.records) {
    if (r.kind !== 'subject-strings') continue;
    for (const s of Object.values(r.strings)) {
      const short = s.fixedParts?.vendorShort;
      if (!short) continue;
      const prev = pciVendorShort.get(r.vendor);
      if (prev && prev !== short) fail(`PCI vendor ${r.vendor} maps to both ${prev} and ${short}`);
      pciVendorShort.set(r.vendor, short);
    }
  }
  for (const short of pciVendorShort.values()) {
    if (!Object.values(src.vendorNames).includes(short)) fail(`vendor ${short} is not in vendorNames`);
  }

  // The masked strings are given as `RENDERER = "..."; VENDOR = "..."` in the chromium-masked format record.
  const masked = formats.find((f) => f.id === 'chromium-masked');
  const m = masked && /RENDERER = "([^"]+)"; VENDOR = "([^"]+)"/.exec(masked.template);
  if (!m) fail('chromium-masked template not found or not in the expected form');

  // "{backendVendor} is ...; for D3D11, Vulkan and Metal this is ANGLE GetVendorString(PCI vendor id): ..."
  const unmaskedVendor = formats.find((f) => f.id === 'chromium-unmasked-vendor');
  const pv = unmaskedVendor?.rules
    .map((r) => /for (.+?) this is ANGLE GetVendorString\(PCI vendor id\)/.exec(r))
    .find(Boolean);
  if (!pv) fail('chromium-unmasked-vendor: backends that use the PCI vendor name not found');
  const backendVendorFromPci = pv[1].split(/, | and /).map((s) => s.trim().toLowerCase());
  for (const b of backendVendorFromPci) {
    if (!formats.some((f) => f.backend === b)) fail(`chromium-unmasked-vendor names unknown backend ${b}`);
  }

  return {
    source: inputs.angle,
    revision: src.revision,
    angleRevision: src.angleRevision,
    generated: src.generated,
    vendorNames: src.vendorNames,
    pciVendorShort: sortedObject(pciVendorShort),
    chromiumMasked: { renderer: m[1], vendor: m[2] },
    backendVendorFromPci,
    formats,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// WebGPU limit tiers (gpu.webgpu-tier)

function buildWebgpuTiers() {
  const src = readResearch(inputs.webgpuTiers);
  const chromiumVersion = src.dawnRevisionSource?.revision;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(chromiumVersion ?? '')) fail('webgpu-tiers: no Chromium revision for the Dawn pin');
  const groups = src.records
    .filter((r) => r.kind === 'limit-group')
    .map((r) => ({
      group: r.group,
      tiers: r.tiers,
      limits: r.limits.map((l) => ({ name: l.name, class: l.class, scope: l.scope, values: l.values })),
      review: r.review,
      sources: r.sources,
    }));
  const seen = new Set();
  for (const g of groups) {
    for (const l of g.limits) {
      if (seen.has(l.name)) fail(`webgpu-tiers: limit ${l.name} appears in two groups`);
      seen.add(l.name);
      if (l.class !== 'Maximum' && l.class !== 'Alignment') fail(`webgpu-tiers: unknown limit class ${l.class}`);
    }
  }
  const tiering = src.records.find((r) => r.kind === 'tiering-rule');
  if (!tiering) fail('webgpu-tiers: tiering-rule record missing');
  return {
    source: inputs.webgpuTiers,
    revision: src.revision,
    dawnRevision: src.dawnRevision,
    chromiumVersion,
    chromiumMajor: Number(chromiumVersion.split('.')[0]),
    generated: src.generated,
    tieringRule: { rule: tiering.rule, consequence: tiering.consequence, review: tiering.review },
    groups,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// navigator.deviceMemory per browser version (hw.device-memory-reported, D-009)

function parseNumberList(text) {
  // "2, 4, 8, 16, and 32" -> [2, 4, 8, 16, 32]
  return [...text.matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
}

function sameValues(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function buildDeviceMemory() {
  const curated = readResearch(inputs.valueRules).records['navigator.deviceMemory'];
  if (!curated) fail('value-rules.curated.json has no navigator.deviceMemory record');
  const group = readResearch(inputs.deviceMemory);
  const rec = group.records.find((r) => r.api === 'navigator.deviceMemory');
  if (!rec) fail('device-memory.json has no navigator.deviceMemory record');

  const perBrowser = curated.valueRules.perBrowser;
  const pinned = {};
  for (const [key, v] of Object.entries(perBrowser)) {
    const km = /^chromium-(\d+)-(desktop|android)$/.exec(key);
    if (!km) fail(`deviceMemory perBrowser key ${key} not understood`);
    pinned[km[2]] = { major: Number(km[1]), values: v.values, min: v.min, max: v.max, key };
  }
  if (!pinned.desktop || !pinned.android) fail('deviceMemory: desktop and android pins expected');

  // BCD notes: "From Chrome 147, reported values are 2, 4, 8, 16, and 32." / "Before Chrome 147, ... were 0.25, ..."
  const ranges = [];
  for (const [bcdBrowser, support] of Object.entries(rec.bcd.support)) {
    if (support.versionAdded === false) continue;
    const browser = bcdBrowser;
    let from;
    let before;
    for (const note of support.notes ?? []) {
      const f = /^From \w+ (\d+), reported values are (.+)\.$/.exec(note);
      if (f) from = { major: Number(f[1]), values: parseNumberList(f[2]), note };
      const b = /^Before \w+ (\d+), reported values were (.+)\.$/.exec(note);
      if (b) before = { major: Number(b[1]), values: parseNumberList(b[2]), note };
    }
    if (!from || !before || from.major !== before.major) fail(`deviceMemory: BCD notes for ${browser} not understood`);
    if (from.major > pinned.desktop.major) fail('deviceMemory: BCD change point is newer than the source pin');
    // The source pin falls in the "from" range, so the two sources must agree there.
    if (!sameValues(from.values, pinned.desktop.values)) {
      fail(`deviceMemory: BCD (${from.values}) and Chromium source (${pinned.desktop.values}) disagree`);
    }
    ranges.push({
      browser,
      platform: 'desktop',
      fromMajor: Number(support.versionAdded),
      untilMajor: before.major - 1,
      values: before.values,
      basis: `BCD ${rec.bcd.key}: "${before.note}"`,
    });
    ranges.push({
      browser,
      platform: 'desktop',
      fromMajor: from.major,
      untilMajor: null,
      values: from.values,
      basis: `BCD ${rec.bcd.key}: "${from.note}"; Chromium ${pinned.desktop.major} source (${pinned.desktop.key})`,
    });
    // Android: only the source pin is known; older Android versions are left unchecked (no data).
    ranges.push({
      browser,
      platform: 'android',
      fromMajor: pinned.android.major,
      untilMajor: null,
      values: pinned.android.values,
      basis: `Chromium ${pinned.android.major} source (${pinned.android.key})`,
    });
  }
  ranges.sort((a, b) =>
    a.browser !== b.browser
      ? a.browser < b.browser
        ? -1
        : 1
      : a.platform !== b.platform
        ? a.platform < b.platform
          ? -1
          : 1
        : a.fromMajor - b.fromMajor,
  );
  const unsupported = Object.entries(rec.bcd.support)
    .filter(([, s]) => s.versionAdded === false)
    .map(([b]) => b)
    .sort();

  return {
    source: [inputs.valueRules, inputs.deviceMemory],
    generated: group.generated,
    rounding: curated.valueRules.rounding,
    spec: curated.sources.find((s) => s.kind === 'spec')?.url,
    sources: curated.sources,
    ranges,
    unsupported,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Display rules (display.*)

function buildDisplay() {
  const src = readResearch(inputs.display);
  const byOs = (os) => src.records.find((r) => r.kind === 'rules' && r.os === os);
  const win = byOs('windows-11');
  const ubuntu = byOs('ubuntu-24.04');
  const mac = src.records.find((r) => r.kind === 'rules' && r.os.startsWith('macos'));
  if (!win || !ubuntu || !mac) fail('display.json: per-OS rule records missing');

  const colorDepth = win.rules.colorDepth;
  const hdr = /HDR, then (\d+)/.exec(colorDepth.rule);
  if (!hdr) fail('display.json: HDR colour depth not found in the colorDepth rule');

  const steps = ubuntu.rules.scaleSteps.value;
  const area = /^(\d+)x(\d+)$/.exec(steps.minimumLogicalArea);
  if (!area) fail('display.json: minimumLogicalArea not understood');

  return {
    source: inputs.display,
    revision: src.revision,
    generated: src.generated,
    colorDepth: {
      sdr: colorDepth.value,
      hdr: Number(hdr[1]),
      rule: colorDepth.rule,
      sources: colorDepth.sources,
    },
    windows: {
      os: win.os,
      taskbarHeightDip: win.rules.taskbarHeight.value,
      taskbarStatus: win.rules.taskbarHeight.status,
      cssScreenFromPhysical: win.rules.cssScreenFromPhysical.rule,
      scaleFactorsStatus: win.rules.allowedScaleFactorsByVerticalLines.status,
      scaleFactorsRule: win.rules.allowedScaleFactorsByVerticalLines.rule,
      sources: [...win.rules.cssScreenFromPhysical.sources, ...win.rules.taskbarHeight.sources],
    },
    ubuntu: {
      os: ubuntu.os,
      note: ubuntu.note,
      scaleMin: steps.min,
      scaleMax: steps.max,
      stepsPerInteger: steps.stepsPerInteger,
      minimumLogicalWidth: Number(area[1]),
      minimumLogicalHeight: Number(area[2]),
      rule: ubuntu.rules.scaleSteps.rule,
      sources: ubuntu.rules.scaleSteps.sources,
    },
    macos: {
      os: mac.os,
      backingScaleFactors: mac.rules.backingScaleFactor.value,
      rule: mac.rules.backingScaleFactor.rule,
      sources: mac.rules.backingScaleFactor.sources,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Chromium TLS policies (net.tls-version-supported, net.pq-supported, net.ech-supported; D-007)

const TLS_KNOBS = ['tls.minVersion', 'tls.maxVersion', 'tls.postQuantumKeyAgreement', 'tls.encryptedClientHello'];

function buildNetKnobs() {
  const src = readResearch(inputs.netKnobs);
  const knobs = {};
  for (const knob of TLS_KNOBS) {
    const recs = src.records.filter(
      (r) => r.family === 'chromium' && r.knob === knob && r.mechanism?.kind === 'policy',
    );
    if (recs.length !== 1) fail(`net-knobs: expected one Chromium policy for ${knob}, found ${recs.length}`);
    const r = recs[0];
    const m = r.mechanism;
    knobs[knob] = {
      policy: m.name,
      deprecated: m.deprecated,
      supportedOn: m.supportedOn,
      values: (m.values ?? []).map((v) => ({
        value: v.value,
        ...(v.supportedOn ? { supportedOn: v.supportedOn } : {}),
      })),
      review: r.review,
      sources: r.sources,
    };
  }
  return { source: inputs.netKnobs, revision: src.revision, generated: src.generated, chromium: knobs };
}

// ---------------------------------------------------------------------------------------------------------------
// CPU rules (hw.concurrency-within-threads, hw.arch-matches-cpu; plans/03 §1.3, §1.4)

/**
 * Profile `os.arch` -> the UA-CH bucket and bitness it reports. This is the structural reading of the UA-CH spec's
 * bucketing ("x86" or "arm", "32" or "64"); every value is checked below against the research enum and examples, and
 * against the browsers measured on the development host, so a research change that contradicts it fails the build.
 */
const OS_ARCH_UA = {
  x64: { architecture: 'x86', bitness: '64' },
  x86: { architecture: 'x86', bitness: '32' },
  arm64: { architecture: 'arm', bitness: '64' },
  arm: { architecture: 'arm', bitness: '32' },
};

/** The Windows UA string's platform token -> os.arch ("Win64; x64" is x64, "WOW64" a 32-bit build on 64-bit Windows). */
function archFromWindowsUa(ua) {
  if (/\(Windows NT [^;)]+; Win64; x64[;)]/.test(ua)) return 'x64';
  return undefined;
}

function buildCpu() {
  // navigator.hardwareConcurrency: the spec range, and the clamps per browser that research records.
  const hcFile = readResearch(inputs.hardwareConcurrency);
  const hc = hcFile.records.find((r) => r.api === 'navigator.hardwareConcurrency');
  if (!hc) fail('hardware-concurrency.json has no navigator.hardwareConcurrency record');
  const range = hc.valueRules?.range;
  if (typeof range?.min !== 'number') fail('hardwareConcurrency: no numeric minimum');
  if (!/logical processors/.test(String(range.max))) fail('hardwareConcurrency: maximum is not the logical processors');

  const clamps = [];
  // Safari: BCD note "The value of this property is clamped to 4 or 8 cores, ..."
  const safari = hc.bcd.support.safari;
  const safariNote = safari?.notes?.find((n) => /clamped to/.test(n));
  const sm = safariNote && /clamped to (\d+) or (\d+) cores/.exec(safariNote);
  if (!sm) fail('hardwareConcurrency: Safari clamp note not found or not understood');
  clamps.push({
    browser: 'safari',
    kind: 'values',
    values: [Number(sm[1]), Number(sm[2])].sort((a, b) => a - b),
    fromVersion: safari.versionAdded,
    basis: `BCD ${hc.bcd.key}: "${safariNote.replace(/ See <a [^>]*>[^<]*<\/a>\./, '')}"`,
    source: inputs.hardwareConcurrency,
  });

  // Firefox: dom.maxHardwareConcurrency, the effective value per release platform.
  const gecko = readResearch(inputs.geckoPrefs);
  const pref = gecko.records.find((r) => r.name === 'dom.maxHardwareConcurrency');
  if (!pref) fail('gecko-prefs.json has no dom.maxHardwareConcurrency record');
  const effective = [...new Set(Object.values(pref.effective ?? {}).map((e) => e.value))];
  if (effective.length !== 1 || typeof effective[0] !== 'number') {
    fail(`dom.maxHardwareConcurrency: expected one effective value, found ${effective.join(', ')}`);
  }
  const fm = /^FIREFOX_(\d+)_/.exec(gecko.revision);
  if (!fm) fail(`gecko-prefs.json revision ${gecko.revision} not understood`);
  clamps.push({
    browser: 'firefox',
    kind: 'max',
    max: effective[0],
    major: Number(fm[1]),
    basis: `${pref.name} = ${effective[0]} on ${Object.keys(pref.effective).sort().join(', ')} (${gecko.revision}, ${pref.file}:${pref.line})`,
    source: inputs.geckoPrefs,
  });

  // UA-CH architecture, bitness and wow64.
  const curated = readResearch(inputs.valueRules).records;
  const arch = curated['UADataValues.architecture'];
  const bitness = curated['UADataValues.bitness'];
  const wow64 = curated['UADataValues.wow64'];
  if (!arch || !bitness || !wow64) fail('value-rules.curated.json lacks UADataValues architecture, bitness or wow64');
  const architectures = arch.valueRules.enum.filter((v) => v !== '');
  const bitnesses = bitness.valueRules.examples.filter((v) => v !== '');
  for (const [osArch, ua] of Object.entries(OS_ARCH_UA)) {
    if (!architectures.includes(ua.architecture))
      fail(`UA-CH architecture ${ua.architecture} (${osArch}) not in research`);
    if (!bitnesses.includes(ua.bitness)) fail(`UA-CH bitness ${ua.bitness} (${osArch}) not in research`);
  }
  const uaCh = readResearch(inputs.uaClientHints);
  const archRecord = uaCh.records.find((r) => r.api === 'UADataValues.architecture');
  const bitnessRecord = uaCh.records.find((r) => r.api === 'UADataValues.bitness');
  if (!archRecord?.spec?.anchor || !bitnessRecord?.spec?.anchor) fail('ua-client-hints.json lacks spec anchors');

  const pilot = readResearch(inputs.uaChObservation);
  const observations = [];
  for (const o of pilot.observations) {
    const v = o.values;
    if (!v || v.architecture === undefined) continue;
    const osArch = archFromWindowsUa(v.ua ?? '');
    if (osArch === undefined) fail(`UA-CH observation ${o.browser}: platform token not understood`);
    const expected = OS_ARCH_UA[osArch];
    if (v.architecture !== expected.architecture || v.bitness !== expected.bitness || v.wow64 !== false) {
      fail(`UA-CH observation ${o.browser} (${osArch}) reports ${v.architecture}/${v.bitness}/${v.wow64}`);
    }
    observations.push({
      browser: o.browser,
      product: o.product,
      os: pilot.host.os.name,
      osArch,
      architecture: v.architecture,
      bitness: v.bitness,
      wow64: v.wow64,
    });
  }
  if (observations.length === 0) fail('UA-CH observation file has no architecture values');

  return {
    source: [
      inputs.hardwareConcurrency,
      inputs.geckoPrefs,
      inputs.valueRules,
      inputs.uaClientHints,
      inputs.uaChObservation,
    ],
    generated: hcFile.generated,
    hardwareConcurrency: {
      spec: hc.spec.anchor,
      min: range.min,
      max: range.max,
      uaMayLower: hc.valueRules.uaMayLower === true,
      clamps,
    },
    uaClientHints: {
      spec: { architecture: archRecord.spec.anchor, bitness: bitnessRecord.spec.anchor },
      architectures,
      bitnesses,
      wow64: wow64.valueRules.equals,
      osArch: OS_ARCH_UA,
      observed: { date: pilot.date, host: pilot.host.label, observations },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Platform data: settings, locale, input, permissions, devices, network, automation and identity rules
// (plans/03 §1.2-§1.15 and §6)

/** BCD features the rules ask about, besides every `api.Permissions.permission_*` entry. */
const BCD_FEATURES = [
  'api.Navigator.globalPrivacyControl',
  'api.Navigator.getBattery',
  'api.MediaDevices.getUserMedia',
  'api.HTMLMediaElement.setSinkId',
  'api.Navigator.getGamepads',
  'api.Navigator.bluetooth',
  'api.Navigator.usb',
  'api.Navigator.serial',
  'api.Navigator.hid',
  'api.NDEFReader',
  'api.Navigator.xr',
  'api.PublicKeyCredential',
  'api.Accelerometer',
  'api.Gyroscope',
  'api.Magnetometer',
  'api.AmbientLightSensor',
  'api.AbsoluteOrientationSensor',
  'api.RelativeOrientationSensor',
  'api.GravitySensor',
  'api.LinearAccelerationSensor',
  'api.Navigator.geolocation',
];

/** Emulation-support fields whose mechanism the rules consult. */
const EMULATION_FIELDS = [
  'browser.settings.thirdPartyCookies',
  'browser.settings.autoplay',
  'browser.settings.energySaver',
  'browser.settings.memorySaver',
  'network.protocols.http2',
  'network.protocols.http3',
  'network.protocols.forceQuicOn',
  'network.tls.cipherSuites',
  'performance.gpuClock',
  'automation.protocol',
];

function buildPlatform() {
  // BCD version ranges (desktop browsers) for the features above.
  const bcd = readResearch(inputs.bcdRanges);
  const features = {};
  for (const r of bcd.records) {
    if (BCD_FEATURES.includes(r.id) || r.id.startsWith('api.Permissions.permission_')) features[r.id] = r.ranges;
  }
  for (const id of BCD_FEATURES) if (!features[id]) fail(`bcd-ranges.json has no ${id}`);

  // Emulation mechanisms per engine family.
  const emu = readResearch(inputs.emulationSupport);
  const fields = {};
  for (const field of EMULATION_FIELDS) {
    const byFamily = {};
    for (const r of emu.records.filter((x) => x.field === field)) {
      byFamily[r.family] = {
        status: r.status,
        kind: r.mechanism?.kind ?? null,
        ...(r.mechanism?.description ? { description: r.mechanism.description } : {}),
        ...(r.mechanism?.note ? { note: r.mechanism.note } : {}),
      };
    }
    if (Object.keys(byFamily).length === 0) fail(`emulation-support.json has no ${field}`);
    fields[field] = sortedObject(Object.entries(byFamily));
  }

  // ICU, CLDR and tzdata per browser release.
  const icu = readResearch(inputs.icuVersions).records.map((r) => ({
    family: r.family,
    browsers: r.browsers,
    icu: r.icu,
    cldr: r.cldr,
    tzdata: r.tzdata?.version ?? null,
  }));

  // Keyboard layout ids per layout engine (xkb: Linux, keylayout: macOS, kbd-dll: Windows).
  const layouts = {};
  for (const r of readResearch(inputs.keyboardLayouts).records) {
    if (!layouts[r.engine]) layouts[r.engine] = [];
    layouts[r.engine].push(r.layout);
  }
  for (const k of Object.keys(layouts)) layouts[k] = [...new Set(layouts[k])].sort();

  // UA-CH brand-list constants (the GREASE brand).
  const uaCh = readResearch(inputs.uaCh);
  const algo = uaCh.records.find((r) => r.constants?.greasedVersions && r.constants?.greaseyChars);
  if (!algo) fail('ua-ch.json has no brand-list algorithm record');

  // Firefox cipher-suite preferences (security.ssl3.<suite>).
  const gecko = readResearch(inputs.geckoPrefs);
  const suites = gecko.records
    .filter((r) => r.name.startsWith('security.ssl3.'))
    .map((r) => r.name.slice('security.ssl3.'.length))
    .sort();
  if (suites.length === 0) fail('gecko-prefs.json has no security.ssl3.* preferences');

  // Pinned release versions per channel.
  const pins = readResearch(inputs.pins).browsers;
  const releases = {};
  for (const [browser, entry] of Object.entries(pins)) {
    const channels = {};
    for (const ch of ['stable', 'beta', 'dev', 'canary', 'esr']) {
      if (typeof entry[ch] === 'string') channels[ch] = entry[ch];
    }
    releases[browser] = channels;
  }

  return {
    source: [
      inputs.bcdRanges,
      inputs.emulationSupport,
      inputs.icuVersions,
      inputs.keyboardLayouts,
      inputs.uaCh,
      inputs.geckoPrefs,
      inputs.pins,
    ],
    bcd: { revision: bcd.revision, generated: bcd.generated, features: sortedObject(Object.entries(features)) },
    emulation: { revision: emu.revision, generated: emu.generated, fields },
    icu,
    keyboardLayouts: sortedObject(Object.entries(layouts)),
    uaCh: {
      greasedVersions: algo.constants.greasedVersions,
      greaseyChars: algo.constants.greaseyChars,
    },
    geckoCipherSuites: { revision: gecko.revision, suites },
    releases,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Intl locales, time zones and encoding labels (locale.supported-by-icu, locale.zone-in-tzdata,
// settings.encoding-label)

function buildIntl() {
  const table = readResearch(inputs.encodingLabels);
  const encodings = table.records.map((r) => ({ name: r.name, labels: r.labels }));
  const labels = encodings.flatMap((e) => e.labels);
  if (new Set(labels).size !== labels.length) fail('encoding-labels.json: a label belongs to two encodings');
  if (!encodings.some((e) => e.name === 'replacement')) fail('encoding-labels.json has no replacement encoding');

  const releases = inputs.intlReleases.map((dir) => {
    const one = (file, kind) => {
      const doc = readResearch(`${dir}/${file}`);
      const r = doc.records?.[0];
      if (doc.records?.length !== 1 || r.kind !== kind) fail(`${dir}/${file}: expected one ${kind} record`);
      if (r.provenance !== 'measured') fail(`${dir}/${file}: provenance is ${r.provenance}, not measured`);
      return r;
    };
    const locales = one('locales.json', 'intl-available-locales');
    const zones = one('time-zones.json', 'intl-time-zones');
    const versions = one('versions.json', 'intl-versions');
    const decoder = one('encodings.json', 'text-decoder-labels');
    const major = Number(locales.browser.version.split('.')[0]);
    for (const r of [zones, versions, decoder]) {
      if (r.browser.version !== locales.browser.version) fail(`${dir}: records from different browser versions`);
    }
    const dtf = locales.locales.DateTimeFormat;
    if (!Array.isArray(dtf) || dtf.length === 0) fail(`${dir}/locales.json has no DateTimeFormat locales`);
    return {
      key: `${locales.browser.name}-${major}`,
      browser: locales.browser.name,
      version: locales.browser.version,
      chromiumMajor: major,
      date: locales.date,
      run: locales.run,
      source: dir,
      // Which answers the other Chromium-family browsers at this milestone share: true where every ICU item the
      // answer reads is byte-identical in Chromium's own icudtl.dat (versions.json icuDataFile)
      sameAsChromium: {
        locales:
          versions.icuDataFile.identical ||
          versions.icuDataFile.comparedWithChromium?.sameAsChromium?.['locales.DateTimeFormat'] === true,
        timeZones:
          versions.icuDataFile.identical ||
          versions.icuDataFile.comparedWithChromium?.sameAsChromium?.timeZones === true,
      },
      tzdata: versions.tzdata.candidateRelease,
      locales: dtf,
      timeZones: zones.accepted,
      textDecoderRejectsStandardLabels: decoder.agreesWithStandard.standardLabelsRejected,
    };
  });

  return {
    source: [inputs.encodingLabels, ...inputs.intlReleases],
    encodingLabels: { revision: table.revision, generated: table.generated, encodings },
    releases,
  };
}

// ---------------------------------------------------------------------------------------------------------------

export function buildAll() {
  return {
    'angle.json': buildAngle(),
    'webgpu-tiers.json': buildWebgpuTiers(),
    'device-memory.json': buildDeviceMemory(),
    'display.json': buildDisplay(),
    'net-knobs.json': buildNetKnobs(),
    'cpu.json': buildCpu(),
    'platform.json': buildPlatform(),
    'intl.json': buildIntl(),
  };
}

function formatWithBiome(files) {
  let biome;
  try {
    biome = createRequire(join(repoRoot, 'package.json')).resolve('@biomejs/biome/bin/biome');
  } catch {
    console.warn('sync-data: @biomejs/biome not found; files left unformatted');
    return;
  }
  try {
    execFileSync(process.execPath, [biome, 'format', '--write', ...files], { cwd: repoRoot, stdio: 'pipe' });
  } catch (e) {
    process.stderr.write(String(e.stdout ?? ''));
    process.stderr.write(String(e.stderr ?? ''));
    throw e;
  }
}

function main() {
  const check = process.argv.includes('--check');
  const built = buildAll();
  if (check) {
    const stale = [];
    for (const [name, value] of Object.entries(built)) {
      const file = join(dataDir, name);
      const current = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
      if (JSON.stringify(current) !== JSON.stringify(value)) stale.push(name);
    }
    if (stale.length > 0) {
      console.error(`sync-data: stale ${stale.join(', ')}; run node scripts/sync-data.mjs`);
      process.exit(1);
    }
    return;
  }
  mkdirSync(dataDir, { recursive: true });
  const written = [];
  for (const [name, value] of Object.entries(built)) {
    const file = join(dataDir, name);
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    written.push(file);
  }
  formatWithBiome(written);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
