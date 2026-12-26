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
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startServer } from './serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const KIT_FILES = ['kit.js', 'probe.html', 'run-cdp.mjs', 'serve.mjs'];
const KIT_VERSION = '0.2.4'; // page kit (kit.js) version; quick/perf captures keep it
const SCENES_KIT_VERSION = '0.3.0'; // kit version of --scenes captures (runner + scene pages)
const SCENE_WARMUP_MS = 5000;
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
const SCHEMA_VERSION = sceneMode ? '0.3.0' : '0.2.1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// --scenes: the scene module and pages are part of the kit build
const sc = sceneMode ? await import('./scenes.mjs') : null;
const manifestInfo = sc ? sc.loadManifest(manifestFile) : null;
const scenePlan = sc ? sc.planScenes(manifestInfo.manifest, { filter: sceneFilter, dprOverride, gpuPath }) : null;
const kitFiles = sc ? [...KIT_FILES, 'scenes.mjs', ...[...new Set(scenePlan.plan.map((p) => p.page))].sort().map((p) => `scenes/${p}`)] : KIT_FILES;
const kitBuild = sha256(Buffer.concat(kitFiles.map((f) => readFileSync(path.join(here, f)))));
const softwareSwitch = manifestInfo?.manifest?.captureRecord?.softwarePath?.chromium?.switch ?? '--disable-gpu-rasterization';
const gpuPathSwitches = gpuPath === 'software' ? [softwareSwitch] : [];

// ---------- optional loopback server (cross-origin isolation without HTTPS) ----------
const srv = serve ? await startServer() : null;
const pageQuery = `?mode=${mode}${enforcementRun ? '&enforcement=1' : ''}`;
const pageUrl = srv ? `${srv.origin}/probe.html${pageQuery}` : `${pathToFileURL(path.join(here, 'probe.html')).href}${pageQuery}`;

// ---------- devicelab profile switch ----------
// The patched build reads --envbuild-*; --devicelab-* is accepted for a future build that uses the new prefix.
const PROFILE_SWITCH = /^(--(?:envbuild|devicelab)-(?:gpu-)?profile)=(.*)$/s;
const REDACTED = '<redacted: see metadata.profile>';
function profileInfo(sw) {
  const m = PROFILE_SWITCH.exec(sw); const name = m[1]; const value = m[2].replace(/^"(.*)"$/s, '$1');
  const info = { switch: name, recordId: null, sha256: null };
  try {
    let text;
    if (name === '--envbuild-profile' || name === '--devicelab-profile') { const bytes = readFileSync(value); info.sha256 = sha256(bytes); info.sha256Of = 'profile file bytes'; text = bytes.toString('utf8'); }
    else { info.sha256 = sha256(Buffer.from(value, 'utf8')); info.sha256Of = 'switch value'; text = Buffer.from(value, 'base64').toString('utf8'); }
    const p = JSON.parse(text); const g = p.gpu ?? p; // a file is {devicelabProfile, gpu: {record, backends, fields}}; the inline value is {backends, fields}
    info.recordId = typeof g.record === 'string' ? g.record : null;
    const version = p.devicelabProfile ?? p.envbuildProfile;
    info.devicelabProfile = Number.isInteger(version) ? version : null;
    info.fieldCount = g.fields && typeof g.fields === 'object' ? Object.keys(g.fields).length : null;
    info.backends = g.backends ? { webgl: g.backends.webgl ?? null, webgpu: g.backends.webgpu ?? null } : null;
  } catch (e) { info.error = `profile not readable or not JSON (${e.code ?? e.name})`; } // the message could contain the path
  return info;
}
const profileSwitches = extraSwitches.filter((s) => PROFILE_SWITCH.test(s));
const profile = profileSwitches.length ? profileInfo(profileSwitches[profileSwitches.length - 1]) : null;
// --enforcement: the profile fields the probes need (limits, extension and feature lists), from --enforcement-profile or
// the profile switch; injected into the page, never written to the capture beyond the record id
const ENFORCEMENT_FIELD = /^(webgl[12]\.(params\.|extensions$|renderbufferSampleCounts$)|webgpu\.(limits\.|features$))/;
function enforcementProfile() {
  let text = null;
  try {
    if (enforcementProfileFile) text = readFileSync(enforcementProfileFile, 'utf8');
    else if (profileSwitches.length) { const m = PROFILE_SWITCH.exec(profileSwitches[profileSwitches.length - 1]); const v = m[2].replace(/^"(.*)"$/s, '$1'); text = /-profile$/.test(m[1]) && !/-gpu-profile$/.test(m[1]) ? readFileSync(v, 'utf8') : Buffer.from(v, 'base64').toString('utf8'); }
    if (text === null) return null;
    const p = JSON.parse(text); const g = p.gpu ?? p; if (!g.fields || typeof g.fields !== 'object') return null;
    return { record: typeof g.record === 'string' ? g.record : null, source: enforcementProfileFile ? '--enforcement-profile' : 'profile switch', fields: Object.fromEntries(Object.entries(g.fields).filter(([k]) => ENFORCEMENT_FIELD.test(k))) };
  } catch (e) { console.error(`enforcement profile not readable (${e.code ?? e.name}); probes use the page's reported values`); return null; }
}
const enfProfile = enforcementRun ? enforcementProfile() : null;
const recordedSwitch = (s) => { const m = PROFILE_SWITCH.exec(s); return m ? `${m[1]}=${REDACTED}` : s; };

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

