// devicelab GPU capture kit, capture assembly (Node built-ins only).
// The parts of the runner that do not launch a browser: the devicelab profile switch (record id and SHA-256, never the
// path), the switch redaction, the native host part (nvidia-smi, vulkaninfo, Windows registry and DXGI), the host GPU
// choice and the capture document itself. run-cdp.mjs uses it for its own launches; devicelab's launch() uses it to
// capture a running full-mode session (packages/devicelab/src/capture.ts), so both write the same capture format
// (research/schemas/gpu-dataset-capture.schema.json, schemaVersion 0.2.1, or 0.3.0 with renders).
//
// Privacy: only allow-listed fields are written. Never recorded: the command line as given, the user-data directory,
// debugging ports, machine and user names, the devicelab profile path or switch value, adapter LUIDs, PCI instance
// paths, GPU serials or UUIDs. recordableSwitches() drops the session switches (user-data-dir, remote debugging) and
// redacts any switch value that looks like a file system path.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const KIT_FILES = ['kit.js', 'probe.html', 'run-cdp.mjs', 'serve.mjs', 'assemble.mjs'];
export const KIT_VERSION = '0.2.4'; // page kit (kit.js) version; quick/perf captures keep it
export const SCENES_KIT_VERSION = '0.3.0'; // kit version of --scenes captures (runner + scene pages)
export const SCENE_WARMUP_MS = 5000;
export const PRIVACY_EXCLUDED = ['command line and user-data-dir path', 'debugging and loopback server ports', 'machine and user names', 'adapter LUIDs', 'PCI instance path and GPU serial/UUID', 'Vulkan deviceUUID/driverUUID/deviceLUID', 'devicelab profile file path or switch value (only record id and SHA-256 in metadata.profile)', 'registry hardware id beyond PCI vendor/device/subsystem/revision', 'IP address (nothing is uploaded)'];

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
/** SHA-256 over the kit files in the order given (capture `kit.buildSha256`). */
export const kitBuildSha256 = (files) => sha256(Buffer.concat(files.map((f) => readFileSync(path.join(KIT_DIR, f)))));

