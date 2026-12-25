// os-controls collector (plans/01-research.md, R5).
// Resource controls per host OS (cgroups v2, Windows job objects, macOS task
// policy) and per-session policy scoping per OS (where Chromium and Firefox read
// policies, and at which scope), each verified by locating anchor text in the
// vendor documentation or in browser source at the pinned tags.
// Outputs: research/emulation/resource-controls.json, research/emulation/policy-scoping.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';
import { locate } from '../chromium-source-of-truth/anchors.mjs';

const COLLECTOR = 'os-controls';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const CR = pins.browsers.chrome.sourceTag;
const FX = pins.browsers.firefox.sourceTag;

const DOC = {
  cgroup2: 'https://docs.kernel.org/admin-guide/cgroup-v2.html',
  systemd: 'https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html',
  mountns: 'https://man7.org/linux/man-pages/man7/mount_namespaces.7.html',
  jobs: 'https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects',
  jobCpu: 'https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_cpu_rate_control_information',
  jobExt: 'https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information',
  jobBasic: 'https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information',
  jobIo: 'https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/ns-jobapi2-jobobject_io_rate_control_information',
  setJob: 'https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/nf-jobapi2-setinformationjobobject',
  taskpolicy: 'https://keith.github.io/xcode-man-pages/taskpolicy.8.html',
  crLinux: 'https://www.chromium.org/administrators/linux-quick-start/',
};
const docName = (u) => u.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_').slice(0, 120) + '.html';

// fetchCached does not retry on connection resets; retry here.
async function retry(fn, n = 3) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i + 1 >= n || !/fetch failed/.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 2000)); }
  }
}
async function evidence(spec) { return retry(() => evidence1(spec)); }
async function evidence1(spec) {
  if (spec.doc) {
    const r = await locate(COLLECTOR, 'docs', spec.doc, docName(spec.doc), spec.anchors);
    const kind = spec.doc.includes('keith.github.io') ? 'article' : 'vendor-doc';
    return { anchors: r.anchors, source: { kind, url: spec.doc, retrieved: CHECKED } };
  }
  const tag = spec.repo === 'chromium/src' ? CR : FX;
  const mirror = spec.repo === 'chromium/src' ? 'chromium/chromium' : 'mozilla-firefox/firefox';
  const r = await locate(COLLECTOR, tag, raw(mirror, tag, spec.path), spec.path.replaceAll('/', '_'), spec.anchors);
  const lines = r.anchors.filter((a) => a.found).map((a) => a.line);
  return { anchors: r.anchors, source: { kind: 'source', repo: spec.repo, path: spec.path, revision: tag, ...(lines.length ? { lines: lines.join(',') } : {}), checked: CHECKED } };
}

