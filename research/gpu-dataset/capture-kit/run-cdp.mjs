// devicelab GPU capture kit, runner v0.3.0 (Phase 0).
// Launches a locally installed Chromium-family browser with a fresh profile, reads Browser.getVersion and
// SystemInfo.getInfo over CDP (layer C decisions and the GPU process's video tables), runs probe.html, and
// (with --native) adds a small native part (nvidia-smi, vulkaninfo --summary; on Windows also the display-class
// registry key, DXGI adapters with their D3D11 feature level, and the OS build and UBR). Writes one capture document
// that validates against research/schemas/gpu-dataset-capture.schema.json (schemaVersion 0.2.1), plus the scene PNGs.
// With --scenes (kit 0.3.0) it also renders the DOM reference scenes of reference/scenes/manifest.json from
// capture-kit/scenes/ by screenshot (scenes.mjs) and writes schemaVersion 0.3.0 with a renders section; without
// --scenes the output is the 0.2.1 capture, unchanged.
//
// Host GPU and profile (kit 0.2.1):
//   metadata.host.gpu  the real host GPU, from a source an devicelab profile cannot relabel: with --native the Windows
//                      registry and DXGI (cross-checked with nvidia-smi and vulkaninfo); otherwise the CDP SystemInfo
//                      device list of the session when it has no profile switch, or of a short preflight launch of the
//                      same browser without the profile switches when it has one. The source is recorded.
//   metadata.profile   with --switch=--envbuild-profile=<file> (or --envbuild-gpu-profile=<base64>): the profile's
//                      record id, the SHA-256 of the file bytes (or of the switch value) and the switch name. The file
//                      path is never recorded; the switch value in metadata.launch.switches is redacted.
//
// Usage:
//   node research/gpu-dataset/capture-kit/run-cdp.mjs --exe "<path to msedge/chrome/brave.exe>" --browser edge
//        [--out research/gpu-dataset/pilot/captures] [--headed] [--native] [--host-label dev-win11-local]
//        [--switch=--use-angle=d3d11 ...] [--serve] [--mode quick|perf]
//        [--scenes[=<id>,<id>...]] [--gpu-path hardware|software] [--dpr 1,1.5] [--no-probe] [--manifest <file>]
//        [--enforcement [--enforcement-profile <profile.json>]]
//
// --serve   serve the page from serve.mjs on http://127.0.0.1:<free port> with COOP/COEP, so the page is
//           cross-origin isolated (fine-grained timers for layer D). Without it the page loads from file://.
// --mode    quick (default, whole page run well under 30 s) or perf (more warm-up and repetitions for layer D).
// --scenes  render the DOM scenes (all, or the listed manifest ids) at each manifest DPR after the probe page, in the
//           same tab: Emulation.setDeviceMetricsOverride (manifest viewport, deviceScaleFactor = DPR), wait for
//           document.fonts.ready and two frames, Page.captureScreenshot (PNG, fromSurface) until three consecutive
//           shots about 250 ms apart decode to the same pixels (scenes.mjs SETTLE); records the RGBA SHA-256, the platform fonts used (CSS.getPlatformFontsForNode)
//           and the manifest captureRecord fields. PNGs go to <out>/<captureId>/render/.
// --enforcement  (kit 0.2.3) the page also runs the limit-enforcement probes of COMPARE.md and writes
//           browserCapture.layers.enforcement. Limit values: the profile fields when the runner has a profile (the
//           --envbuild-profile / --envbuild-gpu-profile switch, or --enforcement-profile <file> for a browser launched
//           without one), injected before the page loads (Page.addScriptToEvaluateOnNewDocument); otherwise the
//           values the page itself reported. Without --enforcement the page load and output are unchanged.
// --gpu-path software  adds the manifest's Chromium software-path switch (captureRecord.softwarePath.chromium.switch,
//           --disable-gpu-rasterization; status partial: compositing may stay on the GPU). Default hardware.
// --dpr     override the manifest DPR list (comma separated). --no-probe skips the probe page (scenes only;
//           browserCapture is null). --manifest  another manifest file (default reference/scenes/manifest.json).
//
// Privacy: the runner writes only the allow-listed fields below. It never records the command line, user-data
// directory, machine name, user name, devicelab profile path, adapter LUIDs, PCI instance paths, GPU serials or UUIDs.
// The capture document, the profile switch handling, the switch redaction and the native part live in assemble.mjs
// (shared with devicelab's launch() session capture, packages/devicelab/src/capture.ts); it is one of the kit files
// (kit.files, kit.buildSha256). The capture format is unchanged by the move.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleCapture, KIT_FILES, native, PROFILE_SWITCH, profileOfSwitches, profileTextOfSwitch, SCENE_WARMUP_MS } from './assemble.mjs';
import { startServer } from './serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(k);
const exe = opt('--exe'); const browserName = opt('--browser', 'edge');
const outDir = path.resolve(opt('--out', path.join(here, '..', 'pilot', 'captures')));
const hostLabel = opt('--host-label', 'dev-win11-local');
const extraSwitches = args.filter((a) => a.startsWith('--switch=')).map((a) => a.slice('--switch='.length));
const headless = !flag('--headed');
// --reference (owner approved this host as the Blackwell reference host, 2026-12-25; phase0-plan §4.2, §8.1):
// requires a headed browser, the loopback COOP/COEP server and native tools; records the conditions it checked.
const referenceRun = flag('--reference');
let referenceConditions = null;
if (referenceRun) {
  if (flag('--headed') === false || !flag('--serve') || !flag('--native')) { console.error('--reference needs --headed --serve --native'); process.exit(2); }
  const { execFileSync: xf } = await import('node:child_process');
  let smi = null;
  try {
    const q = xf('nvidia-smi', ['--query-gpu=clocks.gr,clocks.max.graphics,clocks.applications.graphics,utilization.gpu,temperature.gpu,pstate', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 20000 }).trim().split(',').map((x) => x.trim());
    smi = { currentGraphicsClockMHz: +q[0], maxGraphicsClockMHz: +q[1], applicationsGraphicsClockMHz: +q[2], utilizationGpuPercent: +q[3], temperatureC: +q[4], pstate: q[5] };
  } catch { /* not NVIDIA */ }
  const pins = JSON.parse((await import('node:fs')).readFileSync(path.join(here, '..', '..', 'pins.json'), 'utf8'));
  referenceConditions = { gpuBeforeRun: smi, gpuIdleBeforeRun: smi ? smi.utilizationGpuPercent <= 5 : null, clockLockRequestedMHz: opt('--locked-clock-mhz') ? +opt('--locked-clock-mhz') : null, ownerConfirmedIdle: flag('--owner-confirmed-idle'), pins };
}
const serve = flag('--serve');
const mode = opt('--mode', 'quick') === 'perf' ? 'perf' : 'quick';
const scenesArg = args.find((a) => a === '--scenes' || a.startsWith('--scenes='));
const sceneMode = !!scenesArg;
const sceneFilter = scenesArg?.startsWith('--scenes=') && scenesArg.slice(9) !== 'all' ? scenesArg.slice(9).split(',').filter(Boolean) : null;
const gpuPath = opt('--gpu-path', 'hardware');
const dprOverride = opt('--dpr') ? opt('--dpr').split(',').map(Number) : null;
const noProbe = flag('--no-probe');
const enforcementRun = flag('--enforcement');
const enforcementProfileFile = opt('--enforcement-profile');
if (enforcementProfileFile && !enforcementRun) { console.error('--enforcement-profile needs --enforcement'); process.exit(2); }
const manifestFile = path.resolve(opt('--manifest', path.join(here, '..', '..', '..', 'reference', 'scenes', 'manifest.json')));
if (!exe) { console.error('missing --exe'); process.exit(2); }
if (!['hardware', 'software'].includes(gpuPath)) { console.error('--gpu-path must be hardware or software'); process.exit(2); }
if (dprOverride && dprOverride.some((d) => !(d > 0))) { console.error('--dpr takes positive numbers, comma separated'); process.exit(2); }
if (noProbe && !sceneMode) { console.error('--no-probe needs --scenes'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// --scenes: the scene module and pages are part of the kit build
const sc = sceneMode ? await import('./scenes.mjs') : null;
const manifestInfo = sc ? sc.loadManifest(manifestFile) : null;
const scenePlan = sc ? sc.planScenes(manifestInfo.manifest, { filter: sceneFilter, dprOverride, gpuPath }) : null;
const kitFiles = sc ? [...KIT_FILES, 'scenes.mjs', ...[...new Set(scenePlan.plan.map((p) => p.page))].sort().map((p) => `scenes/${p}`)] : KIT_FILES;
const softwareSwitch = manifestInfo?.manifest?.captureRecord?.softwarePath?.chromium?.switch ?? '--disable-gpu-rasterization';
const gpuPathSwitches = gpuPath === 'software' ? [softwareSwitch] : [];

// ---------- optional loopback server (cross-origin isolation without HTTPS) ----------
const srv = serve ? await startServer() : null;
const pageQuery = `?mode=${mode}${enforcementRun ? '&enforcement=1' : ''}`;
const pageUrl = srv ? `${srv.origin}/probe.html${pageQuery}` : `${pathToFileURL(path.join(here, 'probe.html')).href}${pageQuery}`;

// ---------- devicelab profile switch (assemble.mjs: record id and SHA-256, never the path) ----------
const profileSwitches = extraSwitches.filter((s) => PROFILE_SWITCH.test(s));
const profile = profileOfSwitches(extraSwitches);
// --enforcement: the profile fields the probes need (limits, extension and feature lists), from --enforcement-profile or
// the profile switch; injected into the page, never written to the capture beyond the record id
const ENFORCEMENT_FIELD = /^(webgl[12]\.(params\.|extensions$|renderbufferSampleCounts$)|webgpu\.(limits\.|features$))/;
function enforcementProfile() {
  let text = null;
  try {
    if (enforcementProfileFile) text = readFileSync(enforcementProfileFile, 'utf8');
    else if (profileSwitches.length) text = profileTextOfSwitch(profileSwitches[profileSwitches.length - 1]);
    if (text === null) return null;
    const p = JSON.parse(text); const g = p.gpu ?? p; if (!g.fields || typeof g.fields !== 'object') return null;
    return { record: typeof g.record === 'string' ? g.record : null, source: enforcementProfileFile ? '--enforcement-profile' : 'profile switch', fields: Object.fromEntries(Object.entries(g.fields).filter(([k]) => ENFORCEMENT_FIELD.test(k))) };
  } catch (e) { console.error(`enforcement profile not readable (${e.code ?? e.name}); probes use the page's reported values`); return null; }
}
const enfProfile = enforcementRun ? enforcementProfile() : null;

// ---------- launch ----------
const baseSwitches = [...(headless ? ['--headless=new'] : []), '--no-first-run', '--no-default-browser-check'];
const switches = [...baseSwitches, ...extraSwitches, ...gpuPathSwitches.filter((s) => !extraSwitches.includes(s))];
async function launch(sw) {
  const port = 9400 + Math.floor(Math.random() * 400);
  const udd = mkdtempSync(path.join(os.tmpdir(), 'devicelab-capture-'));
  const proc = spawn(exe, [...sw, `--remote-debugging-port=${port}`, `--user-data-dir=${udd}`, 'about:blank'], { stdio: 'ignore' });
  const close = async (wsock) => { try { wsock?.close(); } catch { /* closed */ } proc.kill(); await sleep(1500); try { rmSync(udd, { recursive: true, force: true }); } catch { /* locked files */ } };
  let ver;
  for (let i = 0; i < 80 && !ver; i++) { await sleep(250); try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { /* not up yet */ } }
  if (!ver) { await close(); return null; }
  const wsock = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => wsock.addEventListener('open', r));
  let n = 0; const pending = new Map();
  wsock.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++n; pending.set(i, r); wsock.send(JSON.stringify({ id: i, method, params, sessionId })); });
  return { send, close: () => close(wsock) };
}