// ---------- native part ----------
function native() {
  const n = { tools: {} };
  try {
    const q = 'name,driver_version,memory.total,clocks.max.graphics,clocks.max.memory,pcie.link.gen.max,pcie.link.width.max,power.limit';
    const line = execFileSync('nvidia-smi', [`--query-gpu=${q}`, '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 20000 }).trim().split('\n')[0];
    const [name, drv, mem, gclk, mclk, gen, width, power] = line.split(',').map((s) => s.trim());
    n.tools.nvidiaSmi = { name, driverVersion: drv, memoryTotalMiB: +mem, maxGraphicsClockMHz: +gclk, maxMemoryClockMHz: +mclk, pcieGenMax: +gen, pcieWidthMax: +width, powerLimitW: +power };
  } catch (e) { n.tools.nvidiaSmi = { error: 'not available' }; }
  try {
    const s = execFileSync('vulkaninfo', ['--summary'], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    const devs = s.split(/GPU\d+:/).slice(1).map((blk) => {
      const g = (k) => (new RegExp(`\\b${k}\\s*=\\s*(.+)`).exec(blk) || [])[1]?.trim();
      return { apiVersion: g('apiVersion'), driverVersion: g('driverVersion'), vendorID: g('vendorID'), deviceID: g('deviceID'), deviceType: g('deviceType'), deviceName: g('deviceName'), driverID: g('driverID'), driverName: g('driverName'), driverInfo: g('driverInfo'), conformanceVersion: g('conformanceVersion') };
    });
    const inst = (/Vulkan Instance Version:\s*(\S+)/.exec(s) || [])[1];
    n.tools.vulkaninfo = { instanceVersion: inst, devices: devs, excluded: ['deviceUUID', 'driverUUID', 'deviceLUID'] };
  } catch (e) { n.tools.vulkaninfo = { error: 'not available' }; }
  if (os.type() === 'Windows_NT') n.tools.windows = windowsNative();
  n.hostGpu = chooseNativeHost(n.tools);
  n.planned = ['D3D11 CheckFormatSupport table (native helper, not in v0.2.1)', 'D3D12 options (CheckFeatureSupport) for Dawn', 'full vulkaninfo --json minus identifiers'];
  return n;
}

// Windows: OS build and UBR, display-class registry entries and DXGI adapters with their D3D11 feature level, in one
// PowerShell call (about 1.5 s). The registry gives the driver version in the GPUInfo format and the PCI ids from
// MatchingDeviceId (no instance path); DXGI gives adapter order, subsystem, revision and the feature level, created like
// Chromium's CollectD3D11FeatureInfo (D3D_DRIVER_TYPE_UNKNOWN, levels 12_1..9_1). Adapter LUIDs are not read out.
function windowsNative() {
  const ps = String.raw`$ErrorActionPreference = 'Stop'
$T = [string][char]9
try { $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'; Write-Output (@('OS', $cv.CurrentMajorVersionNumber, $cv.CurrentMinorVersionNumber, $cv.CurrentBuild, $cv.UBR, $cv.DisplayVersion) -join $T) } catch { Write-Output 'OSERR' }
Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | ForEach-Object { try { $p = Get-ItemProperty $_.PSPath -ErrorAction Stop; if ($p.MatchingDeviceId) { Write-Output (@('REG', $p.MatchingDeviceId, $p.DriverVersion, $p.DriverDesc, $p.ProviderName) -join $T) } } catch { } }
try {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class DeviceLabDxgi {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DXGI_ADAPTER_DESC { [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description; public uint VendorId, DeviceId, SubSysId, Revision; public UIntPtr DedicatedVideoMemory, DedicatedSystemMemory, SharedSystemMemory; public uint LuidLow; public int LuidHigh; }
  [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDXGIFactory1 { void p0(); void p1(); void p2(); void p3(); [PreserveSig] int EnumAdapters(uint i, out IntPtr a); }
  [ComImport, Guid("2411e7e1-12ac-4ccf-bd14-9798e8534dc0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDXGIAdapter { void p0(); void p1(); void p2(); void p3(); void p4(); [PreserveSig] int GetDesc(out DXGI_ADAPTER_DESC d); }
  [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IDXGIFactory1 f);
  [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr sw, uint flags, int[] levels, uint n, uint sdk, out IntPtr dev, out int level, IntPtr ctx);
  public static string Run() {
    Guid g = typeof(IDXGIFactory1).GUID; IDXGIFactory1 f; if (CreateDXGIFactory1(ref g, out f) < 0) return "DXGIERR";
    int[] levels = { 0xc100, 0xc000, 0xb100, 0xb000, 0xa100, 0xa000, 0x9300, 0x9200, 0x9100 };
    var sb = new System.Text.StringBuilder();
    for (uint i = 0; ; i++) {
      IntPtr p; if (f.EnumAdapters(i, out p) < 0) break;
      var a = (IDXGIAdapter)Marshal.GetObjectForIUnknown(p); DXGI_ADAPTER_DESC d; a.GetDesc(out d);
      IntPtr dev; int lvl = 0; int r = D3D11CreateDevice(p, 0, IntPtr.Zero, 0, levels, (uint)levels.Length, 7, out dev, out lvl, IntPtr.Zero);
      if (r >= 0 && dev != IntPtr.Zero) Marshal.Release(dev); else lvl = 0;
      sb.AppendFormat("DXGI\t{0}\t{1:x4}\t{2:x4}\t{3:x8}\t{4}\t{5:x}\t{6}\n", i, d.VendorId, d.DeviceId, d.SubSysId, d.Revision, lvl, d.Description);
      Marshal.Release(p);
    }
    return sb.ToString();
  }
}
'@
Write-Output ([DeviceLabDxgi]::Run())
} catch { Write-Output "DXGIERR" }
`;
  const w = { source: 'PowerShell: HKLM Windows NT\\CurrentVersion, display-class registry key {4d36e968-...}, DXGI EnumAdapters + D3D11CreateDevice', display: [], dxgi: [] };
  let out;
  try { out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return { error: 'PowerShell not available or failed' }; }
  for (const line of out.split(/\r?\n/)) {
    const c = line.split('\t');
    if (c[0] === 'OS' && c.length >= 6) w.version = { major: +c[1] || null, minor: +c[2] || 0, build: c[3] || null, ubr: /^\d+$/.test(c[4]) ? +c[4] : null, displayVersion: c[5] || null };
    else if (c[0] === 'OSERR') w.versionError = 'registry read failed';
    else if (c[0] === 'REG') {
      // MatchingDeviceId is the hardware id the driver matched (pci\ven_XXXX&dev_YYYY[&subsys_...][&rev_..]); only the ids are kept
      const id = c[1].toLowerCase(); const g = (k, n) => (new RegExp(`${k}_([0-9a-f]{${n}})`).exec(id) || [])[1];
      const ven = g('ven', 4), dev = g('dev', 4), sub = g('subsys', 8), rev = g('rev', 2);
      w.display.push({ pciVendor: ven ? '0x' + ven : null, pciDevice: dev ? '0x' + dev : null, ...(sub ? { subSysId: '0x' + sub } : {}), ...(rev ? { revision: parseInt(rev, 16) } : {}), driverVersion: c[2] || null, driverDesc: c[3] || null, provider: c[4] || null });
    } else if (c[0] === 'DXGI' && c.length >= 8) {
      const lvl = parseInt(c[6], 16);
      w.dxgi.push({ index: +c[1], pciVendor: '0x' + c[2], pciDevice: '0x' + c[3], subSysId: '0x' + c[4], revision: +c[5], d3d11FeatureLevel: lvl ? `${(lvl >> 12) & 0xf}.${(lvl >> 8) & 0xf}` : null, name: c.slice(7).join('\t').trim() || null });
    } else if (c[0] === 'DXGIERR') w.dxgiError = 'DXGI enumeration failed';
  }
  return w;
}
// Host GPU from native sources: DXGI adapter order (the first hardware adapter is the one Chromium uses by default),
// driver version from the display-class registry entry of the same PCI ids; vulkaninfo alone on other systems.
function chooseNativeHost(tools) {
  const w = tools.windows; const vk = tools.vulkaninfo?.devices ?? []; const smi = tools.nvidiaSmi;
  const vkHex = (s) => (s ? '0x' + parseInt(s, s.startsWith('0x') ? 16 : 10).toString(16).padStart(4, '0') : null);
  let h = null;
  const hw = w?.dxgi?.find((a) => a.pciVendor !== '0x1414');
  if (hw) {
    const reg = w.display.find((d) => d.pciVendor === hw.pciVendor && d.pciDevice === hw.pciDevice);
    h = { source: 'native', sourceDetail: 'DXGI adapter enumeration (first non-software adapter) and the display-class registry entry with the same PCI ids (driver version)', pciVendor: hw.pciVendor, pciDevice: hw.pciDevice, subSysId: hw.subSysId, revision: hw.revision, driverVendor: reg?.provider ?? null, driverVersion: reg?.driverVersion ?? null, name: hw.name,
      d3d11FeatureLevel: hw.d3d11FeatureLevel, d3d11FeatureLevelSource: 'native: D3D11CreateDevice on this DXGI adapter (D3D_DRIVER_TYPE_UNKNOWN, levels 12_1..9_1, as Chromium CollectD3D11FeatureInfo)',
      adapters: w.dxgi.map((a) => ({ pciVendor: a.pciVendor, pciDevice: a.pciDevice, subSysId: a.subSysId, revision: a.revision, name: a.name, d3d11FeatureLevel: a.d3d11FeatureLevel })) };
  } else if (w?.display?.length) {
    const reg = w.display.find((d) => d.pciVendor !== '0x1414') ?? w.display[0];
    h = { source: 'native', sourceDetail: 'display-class registry entry (DXGI unavailable)', pciVendor: reg.pciVendor, pciDevice: reg.pciDevice, subSysId: reg.subSysId ?? null, revision: reg.revision ?? null, driverVendor: reg.provider, driverVersion: reg.driverVersion, name: reg.driverDesc, d3d11FeatureLevel: null, d3d11FeatureLevelSource: 'not available: DXGI enumeration failed' };
  } else if (vk[0]?.deviceID) {
    h = { source: 'native', sourceDetail: 'vulkaninfo --summary GPU0', pciVendor: vkHex(vk[0].vendorID), pciDevice: vkHex(vk[0].deviceID), subSysId: null, revision: null, driverVendor: vk[0].driverName ?? null, driverVersion: vk[0].driverInfo ?? vk[0].driverVersion ?? null, name: vk[0].deviceName ?? null, d3d11FeatureLevel: null, d3d11FeatureLevelSource: 'not available on this OS' };
  }
  if (!h) return null;
  const cross = [];
  for (const d of vk) { const v = vkHex(d.vendorID), dv = vkHex(d.deviceID); if (d.deviceType && /CPU/i.test(d.deviceType)) continue; cross.push({ source: 'vulkaninfo', agrees: v === h.pciVendor && dv === h.pciDevice, pciVendor: v, pciDevice: dv, name: d.deviceName ?? null }); }
  if (smi?.name) cross.push({ source: 'nvidia-smi', agrees: h.name ? smi.name.trim() === h.name.trim() : null, name: smi.name, driverVersion: smi.driverVersion ?? null });
  if (cross.length) h.crossCheck = cross;
  return h;
}
// Host GPU from a CDP SystemInfo device list that no profile relabelled (the session without a profile switch, or the
// preflight launch). The first device is the active one.
function cdpHost(info, source, sourceDetail) {
  const d = info?.devices?.[0]; const a = info?.auxAttributes ?? {};
  if (!d) return null;
  const fl = /^D3D (\d+\.\d+)$/.exec(a.dx11FeatureLevel ?? '');
  return { source, sourceDetail, pciVendor: d.vendorId !== undefined ? '0x' + d.vendorId.toString(16).padStart(4, '0') : null, pciDevice: d.deviceId !== undefined ? '0x' + d.deviceId.toString(16).padStart(4, '0') : null, subSysId: d.subSysId ? '0x' + (d.subSysId >>> 0).toString(16).padStart(8, '0') : null, revision: d.revision ?? null, driverVendor: d.driverVendor ?? null, driverVersion: d.driverVersion ?? null, name: d.deviceString || null,
    d3d11FeatureLevel: fl ? fl[1] : null, d3d11FeatureLevelSource: fl ? 'CDP SystemInfo auxAttributes.dx11FeatureLevel (GPUInfo d3d11_feature_level)' : `not recorded: CDP auxAttributes.dx11FeatureLevel is ${a.dx11FeatureLevel === undefined ? 'absent' : JSON.stringify(a.dx11FeatureLevel)}` };
}

// ---------- assemble ----------
const allow = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
const aux = si?.auxAttributes ?? {};
const auxKeys = ['glImplementationParts', 'glVendor', 'glRenderer', 'glVersion', 'directRenderingVersion', 'inProcessGpu', 'passthroughCmdDecoder', 'canSupportThreadedTextureMailbox', 'sandboxed', 'optimus', 'amdSwitchable', 'displayType', 'skiaBackendType', 'visibilityCallbackCalls', 'targetCpuBits', 'videoDecodeAcceleratorSupportedProfile', 'dx11FeatureLevel', 'directMLFeatureLevel', 'driverD3D12FeatureLevel', 'driverVulkanApiVersion', 'hardwareSupportsVulkan', 'dx12FeatureLevel', 'vulkanVersion'];
const devices = (si?.devices ?? []).map((d) => allow(d, ['vendorId', 'deviceId', 'subSysId', 'revision', 'vendorString', 'deviceString', 'driverVendor', 'driverVersion']));
const active = devices[0] ?? {};
const ur = page?.layers?.A?.webgl2?.unmaskedRenderer ?? '';
const angleFromParts = (/angle=(d3d11on12|d3d11|d3d9|vulkan|swiftshader|metal|gles|gl)\b/.exec(aux.glImplementationParts ?? '') || [])[1];
const angleBackend = !ur && angleFromParts ? angleFromParts : /Direct3D11on12/.test(ur) ? 'd3d11on12' : /Direct3D11/.test(ur) ? 'd3d11' : /Vulkan/.test(ur) ? (/SwiftShader/.test(ur) ? 'swiftshader' : 'vulkan') : /OpenGL/.test(ur) ? 'gl' : /Metal/.test(ur) ? 'metal' : 'unknown';
const angleSource = !ur && angleFromParts ? 'parsed from CDP SystemInfo auxAttributes.glImplementationParts (no probe page)' : 'parsed from UNMASKED_RENDERER_WEBGL';
const majorVersion = (bv.product.split('/')[1] || '').split('.')[0];
const VENDOR_SLUG = { 0x10de: 'nvidia', 0x1002: 'amd', 0x8086: 'intel', 0x1414: 'microsoft', 0x5143: 'qualcomm', 0x106b: 'apple' };
const gpuSlug = (page?.layers?.A?.webgpu?.default?.info ? `${page.layers.A.webgpu.default.info.vendor}-${(active.deviceId ?? 0).toString(16)}`
  : active.vendorId !== undefined ? `${VENDOR_SLUG[active.vendorId] ?? active.vendorId.toString(16)}-${(active.deviceId ?? 0).toString(16)}` : 'unknown').toLowerCase();
const date = new Date().toISOString();
const captureId = `cap-${date.slice(0, 10)}-${gpuSlug}-${browserName}${majorVersion}-${angleBackend}${sceneMode ? `-scenes${gpuPath === 'software' ? '-sw' : ''}` : ''}-${date.slice(11, 19).replace(/:/g, '')}`;
// real host GPU: native, else the unprofiled session, else the preflight launch
const unprofiledInfo = profile ? null : si;
let hostGpu = nat?.hostGpu?.pciDevice ? nat.hostGpu
  : unprofiledInfo ? cdpHost(unprofiledInfo, 'cdp-systeminfo-unprofiled', 'CDP SystemInfo.getInfo of this session, launched without an devicelab profile switch, so not relabelled')
  : preflight ? cdpHost(preflight, 'cdp-systeminfo-preflight', 'CDP SystemInfo.getInfo of a separate launch of the same browser and switches without the devicelab profile switch, before the profiled session')
  : null;
if (hostGpu && !hostGpu.d3d11FeatureLevel && hostGpu.source === 'native' && unprofiledInfo) { const c = cdpHost(unprofiledInfo, 'cdp-systeminfo-unprofiled', ''); if (c?.d3d11FeatureLevel) Object.assign(hostGpu, { d3d11FeatureLevel: c.d3d11FeatureLevel, d3d11FeatureLevelSource: c.d3d11FeatureLevelSource }); }
if (!hostGpu) hostGpu = { source: 'unavailable', sourceDetail: profile ? 'profiled session: no native source (--native) and the preflight launch returned no device list' : 'CDP SystemInfo returned no device list', pciVendor: null, pciDevice: null, driverVersion: null, d3d11FeatureLevel: null, d3d11FeatureLevelSource: 'not available' };
// the session's own report, for comparison (relabelled when a profile is applied)
const sessionHex = (v) => (v !== undefined ? '0x' + v.toString(16).padStart(4, '0') : null);
if (hostGpu.source !== 'cdp-systeminfo-unprofiled' && active.vendorId !== undefined) {
  (hostGpu.crossCheck ??= []).push({ source: profile ? 'cdp-systeminfo of this session (profiled: shows the profile identity when the browser applies it)' : 'cdp-systeminfo of this session', agrees: sessionHex(active.vendorId) === hostGpu.pciVendor && sessionHex(active.deviceId) === hostGpu.pciDevice, pciVendor: sessionHex(active.vendorId), pciDevice: sessionHex(active.deviceId), driverVersion: active.driverVersion ?? null });
}
if (nat) delete nat.hostGpu;
const wv = nat?.tools?.windows?.version;
const osPatch = nat ? (wv ? { build: wv.build, ubr: wv.ubr, full: wv.build && wv.ubr != null ? `${wv.major ?? 10}.${wv.minor ?? 0}.${wv.build}.${wv.ubr}` : null, displayVersion: wv.displayVersion, source: 'registry HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion (CurrentBuild, UBR, DisplayVersion)' }
  : os.type() === 'Windows_NT' ? { build: null, ubr: null, full: null, displayVersion: null, source: 'registry HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', error: nat.tools.windows?.error ?? nat.tools.windows?.versionError ?? 'not read' }
  : { build: os.release(), ubr: null, full: os.release(), displayVersion: null, source: 'os.release() (no update revision on this OS)' }) : null;
const sceneDir = path.join(outDir, captureId);
mkdirSync(sceneDir, { recursive: true });
// DOM scene PNGs: moved from the temporary folder into <captureId>/render/
if (rendered) { const rd = path.join(sceneDir, 'render'); mkdirSync(rd, { recursive: true }); for (const s of rendered.scenes) { const f = path.basename(s.png); writeFileSync(path.join(rd, f), readFileSync(path.join(renderDir, f))); s.png = `${captureId}/render/${f}`; } }
if (renderDir) try { rmSync(renderDir, { recursive: true, force: true }); } catch { /* temp folder */ }
for (const s of page?.layers?.pixels?.scenes ?? []) {
  if (s.png?.startsWith('data:image/png;base64,')) { const f = `${s.scene}${s.variantId ? `--${s.variantId}` : ''}.png`; writeFileSync(path.join(sceneDir, f), Buffer.from(s.png.split(',')[1], 'base64')); s.png = `${captureId}/${f}`; }
}
// ---------- renders section (kit 0.3.0, --scenes) ----------
// captureRecord: the manifest's captureRecord.fields for each render, so an entry can be copied into the manifest's
// captures list. sha256 is the RGBA SHA-256 of the decoded screenshot (the PNG bytes are not stable across encoders).
function rendersSection() {
  const fsr = si?.featureStatus ?? {};
  const forcedProfile = switches.map((x) => /^--force-color-profile=(.+)$/.exec(x)?.[1]).filter(Boolean).pop() ?? null;
  const osText = `${os.type() === 'Windows_NT' ? 'windows' : os.type().toLowerCase()}-${osPatch?.full ?? os.release()}`;
  const gpuText = [hostGpu.name, hostGpu.pciVendor && hostGpu.pciDevice ? `(${hostGpu.pciVendor}:${hostGpu.pciDevice})` : null].filter(Boolean).join(' ') || 'unknown';
  for (const s of rendered.scenes) {
    s.captureRecord = { device: hostLabel, os: osText, browser: `${browserName}-${bv.product.split('/')[1]}`, gpu: gpuText, driver: hostGpu.driverVersion ?? 'unknown', gpuPath, dpr: s.dpr, colorProfile: forcedProfile ?? 'not forced (browser default)', switches: switches.map(recordedSwitch), path: s.png, sha256: s.rgbaSha256, capturedAt: s.capturedAt };
  }
  return {
    kitVersion: SCENES_KIT_VERSION, implementation: sc.IMPLEMENTATION,
    manifest: { path: path.relative(path.join(here, '..', '..', '..'), manifestFile).split(path.sep).join('/'), sha256: manifestInfo.sha256, manifestVersion: manifestInfo.manifest.manifestVersion, generated: manifestInfo.manifest.generated },
    gpuPath, gpuPathSwitches, gpuPathNote: gpuPath === 'software' ? (manifestInfo.manifest.captureRecord?.softwarePath?.chromium?.note ?? null) : 'default launch: GPU rasterization and compositing as the browser decides for this GPU',
    featureStatus: { rasterization: fsr.rasterization ?? null, gpu_compositing: fsr.gpu_compositing ?? null, canvas_2d: fsr['2d_canvas'] ?? null },
    colorProfile: forcedProfile ?? 'not forced (browser default)',
    protocol: `first scene at least ${SCENE_WARMUP_MS} ms after browser launch; Emulation.setDeviceMetricsOverride (manifest viewport in CSS px, deviceScaleFactor = DPR, x zoom for layout-zoom), Page.navigate and readyState complete, window.__devicelabScene.ready, document.fonts.ready, two requestAnimationFrame; Page.captureScreenshot (png, fromSurface, viewport only) after ${sc.SETTLE.initialMs} ms, repeated (two frames + ${sc.SETTLE.gapMs} ms apart) until ${sc.SETTLE.run} consecutive shots decode to the same RGBA (at most ${sc.SETTLE.maxShots}); rgbaSha256 = SHA-256 of the decoded 8-bit RGBA rows (PNG decoded with node:zlib); fonts from CSS.getPlatformFontsForNode over each data-fp element and its descendants`,
    selection: sceneFilter ? sceneFilter : 'all DOM scenes',
    dprOverride: dprOverride ?? null,
    scenes: rendered.scenes, skipped: scenePlan.skipped, errors: rendered.errors, totalMs: rendered.totalMs,
  };
}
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
const doc = {
  $schema: '../../../schemas/gpu-dataset-capture.schema.json',
  schemaVersion: SCHEMA_VERSION,
  captureId,
  kit: { version: sceneMode ? SCENES_KIT_VERSION : page?.kitVersion ?? KIT_VERSION, buildSha256: kitBuild, files: kitFiles, signed: false, signatureNote: 'Phase 0 build, not signed. Signed builds are part of the community design.' },
  label: referenceRun ? referenceLabel() : { reference: false, note: `Development-host capture, NOT a reference capture. ${noProbe ? 'No probe page run (--no-probe)' : `One page run (${mode} mode; layer D carries per-benchmark repetition statistics${enforcementRun ? `; enforcement probes with ${enfProfile ? 'profile' : 'reported'} limit values` : ''})`}${rendered ? `, ${rendered.scenes.length} DOM scene renders (${gpuPath} path)` : ''}, ${headless ? 'headless' : 'headed'} browser, page ${srv ? 'served from 127.0.0.1 with COOP/COEP' : 'loaded from file://'}; host not checked for idleness.` },
  consent: { mode: 'owner-run', personalDataCollected: false, uploaded: false },
  metadata: {
    capturedAt: date,
    host: { label: hostLabel, isReference: referenceRun, os: { name: os.type() === 'Windows_NT' ? 'windows' : os.type().toLowerCase(), version: os.release(), arch: os.arch(), ...(osPatch ? { patch: osPatch } : {}) }, cpuModel: os.cpus()[0]?.model?.trim(), gpu: hostGpu },
    browser: { name: browserName, product: bv.product, version: bv.product.split('/')[1], revision: bv.revision, jsVersion: bv.jsVersion, protocolVersion: bv.protocolVersion, userAgent: bv.userAgent },
    launch: { headless, switches: switches.map(recordedSwitch), ...(enforcementRun ? { enforcement: { requested: true, profileValues: enfProfile ? { source: enfProfile.source, recordId: enfProfile.record, fieldCount: Object.keys(enfProfile.fields).length } : null } } : {}), profile: 'fresh temporary user-data-dir, deleted after the run', pageOrigin: srv ? 'http-loopback-coop-coep' : 'file' },
    gpu: { pciVendor: active.vendorId !== undefined ? '0x' + active.vendorId.toString(16).padStart(4, '0') : null, pciDevice: active.deviceId !== undefined ? '0x' + active.deviceId.toString(16).padStart(4, '0') : null, subSysId: active.subSysId ? '0x' + (active.subSysId >>> 0).toString(16).padStart(8, '0') : null, revision: active.revision ?? null, driverVendor: active.driverVendor ?? null, driverVersion: active.driverVersion ?? null },
    ...(profile ? { profile } : {}),
    backend: { angle: angleBackend, angleSource, webgpu: os.type() === 'Windows_NT' ? 'd3d12' : 'unknown', webgpuSource: 'Dawn default backend for Windows in Chromium; not readable from the page', glImplementationParts: aux.glImplementationParts ?? null, skiaBackendType: aux.skiaBackendType ?? null },
  },
  browserCapture: page ? { ...page } : null,
  pageError,
  systemInfo: si ? {
    devices, featureStatus: si.featureStatus ?? null, driverBugWorkarounds: [...(si.driverBugWorkarounds ?? [])].sort(),
    auxAttributes: allow(aux, auxKeys), videoDecoding: si.videoDecoding ?? null, videoEncoding: si.videoEncoding ?? null, imageDecoding: si.imageDecoding ?? null,
  } : null,
  native: nat,
  ...(rendered ? { renders: rendersSection() } : {}),
  sources: [{ kind: 'probe', run: `research/gpu-dataset/pilot/captures/${captureId}.json`, host: hostLabel }],
  review: 'draft',
  privacy: { excluded: ['command line and user-data-dir path', 'debugging and loopback server ports', 'machine and user names', 'adapter LUIDs', 'PCI instance path and GPU serial/UUID', 'Vulkan deviceUUID/driverUUID/deviceLUID', 'devicelab profile file path or switch value (only record id and SHA-256 in metadata.profile)', 'registry hardware id beyond PCI vendor/device/subsystem/revision', 'IP address (nothing is uploaded)'] },
};
mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `${captureId}.json`);
writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
console.log(JSON.stringify({ file, renderer: ur, angleBackend, ...(rendered ? { scenes: { rendered: rendered.scenes.length, errors: rendered.errors.length, unstable: rendered.scenes.filter((x) => !x.screenshot.stable).map((x) => x.key), gpuPath, totalMs: rendered.totalMs, runnerMs: Date.now() - scenesT0 } } : {}), hostGpu: `${hostGpu.pciVendor}:${hostGpu.pciDevice} ${hostGpu.driverVersion} FL ${hostGpu.d3d11FeatureLevel} [${hostGpu.source}]`, osPatch: osPatch?.full ?? null, profile: profile ? `${profile.switch} ${profile.recordId} ${profile.sha256?.slice(0, 12)}` : null, mode, ...(enforcementRun ? { enforcement: page?.layers?.enforcement ? { probes: page.layers.enforcement.probes.length, valuesFrom: page.layers.enforcement.valuesFrom, ms: page.layers.enforcement.totalMs } : 'missing' } : {}), crossOriginIsolated: page?.crossOriginIsolated, totalMs: page?.totalMs, errors: page?.errors, pageError }));
process.exit(0);