// ---------- devicelab profile switch ----------
// The patched build reads --envbuild-*; --devicelab-* is accepted for a future build that uses the new prefix.
export const PROFILE_SWITCH = /^(--(?:envbuild|devicelab)-(?:gpu-)?profile)=(.*)$/s;
const REDACTED = '<redacted: see metadata.profile>';
const switchValue = (raw) => raw.replace(/^"(.*)"$/s, '$1');
const isFileSwitch = (name) => name === '--envbuild-profile' || name === '--devicelab-profile';
export function profileInfo(sw) {
  const m = PROFILE_SWITCH.exec(sw); const name = m[1]; const value = switchValue(m[2]);
  const info = { switch: name, recordId: null, sha256: null };
  try {
    let text;
    if (isFileSwitch(name)) { const bytes = readFileSync(value); info.sha256 = sha256(bytes); info.sha256Of = 'profile file bytes'; text = bytes.toString('utf8'); }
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
/** The profile of the last profile switch in `switches`, or null. */
export function profileOfSwitches(switches) {
  const ps = switches.filter((s) => PROFILE_SWITCH.test(s));
  return ps.length ? profileInfo(ps[ps.length - 1]) : null;
}
/** The text of the profile a profile switch names (file contents or decoded switch value), or null. */
export function profileTextOfSwitch(sw) {
  const m = PROFILE_SWITCH.exec(sw); if (!m) return null; const v = switchValue(m[2]);
  return isFileSwitch(m[1]) ? readFileSync(v, 'utf8') : Buffer.from(v, 'base64').toString('utf8');
}
export const recordedSwitch = (s) => { const m = PROFILE_SWITCH.exec(s); return m ? `${m[1]}=${REDACTED}` : s; };

// Switches a capture of a running session may record: the session switches (user-data-dir, the debugging transport)
// are dropped, the profile switch value is redacted, and a value that looks like a file system path is replaced.
const SESSION_SWITCH = /^--(user-data-dir|remote-debugging-(port|pipe|address)|remote-allow-origins|enable-automation)(=|$)/;
const PATH_VALUE = /(^|[=,;])("?)([A-Za-z]:[\\/]|\\\\|\/(?!\/)|~[\\/])/;
export function recordableSwitches(args) {
  return args.filter((a) => a.startsWith('--') && !SESSION_SWITCH.test(a)).map((a) => {
    if (PROFILE_SWITCH.test(a)) return a; // redacted by recordedSwitch when written
    const i = a.indexOf('=');
    return i > 0 && PATH_VALUE.test(a.slice(i)) ? `${a.slice(0, i)}=<redacted: file path>` : a;
  });
}

// ---------- native part ----------
export function native() {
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
/**
 * Builds the capture document from what a run collected. Inputs:
 *   bv, si              Browser.getVersion result and SystemInfo.getInfo().gpu of the captured session
 *   probe               false when the probe page was not run (--no-probe)
 *   page, pageError     window.__devicelabCapture of probe.html (null with --no-probe) and the evaluation error
 *   rendered, renderDir DOM scene renders (scenes.mjs renderScenes) and the folder holding their PNGs, or null
 *   scenes              { sc (scenes.mjs), plan (planScenes), manifestInfo, manifestFile, filter, dprOverride } with renders
 *   nat, preflight      native part (native()) and the SystemInfo of a preflight launch without the profile, or null
 *   profile             profileInfo() of the session's profile switch, or null
 *   switches            the browser switches (recordedSwitch redacts the profile value when written)
 *   headless, hostLabel, browserName, mode, gpuPath, gpuPathSwitches
 *   enforcement         { requested, profile } with --enforcement, else null
 *   pageOrigin          'http-loopback-coop-coep' or 'file'
 *   label               { reference, note } (default: development-host capture, not a reference capture)
 *   context             first words of the default label note ('Development-host capture')
 *   launchProfile       metadata.launch.profile text
 *   assetsDir           folder the capture file goes to: scene PNGs are written to <assetsDir>/<captureId>/ and the
 *                       capture refers to them by relative path; null drops in-page PNG data (the hashes stay)
 *   run                 (captureId) -> sources[0].run
 *   kitFiles, repoRoot
 * Returns { doc, captureId, hostGpu, osPatch, angleBackend, renderer }.
 */
export function assembleCapture(o) {
  const { bv, si, probe = true, page = null, pageError = null, rendered = null, renderDir = null, scenes = null, nat = null, preflight = null, profile = null, switches, headless, hostLabel, browserName, mode, gpuPath = 'hardware', gpuPathSwitches = [], enforcement = null, pageOrigin, assetsDir = null, kitFiles, repoRoot } = o;
  const sceneMode = !!scenes;
  const allow = (obj, keys) => Object.fromEntries(keys.filter((k) => obj && obj[k] !== undefined).map((k) => [k, obj[k]]));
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
  // scene PNGs: DOM renders moved from their temporary folder into <captureId>/render/, in-page scenes into <captureId>/
  const sceneDir = assetsDir ? path.join(assetsDir, captureId) : null;
  if (sceneDir && (rendered || (page?.layers?.pixels?.scenes ?? []).some((s) => s.png?.startsWith('data:image/png;base64,')))) mkdirSync(sceneDir, { recursive: true });
  if (rendered) {
    if (!sceneDir) throw new Error('DOM scene renders need an assets folder for their PNGs');
    const rd = path.join(sceneDir, 'render'); mkdirSync(rd, { recursive: true });
    for (const s of rendered.scenes) { const f = path.basename(s.png); writeFileSync(path.join(rd, f), readFileSync(path.join(renderDir, f))); s.png = `${captureId}/render/${f}`; }
  }
  if (renderDir) try { rmSync(renderDir, { recursive: true, force: true }); } catch { /* temp folder */ }
  for (const s of page?.layers?.pixels?.scenes ?? []) {
    if (!s.png?.startsWith('data:image/png;base64,')) continue;
    if (!sceneDir) { delete s.png; continue; } // no assets folder: the RGBA hash stays, the image data is not kept
    const f = `${s.scene}${s.variantId ? `--${s.variantId}` : ''}.png`; writeFileSync(path.join(sceneDir, f), Buffer.from(s.png.split(',')[1], 'base64')); s.png = `${captureId}/${f}`;
  }
  // renders section (kit 0.3.0, --scenes): captureRecord carries the manifest's captureRecord.fields for each render,
  // so an entry can be copied into the manifest's captures list. sha256 is the RGBA SHA-256 of the decoded screenshot
  // (the PNG bytes are not stable across encoders).
  const rendersSection = () => {
    const { sc, plan, manifestInfo, manifestFile, filter, dprOverride } = scenes;
    const fsr = si?.featureStatus ?? {};
    const forcedProfile = switches.map((x) => /^--force-color-profile=(.+)$/.exec(x)?.[1]).filter(Boolean).pop() ?? null;
    const osText = `${os.type() === 'Windows_NT' ? 'windows' : os.type().toLowerCase()}-${osPatch?.full ?? os.release()}`;
    const gpuText = [hostGpu.name, hostGpu.pciVendor && hostGpu.pciDevice ? `(${hostGpu.pciVendor}:${hostGpu.pciDevice})` : null].filter(Boolean).join(' ') || 'unknown';
    for (const s of rendered.scenes) {
      s.captureRecord = { device: hostLabel, os: osText, browser: `${browserName}-${bv.product.split('/')[1]}`, gpu: gpuText, driver: hostGpu.driverVersion ?? 'unknown', gpuPath, dpr: s.dpr, colorProfile: forcedProfile ?? 'not forced (browser default)', switches: switches.map(recordedSwitch), path: s.png, sha256: s.rgbaSha256, capturedAt: s.capturedAt };
    }
    return {
      kitVersion: SCENES_KIT_VERSION, implementation: sc.IMPLEMENTATION,
      manifest: { path: path.relative(repoRoot, manifestFile).split(path.sep).join('/'), sha256: manifestInfo.sha256, manifestVersion: manifestInfo.manifest.manifestVersion, generated: manifestInfo.manifest.generated },
      gpuPath, gpuPathSwitches, gpuPathNote: gpuPath === 'software' ? (manifestInfo.manifest.captureRecord?.softwarePath?.chromium?.note ?? null) : 'default launch: GPU rasterization and compositing as the browser decides for this GPU',
      featureStatus: { rasterization: fsr.rasterization ?? null, gpu_compositing: fsr.gpu_compositing ?? null, canvas_2d: fsr['2d_canvas'] ?? null },
      colorProfile: forcedProfile ?? 'not forced (browser default)',
      protocol: `first scene at least ${SCENE_WARMUP_MS} ms after browser launch; Emulation.setDeviceMetricsOverride (manifest viewport in CSS px, deviceScaleFactor = DPR, x zoom for layout-zoom), Page.navigate and readyState complete, window.__devicelabScene.ready, document.fonts.ready, two requestAnimationFrame; Page.captureScreenshot (png, fromSurface, viewport only) after ${sc.SETTLE.initialMs} ms, repeated (two frames + ${sc.SETTLE.gapMs} ms apart) until ${sc.SETTLE.run} consecutive shots decode to the same RGBA (at most ${sc.SETTLE.maxShots}); rgbaSha256 = SHA-256 of the decoded 8-bit RGBA rows (PNG decoded with node:zlib); fonts from CSS.getPlatformFontsForNode over each data-fp element and its descendants`,
      selection: filter ? filter : 'all DOM scenes',
      dprOverride: dprOverride ?? null,
      scenes: rendered.scenes, skipped: plan.skipped, errors: rendered.errors, totalMs: rendered.totalMs,
    };
  };
  const served = pageOrigin === 'http-loopback-coop-coep';
  const enf = enforcement?.requested ? enforcement : null;
  const defaultNote = `${o.context ?? 'Development-host capture'}, NOT a reference capture. ${!probe ? 'No probe page run (--no-probe)' : `One page run (${mode} mode; layer D carries per-benchmark repetition statistics${enf ? `; enforcement probes with ${enf.profile ? 'profile' : 'reported'} limit values` : ''})`}${rendered ? `, ${rendered.scenes.length} DOM scene renders (${gpuPath} path)` : ''}, ${headless ? 'headless' : 'headed'} browser, page ${served ? 'served from 127.0.0.1 with COOP/COEP' : 'loaded from file://'}; host not checked for idleness.`;
  const doc = {
    $schema: '../../../schemas/gpu-dataset-capture.schema.json',
    schemaVersion: sceneMode ? '0.3.0' : '0.2.1',
    captureId,
    kit: { version: sceneMode ? SCENES_KIT_VERSION : page?.kitVersion ?? KIT_VERSION, buildSha256: kitBuildSha256(kitFiles), files: kitFiles, signed: false, signatureNote: 'Phase 0 build, not signed. Signed builds are part of the community design.' },
    label: o.label ?? { reference: false, note: defaultNote },
    consent: { mode: 'owner-run', personalDataCollected: false, uploaded: false },
    metadata: {
      capturedAt: date,
      host: { label: hostLabel, isReference: !!o.label?.reference, os: { name: os.type() === 'Windows_NT' ? 'windows' : os.type().toLowerCase(), version: os.release(), arch: os.arch(), ...(osPatch ? { patch: osPatch } : {}) }, cpuModel: os.cpus()[0]?.model?.trim(), gpu: hostGpu },
      browser: { name: browserName, product: bv.product, version: bv.product.split('/')[1], revision: bv.revision, jsVersion: bv.jsVersion, protocolVersion: bv.protocolVersion, userAgent: bv.userAgent },
      launch: { headless, switches: switches.map(recordedSwitch), ...(enf ? { enforcement: { requested: true, profileValues: enf.profile ? { source: enf.profile.source, recordId: enf.profile.record, fieldCount: Object.keys(enf.profile.fields).length } : null } } : {}), profile: o.launchProfile ?? 'fresh temporary user-data-dir, deleted after the run', pageOrigin },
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
    sources: [{ kind: 'probe', run: o.run ? o.run(captureId) : `research/gpu-dataset/pilot/captures/${captureId}.json`, host: hostLabel }],
    review: 'draft',
    privacy: { excluded: [...PRIVACY_EXCLUDED] },
  };
  return { doc, captureId, hostGpu, osPatch, angleBackend, renderer: ur };
}
