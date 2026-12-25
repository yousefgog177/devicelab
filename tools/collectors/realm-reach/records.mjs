// Builds research/emulation/realm-reach.json from the raw probe outputs in
// research/emulation/probes/realm-reach-*.json, with one record per browser in the
// M1 profile set (research/pins.json assumedM1ProfileSet) per realm type. Browsers
// without a probe run get status needs-probe and the planned probe.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const REALMS = ['window', 'iframe-same-origin', 'iframe-cross-site', 'iframe-srcdoc', 'iframe-about-blank', 'popup',
  'dedicated-worker', 'nested-dedicated-worker', 'blob-worker', 'shared-worker', 'service-worker', 'audio-worklet', 'paint-worklet'];
const bidi = JSON.parse(await readFile(path.join(RESEARCH, 'emulation', 'bidi-support.json'), 'utf8'));
const pre = bidi.records.find((r) => r.id === 'script.addPreloadScript');
const cdpv = JSON.parse(await readFile(path.join(RESEARCH, 'emulation', 'cdp-protocol-versions.json'), 'utf8'));
const cdpSrc = (id) => cdpv.records.find((r) => r.id === id).sources;

const BROWSERS = [
  { id: 'chrome-159', family: 'chromium', probeLabel: 'chrome-159-win11', mechanism: 'cdp-autoattach' },
  { id: 'edge-159', family: 'chromium', probeLabel: 'edge-159-win11', mechanism: 'cdp-autoattach' },
  { id: 'brave-1.101', family: 'chromium', probeLabel: 'brave-1.101-win11', mechanism: 'cdp-autoattach' },
  { id: 'firefox-162', family: 'gecko', probeLabel: 'firefox-162-win11', mechanism: 'bidi-addPreloadScript' },
  { id: 'safari-27.3', family: 'webkit', probeLabel: 'safari-27.3-macos', mechanism: 'safaridriver', inProfileSet: false },
];
const MECH = {
  'cdp-autoattach': {
    description: 'Browser-level Target.setAutoAttach {autoAttach, waitForDebuggerOnStart, flatten}; on each attachedToTarget: page/iframe -> Page.enable + Page.addScriptToEvaluateOnNewDocument {runImmediately}; worker/shared_worker/worklet -> Runtime.evaluate (awaited); service_worker -> Runtime.evaluate queued without awaiting; then Target.setAutoAttach on the session and Runtime.runIfWaitingForDebugger. Navigation starts from about:blank after the page session is prepared.',
    sources: [...cdpSrc('Target.setAutoAttach'), ...cdpSrc('Page.addScriptToEvaluateOnNewDocument')],
    plannedProbe: 'node tools/collectors/realm-reach/index.mjs <browser exe> <label> on a reference host of each OS (headless=new and headful)',
  },
  'bidi-addPreloadScript': {
    description: 'WebDriver BiDi script.addPreloadScript (optionally with contexts/userContexts) before navigation; worker and worklet reach is what the probe must establish (the spec scopes preload scripts to window realms).',
    sources: pre.sources,
    plannedProbe: 'A BiDi runner (not written in this pass) serving tools/collectors/realm-reach/pages/ and calling script.addPreloadScript, then reading the same /report sink and paint-worklet pixel, against Firefox 162 on Windows 11 and Ubuntu 24.04',
  },
  safaridriver: {
    description: 'safaridriver (WebDriver classic) has no preload-script command; the pinned WebKit tag (WebKit-7625.2.8.18.3) declares BiDi script.addPreloadScript behind ENABLE(WEBDRIVER_BIDI), whether shipping Safari enables it is unknown.',
    sources: pre.sources.filter((s) => s.repo === 'WebKit/WebKit').length ? pre.sources.filter((s) => s.repo === 'WebKit/WebKit') : pre.sources,
    plannedProbe: 'On macOS with Safari 27.3: check safaridriver BiDi availability (webSocketUrl capability); if present, run the BiDi runner; otherwise record "no preload mechanism"',
  },
};

const probes = {};
for (const f of (await readdir(path.join(RESEARCH, 'emulation', 'probes'))).filter((f) => f.startsWith('realm-reach-'))) {
  const j = JSON.parse(await readFile(path.join(RESEARCH, 'emulation', 'probes', f), 'utf8'));
  probes[j.label] = { file: `research/emulation/probes/${f}`, data: j };
}

const records = [];
for (const b of BROWSERS) {
  const p = probes[b.probeLabel];
  const m = MECH[b.mechanism];
  for (const realm of REALMS) {
    const base = { id: `${b.id}:${realm}`, browser: b.id, family: b.family, realm, mechanism: b.mechanism, mechanismDescription: m.description, inProfileSet: b.inProfileSet !== false };
    if (p) {
      const withPre = p.data.results.find((r) => r.variant === 'cdp-autoattach-preload')?.realms[realm];
      const baseline = p.data.results.find((r) => r.variant === 'baseline-no-preload')?.realms[realm];
      const valid = baseline && baseline.preloadFirst === false;
      records.push({ ...base, status: withPre?.preloadFirst === true && valid ? 'reached' : withPre?.preloadFirst === false ? 'not-reached' : 'inconclusive',
        preloadBeforeFirstStatement: withPre?.preloadFirst ?? null, baselineValid: !!valid,
        conditions: { host: p.data.host, headless: p.data.headless, browserVersion: p.data.results[0]?.browser, runs: 1, date: p.data.date },
        sources: [{ kind: 'probe', run: p.file, host: p.data.host }, ...m.sources], review: 'draft' });
    } else {
      records.push({ ...base, status: 'needs-probe', preloadBeforeFirstStatement: null, plannedProbe: m.plannedProbe, testPage: 'tools/collectors/realm-reach/pages/index.html', sources: m.sources, review: 'draft' });
    }
  }
}
await writeRecords('emulation/realm-reach.json', { collector: 'realm-reach', revision: 'probe pages tools/collectors/realm-reach/pages/', generated: CHECKED,
  testPages: { index: 'tools/collectors/realm-reach/pages/index.html', realms: REALMS,
    criterion: 'Each realm evaluates `typeof self.__devicelabPreload !== "undefined"` as its first statement and reports it (fetch to /report; the audio worklet reports through its AudioWorkletNode port; the paint worklet paints green/red and the runner reads the pixel from a screenshot). A baseline run with no preload must report false everywhere for the result to count.' } }, records);
console.log(`realm-reach: ${records.length} records;`, records.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {}));