// ---------- native part (before the browser runs, so the profile cannot affect it) ----------
const nat = flag('--native') ? native() : null;

// ---------- preflight: real host GPU from the browser itself, without the profile ----------
// Needed only when the session is profiled (its SystemInfo shows the profile identity) and no native source found the
// host GPU. Same browser and switches minus the profile switches; only SystemInfo.getInfo is read.
let preflight = null;
if (profile && !nat?.hostGpu?.pciDevice) {
  const b = await launch(switches.filter((s) => !PROFILE_SWITCH.test(s)));
  if (b) { preflight = (await b.send('SystemInfo.getInfo')).result?.gpu ?? null; await b.close(); }
}

const b = await launch(switches);
const launchedAt = Date.now();
if (!b) { console.error('browser did not expose CDP'); if (srv) await srv.close(); process.exit(1); }
const { send } = b;
const bv = (await send('Browser.getVersion')).result;
const si = (await send('SystemInfo.getInfo')).result?.gpu ?? null;

// ---------- run the page ----------
const injectProfile = !noProbe && !!enfProfile;
const t = await send('Target.createTarget', { url: noProbe || injectProfile ? 'about:blank' : pageUrl });
const sid = (await send('Target.attachToTarget', { targetId: t.result.targetId, flatten: true })).result.sessionId;
if (injectProfile) {
  // --enforcement with a profile: the values are in place before kit.js runs
  await send('Page.enable', {}, sid);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__devicelabEnforcementProfile = ${JSON.stringify({ record: enfProfile.record, fields: enfProfile.fields })};` }, sid);
  await send('Page.navigate', { url: pageUrl }, sid);
  for (let i = 0; i < 40; i++) { await sleep(250); const r = await send('Runtime.evaluate', { expression: 'typeof window.__devicelabCapture', returnByValue: true }, sid); if (r?.result?.result?.value === 'object') break; }
}
let page = null, pageError = null;
if (!noProbe) {
  await sleep(1000);
  const ev = await Promise.race([
    send('Runtime.evaluate', { expression: 'window.__devicelabCapture', awaitPromise: true, returnByValue: true }, sid),
    sleep(240000).then(() => ({ timeout: true })),
  ]);
  page = ev?.result?.result?.value ?? null;
  pageError = ev.timeout ? 'timeout after 240 s' : ev?.result?.exceptionDetails ? JSON.stringify(ev.result.exceptionDetails).slice(0, 2000) : null;
}
// ---------- DOM scenes (kit 0.3.0), same tab, after the probe page ----------
const scenesT0 = Date.now();
let rendered = null; const renderDir = sc ? mkdtempSync(path.join(os.tmpdir(), 'devicelab-render-')) : null;
if (sc) {
  // warm-up: Edge 159 headless repaints every page once about 3 s after launch (native-theme and scrollbar parts
  // change for a few frames), so the first scene starts at least SCENE_WARMUP_MS after launch
  const since = Date.now() - launchedAt; if (since < SCENE_WARMUP_MS) await sleep(SCENE_WARMUP_MS - since);
  const sceneUrl = (p) => (srv ? `${srv.origin}/scenes/${p}` : pathToFileURL(path.join(sc.SCENES_DIR, p)).href);
  rendered = await sc.renderScenes({ send, sid, plan: scenePlan.plan, pageUrl: sceneUrl, sceneDir: renderDir, pngPrefix: 'render', gpuPath, log: (m) => console.error(m) });
}
await b.close(); if (srv) await srv.close();

// ---------- assemble (assemble.mjs) ----------
const { doc, captureId, hostGpu, osPatch, angleBackend, renderer: ur } = assembleCapture({
  bv, si, probe: !noProbe, page, pageError, rendered, renderDir, nat, preflight, profile, switches, headless, hostLabel, browserName, mode, gpuPath, gpuPathSwitches,
  scenes: sc ? { sc, plan: scenePlan, manifestInfo, manifestFile, filter: sceneFilter, dprOverride } : null,
  enforcement: enforcementRun ? { requested: true, profile: enfProfile } : null,
  pageOrigin: srv ? 'http-loopback-coop-coep' : 'file',
  label: referenceRun ? referenceLabel() : undefined,
  assetsDir: outDir, kitFiles, repoRoot: path.join(here, '..', '..', '..'),
});
function referenceLabel() {
  const rc = referenceConditions; const pinBrowser = rc?.pins?.browsers?.[browserName];
  const pinned = pinBrowser?.stable ?? pinBrowser?.version ?? null; const running = bv.product.split('/')[1];
  const parts = [
    'Reference capture on the owner-approved Blackwell reference host (phase0-plan §4.2, §8.1)',
    rc?.clockLockRequestedMHz ? `GPU clocks locked by the owner to ${rc.clockLockRequestedMHz} MHz (nvidia-smi --lock-gpu-clocks); measured ${rc?.gpuBeforeRun?.currentGraphicsClockMHz ?? '?'} MHz before the run` : 'GPU clock lock not recorded',
    rc?.gpuIdleBeforeRun === true ? `GPU idle before the run (${rc.gpuBeforeRun.utilizationGpuPercent}% utilisation)` : rc?.gpuIdleBeforeRun === false ? `GPU NOT idle before the run (${rc.gpuBeforeRun.utilizationGpuPercent}% utilisation)` : 'GPU idleness not measured',
    rc?.ownerConfirmedIdle ? 'owner confirmed the PC idle' : 'owner idle confirmation not recorded',
    'headed browser, page served from 127.0.0.1 with COOP/COEP',
    `${mode} mode`,
    browserName === 'brave' ? `Brave reports its Chromium version (${running}) over CDP; pinned Brave product version is ${pinned ?? 'unknown'}` : pinned ? (pinned === running ? `browser version equals research/pins.json (${pinned})` : `browser version ${running} differs from research/pins.json (${pinned}); the installed browser updated after the pins were set`) : 'no pin for this browser in research/pins.json',
  ];
  return { reference: true, note: parts.join('; ') + '.' };
}
mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `${captureId}.json`);
writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
console.log(JSON.stringify({ file, renderer: ur, angleBackend, ...(rendered ? { scenes: { rendered: rendered.scenes.length, errors: rendered.errors.length, unstable: rendered.scenes.filter((x) => !x.screenshot.stable).map((x) => x.key), gpuPath, totalMs: rendered.totalMs, runnerMs: Date.now() - scenesT0 } } : {}), hostGpu: `${hostGpu.pciVendor}:${hostGpu.pciDevice} ${hostGpu.driverVersion} FL ${hostGpu.d3d11FeatureLevel} [${hostGpu.source}]`, osPatch: osPatch?.full ?? null, profile: profile ? `${profile.switch} ${profile.recordId} ${profile.sha256?.slice(0, 12)}` : null, mode, ...(enforcementRun ? { enforcement: page?.layers?.enforcement ? { probes: page.layers.enforcement.probes.length, valuesFrom: page.layers.enforcement.valuesFrom, ms: page.layers.enforcement.totalMs } : 'missing' } : {}), crossOriginIsolated: page?.crossOriginIsolated, totalMs: page?.totalMs, errors: page?.errors, pageError }));
process.exit(0);