async function build(list) {
  const out = [];
  for (const rec of list) {
    const ev = [];
    for (const e of rec.evidence) ev.push(await evidence(e));
    const anchors = ev.flatMap((e) => e.anchors);
    const { evidence: _drop, ...rest } = rec;
    out.push({
      ...rest,
      verification: anchors.every((a) => a.found) ? 'anchors-found' : anchors.some((a) => a.found) ? 'partial' : 'not-found',
      anchors,
      sources: ev.map((e) => e.source),
      review: 'draft',
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const resource = await build([
  { id: 'linux.cgroup2.cpu.max', os: 'linux', control: 'cgroup v2 cpu.max', profileFields: ['performance.cpuThrottle'], knob: 'cpu.max = "$MAX $PERIOD" (microseconds; "max" = no limit)', scope: 'cgroup (one per session)', live: true,
    evidence: [{ doc: DOC.cgroup2, anchors: [{ label: 'cpu.max', re: /<dt>cpu\.max<\/dt>/ }, { label: '$MAX $PERIOD', re: /\$MAX \$PERIOD/ }] }] },
  { id: 'linux.cgroup2.cpuset.cpus', os: 'linux', control: 'cgroup v2 cpuset.cpus', profileFields: ['cpu.enforceCores', 'cpu.hybrid'], knob: 'cpuset.cpus = CPU list (e.g. "0-3,8")', scope: 'cgroup (one per session)', live: true,
    evidence: [{ doc: DOC.cgroup2, anchors: [{ label: 'cpuset.cpus', re: /<dt>cpuset\.cpus<\/dt>/ }] }] },
  { id: 'linux.cgroup2.memory.max', os: 'linux', control: 'cgroup v2 memory.max', profileFields: ['memory.enforceGB'], knob: 'memory.max = bytes or "max"; OOM killer runs in the cgroup when exceeded', scope: 'cgroup (one per session)', live: true,
    evidence: [{ doc: DOC.cgroup2, anchors: [{ label: 'memory.max', re: /<dt>memory\.max<\/dt>/ }, { label: 'memory.high', re: /<dt>memory\.high<\/dt>/ }] }] },
  { id: 'linux.cgroup2.io.max', os: 'linux', control: 'cgroup v2 io.max', profileFields: ['memory.diskGB'], knob: 'io.max = "MAJ:MIN rbps= wbps= riops= wiops="', scope: 'cgroup (one per session)', live: true,
    evidence: [{ doc: DOC.cgroup2, anchors: [{ label: 'io.max', re: /<dt>io\.max<\/dt>/ }, { label: 'example', re: /rbps=2097152 wiops=120/ }] }] },
  { id: 'linux.systemd.scope', os: 'linux', control: 'systemd transient scope properties', profileFields: ['performance.cpuThrottle', 'cpu.enforceCores', 'memory.enforceGB'], knob: 'CPUQuota=, AllowedCPUs=, MemoryMax=, IOReadBandwidthMax= (systemd-run --scope / --user) map onto the cgroup v2 files above', scope: 'systemd unit / scope', live: true,
    evidence: [{ doc: DOC.systemd, anchors: [{ label: 'CPUQuota=', re: /CPUQuota=/ }, { label: 'AllowedCPUs=', re: /AllowedCPUs=/ }, { label: 'MemoryMax=', re: /MemoryMax=/ }, { label: 'IOReadBandwidthMax=', re: /IOReadBandwidthMax=/ }] }] },
  { id: 'windows.job.cpu-rate', os: 'windows', control: 'Job object CPU rate control', profileFields: ['performance.cpuThrottle'], knob: 'SetInformationJobObject(JobObjectCpuRateControlInformation) with JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP and CpuRate (cycles per 10,000)', scope: 'job (one per session; child processes inherit)', live: true,
    evidence: [{ doc: DOC.jobCpu, anchors: [{ label: 'JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP', re: /JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP/ }, { label: 'CpuRate', re: /CpuRate/ }] }, { doc: DOC.setJob, anchors: [{ label: 'JobObjectCpuRateControlInformation', re: /JobObjectCpuRateControlInformation/ }] }] },
  { id: 'windows.job.affinity', os: 'windows', control: 'Job object affinity', profileFields: ['cpu.enforceCores', 'cpu.hybrid'], knob: 'JOBOBJECT_BASIC_LIMIT_INFORMATION.Affinity with JOB_OBJECT_LIMIT_AFFINITY (JobObjectGroupInformationEx for >64 logical processors)', scope: 'job', live: true,
    evidence: [{ doc: DOC.jobBasic, anchors: [{ label: 'JOB_OBJECT_LIMIT_AFFINITY', re: /JOB_OBJECT_LIMIT_AFFINITY/ }, { label: 'Affinity member', re: /Affinity/ }] }, { doc: DOC.setJob, anchors: [{ label: 'JobObjectGroupInformationEx', re: /JobObjectGroupInformationEx/ }] }] },
  { id: 'windows.job.memory', os: 'windows', control: 'Job object memory limit', profileFields: ['memory.enforceGB'], knob: 'JOBOBJECT_EXTENDED_LIMIT_INFORMATION.JobMemoryLimit with JOB_OBJECT_LIMIT_JOB_MEMORY', scope: 'job', live: true,
    evidence: [{ doc: DOC.jobExt, anchors: [{ label: 'JobMemoryLimit', re: /JobMemoryLimit/ }, { label: 'JOB_OBJECT_LIMIT_JOB_MEMORY', re: /JOB_OBJECT_LIMIT_JOB_MEMORY/ }] }] },
  { id: 'windows.job.io-rate', os: 'windows', control: 'Job object I/O rate control', profileFields: ['memory.diskGB'], knob: 'JOBOBJECT_IO_RATE_CONTROL_INFORMATION (MaxIops, MaxBandwidth) via SetIoRateControlInformationJobObject', scope: 'job', live: true,
    evidence: [{ doc: DOC.jobIo, anchors: [{ label: 'MaxIops', re: /MaxIops/ }, { label: 'MaxBandwidth', re: /MaxBandwidth/ }] }] },
  { id: 'windows.job.nesting', os: 'windows', control: 'Nested jobs', profileFields: ['performance.cpuThrottle', 'memory.enforceGB'], knob: 'A session job can sit inside the browser\'s own sandbox jobs because jobs nest; limits of a parent job bound the child', scope: 'job hierarchy', live: true,
    evidence: [{ doc: DOC.jobs, anchors: [{ label: 'nested jobs', re: /nested jobs/i }] }] },
  { id: 'macos.taskpolicy', os: 'macos', control: 'taskpolicy(8): QoS clamp, I/O policy, memory limit', profileFields: ['performance.cpuThrottle', 'memory.enforceGB'], knob: 'taskpolicy -c utility|background|maintenance (QoS clamp), -d/-g I/O policy (throttle), -m <MiB> memory limit; there is no CPU-quota or CPU-affinity flag, so cpu.enforceCores on macOS is satisfied by host selection', scope: 'process tree (children inherit)', live: false,
    evidence: [{ doc: DOC.taskpolicy, anchors: [{ label: '-c clamp', re: /clamp/ }, { label: 'memory limit', re: /memory limit/ }, { label: 'throttle', re: /throttle/ }] }] },
]);

const scoping = await build([
  { id: 'chromium.windows.registry', os: 'windows', browser: 'chromium', mechanism: 'Registry policies, HKLM = machine scope, HKCU = user scope', perSession: 'One OS user account per session; write the session\'s policies under that user\'s HKCU\\Software\\Policies\\<vendor>\\<product> (HKCU read is unconditional in the loader; precedence and any domain-join restriction on HKCU values need a probe)', status: 'needs-probe',
    evidence: [{ repo: 'chromium/src', path: 'components/policy/core/common/policy_loader_win.cc', anchors: [{ label: 'machine scope = HKLM', re: /POLICY_SCOPE_MACHINE, HKEY_LOCAL_MACHINE/ }, { label: 'user scope = HKCU', re: /POLICY_SCOPE_USER, HKEY_CURRENT_USER/ }] }] },
  { id: 'chromium.macos.managed-prefs', os: 'macos', browser: 'chromium', mechanism: 'CFPreferences: forced (managed) values are mandatory; scope is machine if the managed value is available for machine scope, otherwise user', perSession: 'One macOS user per session with a user-scoped configuration profile (managed preferences for that user only) for the browser bundle id', status: 'needs-probe',
    evidence: [{ repo: 'chromium/src', path: 'components/policy/core/common/policy_loader_mac.mm', anchors: [{ label: 'AppValueIsForced', re: /AppValueIsForced/ }, { label: 'machine-scope test', re: /IsManagedPolicyAvailableForMachineScope/ }, { label: 'default user scope', re: /PolicyScope scope = POLICY_SCOPE_USER;/ }] }] },
  { id: 'chromium.linux.config-dir', os: 'linux', browser: 'chromium', mechanism: 'JSON files in <policy dir>/managed (mandatory) and /recommended; policy dir is /etc/opt/chrome/policies (Chrome), /etc/chromium/policies (Chromium), /etc/opt/chrome_for_testing/policies (CfT). No per-user location', perSession: 'Per-session mount namespace that bind-mounts a session-specific directory over the policy dir before the browser starts', status: 'needs-probe',
    evidence: [
      { repo: 'chromium/src', path: 'components/policy/core/common/config_dir_policy_loader.cc', anchors: [{ label: 'managed dir', re: /FILE_PATH_LITERAL\("managed"\)/ }, { label: 'recommended dir', re: /FILE_PATH_LITERAL\("recommended"\)/ }] },
      { repo: 'chromium/src', path: 'components/policy/core/common/policy_paths.cc', anchors: [{ label: 'chrome path', re: /"\/etc\/opt\/chrome\/policies"/ }, { label: 'chromium path', re: /"\/etc\/chromium\/policies"/ }, { label: 'cft path', re: /"\/etc\/opt\/chrome_for_testing\/policies"/ }] },
      { repo: 'chromium/src', path: 'chrome/common/chrome_paths.cc', anchors: [{ label: 'DIR_POLICY_FILES', re: /case chrome::DIR_POLICY_FILES/ }] },
      { doc: DOC.crLinux, anchors: [{ label: '/etc/opt/chrome/policies/managed', re: /\/etc\/opt\/chrome\/policies\/managed/ }] },
      { doc: DOC.mountns, anchors: [{ label: 'CLONE_NEWNS', re: /CLONE_NEWNS/ }, { label: 'unshare', re: /unshare/ }] },
    ] },
  { id: 'firefox.windows.gpo', os: 'windows', browser: 'firefox', mechanism: 'Registry policies: HKCU read first, then HKLM overrides it', perSession: 'One OS user per session; HKCU\\Software\\Policies\\Mozilla\\Firefox for that user', status: 'needs-probe',
    evidence: [{ repo: 'mozilla-firefox/firefox', path: 'toolkit/components/enterprisepolicies/EnterprisePoliciesParent.sys.mjs', anchors: [{ label: 'WindowsGPOPoliciesProvider', re: /class WindowsGPOPoliciesProvider/ }, { label: 'HKLM read (overrides HKCU)', re: /ROOT_KEY_LOCAL_MACHINE/ }, { label: 'HKCU read', re: /ROOT_KEY_CURRENT_USER/ }] }] },
  { id: 'firefox.json-file', os: 'all', browser: 'firefox', mechanism: 'policies.json: on Linux (MOZ_SYSTEM_POLICIES builds) SysConfD/policies/policies.json (/etc/firefox/policies); otherwise <install>/distribution/policies.json', perSession: 'Linux: per-session mount namespace over /etc/firefox/policies, or a per-session install copy with its own distribution/policies.json (works on every OS)', status: 'needs-probe',
    evidence: [{ repo: 'mozilla-firefox/firefox', path: 'toolkit/components/enterprisepolicies/EnterprisePoliciesParent.sys.mjs', anchors: [{ label: 'POLICIES_FILENAME', re: /const POLICIES_FILENAME = "policies.json"/ }, { label: 'SysConfD', re: /Services\.dirsvc\.get\("SysConfD"/ }, { label: 'XREAppDist', re: /Services\.dirsvc\.get\("XREAppDist"/ }] }] },
  { id: 'firefox.macos.prefs', os: 'macos', browser: 'firefox', mechanism: 'macOS managed preferences read by macOSPoliciesParser', perSession: 'One macOS user per session with a user-scoped configuration profile for org.mozilla.firefox', status: 'needs-probe',
    evidence: [{ repo: 'mozilla-firefox/firefox', path: 'toolkit/components/enterprisepolicies/EnterprisePoliciesParent.sys.mjs', anchors: [{ label: 'macOSPoliciesProvider', re: /new macOSPoliciesProvider\(\)/ }] }] },
]);

await writeRecords('emulation/resource-controls.json', { collector: COLLECTOR, revision: 'vendor docs retrieved 2026-12-20', generated: CHECKED,
  note: 'live: the limit can be changed while the session runs. Effects on page-visible behaviour (navigator.hardwareConcurrency is unaffected by quotas; affinity can change it on some OSes) need probes, see research/notes/R5-notes.md.' }, resource);
await writeRecords('emulation/policy-scoping.json', { collector: COLLECTOR, revision: `chromium ${CR}; firefox ${FX}`, generated: CHECKED,
  note: 'Where each browser reads enterprise policy on each OS and how devicelab scopes it to one session. status needs-probe: the scope test (apply at the scope, read back from a second session) has not run.' }, scoping);
console.log(`os-controls: ${resource.length} resource-control records, ${scoping.length} policy-scoping records`,
  [...resource, ...scoping].filter((r) => r.verification !== 'anchors-found').map((r) => `${r.id}:${r.verification}`));
