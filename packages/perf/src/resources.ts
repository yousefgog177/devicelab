/**
 * Resource-shaping plans (plans/04-full-engine.md section 11, plans/07-performance.md Parts B and C). Everything here
 * is data: no job object, cgroup, scope or process is created. The caller (a grid agent) executes the plan.
 */
import { type Basis, lowerStatus, type ReportStatus } from '@devicelab/schema';
import type { CalibratedRate } from './calibrated-rate.js';
import { cdpThrottlingRate, cpuQuota } from './calibration.js';
import { type FrequencyCapHost, type FrequencyCapPlan, planFrequencyCap } from './frequency-cap.js';
import { type PerfPlanEntry, type PlannedCommand, reason } from './plan.js';

const GIB = 1024 ** 3;
const MB = 1_000_000;

export type HostOs = 'linux' | 'windows' | 'macos';

export interface ProfileResources {
  /** Logical processors the profile's CPU has (`navigator.hardwareConcurrency`). */
  logicalProcessors: number;
  /** Requested split by core type (plans/07 B2 hybrid: `performance.cores.hybrid: 'match'`). */
  coreTypes?: { performance: number; efficiency: number };
  /** `performance.cores.enforce` (plans/07 B4); default true. */
  enforceCores?: boolean;
  /** `memory.enforceGB`: the hard limit on the tree (plans/07 C2). Omitted: no memory limit is planned. */
  enforceGB?: number;
  /** `memory.swapGB` (plans/07 C2: `0` for phones). Default 0. */
  swapGB?: number;
  /** Disk throughput, MB/s (plans/07 Part D, plans/04 section 11.6 `diskMBps`). */
  readMBps?: number;
  writeMBps?: number;
  /** CPU rate to apply (plans/07 A2): from a calibration record or a fixed `performance.cpu.rate`. */
  cpu?: {
    mode: 'calibrated' | 'rate' | 'none';
    rate?: number;
    calibrationRecord?: string;
    /**
     * CPU shaping method. `quota` (default): container CPU quota plus CDP throttling (plans/04 section 11.5).
     * `frequency-cap`: cap the host's clock (plans/07 A3); needs `capMHz`.
     */
    technique?: 'quota' | 'frequency-cap';
    /** Frequency cap the closed loop converged to (plans/07 A2 step 5, A3), MHz. */
    capMHz?: number;
    /**
     * Opt-in: the rate derived from a host calibration record and the target CPU's benchmark evidence
     * (`deriveCalibratedRate`). With `mode: 'calibrated'` it replaces `rate` and sets the entry's status
     * (`close` / `approximate` / `unsupported`) and reason from the derivation.
     */
    calibration?: CalibratedRate;
  };
  /** Provenance of the profile's values, when known. */
  basis?: Basis;
}

export interface HostCpuSets {
  /** Logical processor indices of performance cores (`/sys/devices/cpu_core/cpus`, EfficiencyClass > 0). */
  performance: number[];
  /** Logical processor indices of efficiency cores (`/sys/devices/cpu_atom/cpus`, EfficiencyClass 0). */
  efficiency: number[];
}

export interface HostResources {
  os: HostOs;
  logicalProcessors: number;
  memoryGB: number;
  /** Core-type map; omitted on non-hybrid hosts or when unknown. */
  cpuSets?: HostCpuSets;
  /** Linux: whether cpu, cpuset, io, memory and pids are delegated to the user manager (plans/04 section 11.2). */
  cgroupDelegation?: boolean;
  /** Windows: logical processors per processor group (default 64). */
  processorGroupSize?: number;
  /** Linux: `<major>:<minor>` (or `/dev/...` path) of the session's disk for io limits. */
  ioDevice?: string;
  /** Windows: volume for `SetIoRateControlInformationJobObject` (`\\?\Volume{...}` or `C:`). */
  ioVolume?: string;
  /** Frequency-control facts for the `frequency-cap` technique (plans/07 A3). */
  frequency?: Omit<FrequencyCapHost, 'os'>;
}

export interface SessionIds {
  sessionId: string;
  slice?: string;
}

export interface LinuxScopePlan {
  unit: string;
  slice: string;
  /** `systemd-run` properties, in the order plans/04 section 11.2 lists them. */
  properties: Array<[string, string]>;
  /** Equivalent cgroup v2 files under the scope (plans/04 section 11.2 tree, plans/07 C2). */
  cgroupFiles: Record<string, string>;
  /** `systemd-run --user --scope ...` argv; the session's bubblewrap command is appended by the caller. */
  command: PlannedCommand;
}

export interface WindowsJobPlan {
  /** Creation order (plans/04 section 11.3). */
  steps: string[];
  basicLimitFlags: string[];
  /** Affinity within processor group 0, as a hex mask; set when the host has at most one group. */
  affinityMask?: string;
  /** `JobObjectGroupInformationEx` entries on hosts with more than one processor group. */
  groupAffinity?: Array<{ group: number; mask: string }>;
  cpuRateControl?: { flags: string[]; cpuRate: number };
  jobMemoryLimitBytes?: number;
  ioRateControl?: { volume: string; maxBandwidthBytesPerSec: number; flags: string[] };
  /** Logical processors chosen, for `SetProcessDefaultCpuSets` on hybrid profiles (plans/07 B2). */
  cpuSetIndices: number[];
}

export interface ResourcePlan {
  host: HostOs;
  /** Logical processors selected for the session. */
  cpus: number[];
  linux?: LinuxScopePlan;
  windows?: WindowsJobPlan;
  /** CDP `Emulation.setCPUThrottlingRate` and `Emulation.setHardwareConcurrencyOverride` parameters. */
  cdp: { setCPUThrottlingRate?: { rate: number }; setHardwareConcurrencyOverride?: { hardwareConcurrency: number } };
  /** Planned frequency cap, only when the profile's CPU technique is `frequency-cap` (plans/07 A3). */
  frequencyCap?: FrequencyCapPlan;
  entries: PerfPlanEntry[];
}

/** Compresses sorted indices to a cpuset list (`0-3,8,10-11`). */
export function cpuList(cpus: readonly number[]): string {
  const s = [...new Set(cpus)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && (s[j + 1] as number) === (s[j] as number) + 1) j++;
    parts.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

/** Hex affinity mask of the given indices (as BigInt, so hosts with 64 logical processors per group work). */
export function affinityMask(cpus: readonly number[]): string {
  let m = 0n;
  for (const c of cpus) m |= 1n << BigInt(c);
  return `0x${m.toString(16)}`;
}

interface CpuSelection {
  cpus: number[];
  expected: ReportStatus;
  reasonCode?: 'host-limited' | 'unknown-input';
  detail?: string;
}

/** Picks the session's logical processors (plans/07 B2: exactly the profile's count, of the profile's core types). */
export function selectCpus(profile: ProfileResources, host: HostResources): CpuSelection {
  const want = profile.logicalProcessors;
  const all = Array.from({ length: host.logicalProcessors }, (_, i) => i);
  if (want > host.logicalProcessors) {
    return {
      cpus: all,
      expected: 'unsupported',
      reasonCode: 'host-limited',
      detail: `profile needs ${want} logical processors, host has ${host.logicalProcessors}`,
    };
  }
  const types = profile.coreTypes;
  if (types && types.efficiency > 0) {
    const sets = host.cpuSets;
    if (!sets) {
      return {
        cpus: all.slice(0, want),
        expected: 'approximate',
        reasonCode: 'unknown-input',
        detail: 'profile has a P/E core split; host core types unknown, plain affinity planned',
      };
    }
    if (sets.performance.length < types.performance || sets.efficiency.length < types.efficiency) {
      return {
        cpus: all.slice(0, want),
        expected: 'approximate',
        reasonCode: 'host-limited',
        detail: `host has ${sets.performance.length} P + ${sets.efficiency.length} E logical processors, profile needs ${types.performance} P + ${types.efficiency} E`,
      };
    }
    return {
      cpus: [...sets.performance.slice(0, types.performance), ...sets.efficiency.slice(0, types.efficiency)].sort(
        (a, b) => a - b,
      ),
      expected: 'exact',
    };
  }
  // Non-hybrid profile: prefer performance cores on a hybrid host so the tree does not land on E-cores.
  const order = host.cpuSets ? [...host.cpuSets.performance, ...host.cpuSets.efficiency] : all;
  return { cpus: order.slice(0, want).sort((a, b) => a - b), expected: 'exact' };
}

function withReason(
  entry: Omit<PerfPlanEntry, 'reason'>,
  code?: Parameters<typeof reason>[0],
  detail?: string,
): PerfPlanEntry {
  if (entry.expected === 'approximate' || entry.expected === 'unsupported') {
    return { ...entry, reason: reason(code ?? 'unknown-input', detail) };
  }
  return detail ? { ...entry, note: detail } : entry;
}

const SRC_04 = 'plans/04-full-engine.md#11-resource-shaping';
const SRC_07_B = 'plans/07-performance.md#b2-full-mode-technique-core-confinement-on-the-grid-host';
const SRC_07_C = 'plans/07-performance.md#c2-full-mode-technique-a-hard-limit-on-the-browsers-process-tree';
const SRC_07_A = 'plans/07-performance.md#a2-calibration';

/**
 * The reason detail of a Linux entry lowered only because cgroup delegation was not checked at planning time. The Linux
 * executor (linux-scope.ts) answers that question when it applies the scope and reads it back.
 */
export const DELEGATION_UNCHECKED = 'cgroup delegation not checked (devicelab doctor)';

/** memory.high as a share of memory.max (plans/07 C2: 90%; plans/04 section 11.2's example shows 7.5G of 8G). */
export const MEMORY_HIGH_RATIO = 0.9;
/** pids.max / TasksMax (plans/04 section 11.2). */
export const DEFAULT_TASKS_MAX = 4096;

/**
 * Plans the resource container for one session. Returns the Linux scope or the Windows job as data, the CDP
 * parameters, and one report entry per shaped field with an ADR 0010 status and reason.
 */
export function planResources(profile: ProfileResources, host: HostResources, ids: SessionIds): ResourcePlan {
  const entries: PerfPlanEntry[] = [];
  const basis = profile.basis;
  const base = basis ? { basis } : {};

  if (host.os === 'macos') {
    // plans/04 section 11.4: macOS sessions run in a VM sized to the profile; not planned by this package.
    const unsupported = (field: string, requested: unknown) =>
      entries.push({
        field,
        requested,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('no-mechanism', 'macOS uses per-session VMs (plans/04 section 11.4), planned elsewhere'),
        ...base,
        sources: [SRC_04],
      });
    unsupported('performance.cores', profile.logicalProcessors);
    if (profile.enforceGB !== undefined) unsupported('memory.enforceGB', profile.enforceGB);
    return { host: host.os, cpus: [], cdp: {}, entries };
  }

  // --- Host capability gate (Linux delegation) ---------------------------------------------------------------
  let gate: { status: ReportStatus; code?: 'delegate-missing' | 'unknown-input'; detail?: string } = {
    status: 'exact',
  };
  if (host.os === 'linux') {
    if (host.cgroupDelegation === false) {
      gate = {
        status: 'unsupported',
        code: 'delegate-missing',
        detail: 'user@.service lacks Delegate=cpu cpuset io memory pids (plans/04 section 11.2)',
      };
    } else if (host.cgroupDelegation === undefined) {
      gate = {
        status: 'approximate',
        code: 'unknown-input',
        detail: DELEGATION_UNCHECKED,
      };
    }
  }

  // --- Cores -------------------------------------------------------------------------------------------------
  const enforceCores = profile.enforceCores !== false;
  const sel = selectCpus(profile, host);
  const coresVia = host.os === 'linux' ? 'cgroup:cpuset.cpus' : 'job:JOB_OBJECT_LIMIT_AFFINITY';
  if (enforceCores) {
    const status = lowerStatus(sel.expected, gate.status);
    const code = sel.expected !== 'exact' ? sel.reasonCode : gate.code;
    const detail = sel.expected !== 'exact' ? sel.detail : gate.detail;
    entries.push(
      withReason(
        {
          field: 'performance.cores',
          requested: profile.logicalProcessors,
          ...(sel.cpus.length !== profile.logicalProcessors ? { applied: sel.cpus.length } : {}),
          mechanism: 'host',
          via: coresVia,
          expected: status,
          ...base,
          sources: [SRC_04, SRC_07_B],
        },
        code,
        detail,
      ),
    );
  } else {
    entries.push({
      field: 'performance.cores',
      requested: profile.logicalProcessors,
      mechanism: 'none',
      via: 'none',
      expected: 'unsupported',
      reason: reason('not-applied', 'performance.cores.enforce is false'),
      ...base,
    });
  }
  entries.push({
    field: 'cpu.hardwareConcurrency',
    requested: profile.logicalProcessors,
    mechanism: 'native-hook',
    via: 'cdp:Emulation.setHardwareConcurrencyOverride',
    expected: 'exact',
    ...base,
    sources: [SRC_07_B],
  });

  // --- Memory ------------------------------------------------------------------------------------------------
  let memMax: number | undefined;
  if (profile.enforceGB !== undefined) {
    const requestedBytes = Math.round(profile.enforceGB * GIB);
    const hostBytes = Math.round(host.memoryGB * GIB);
    memMax = Math.min(requestedBytes, hostBytes);
    const hostLimited = requestedBytes > hostBytes;
    const status = lowerStatus(hostLimited ? 'approximate' : 'exact', gate.status);
    entries.push(
      withReason(
        {
          field: 'memory.enforceGB',
          requested: profile.enforceGB,
          ...(hostLimited ? { applied: host.memoryGB } : {}),
          mechanism: 'host',
          via: host.os === 'linux' ? 'cgroup:memory.max' : 'job:JOB_OBJECT_LIMIT_JOB_MEMORY',
          expected: status,
          ...base,
          sources: [SRC_04, SRC_07_C],
        },
        hostLimited ? 'host-limited' : gate.code,
        hostLimited ? `host has ${host.memoryGB} GB; the limit cannot exceed host RAM` : gate.detail,
      ),
    );
    if (host.os === 'windows' && (profile.swapGB ?? 0) === 0) {
      // Job memory limits commit charge; Windows has no per-job swap switch.
      entries.push({
        field: 'memory.swapGB',
        requested: 0,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('no-mechanism', 'job objects limit committed memory, not paging'),
        ...base,
      });
    }
  }

  // --- CPU speed ---------------------------------------------------------------------------------------------
  let rate: number | undefined;
  let frequencyCap: FrequencyCapPlan | undefined;
  const cpu = profile.cpu;
  if (cpu && cpu.mode !== 'none' && cpu.technique === 'frequency-cap') {
    const fc = planFrequencyCap(
      cpu.capMHz,
      sel.cpus,
      { ...host.frequency, os: host.os },
      ids.sessionId,
      cpu.mode === 'calibrated',
    );
    entries.push({
      ...fc.entry,
      ...base,
      ...(cpu.calibrationRecord
        ? { note: [fc.entry.note, `record ${cpu.calibrationRecord}`].filter(Boolean).join('; ') }
        : {}),
    });
    if ('commands' in fc) frequencyCap = fc;
  } else if (cpu && cpu.mode === 'calibrated' && cpu.calibration) {
    const cal = cpu.calibration;
    const field = 'performance.cpuThrottle';
    const recordNote = cpu.calibrationRecord ? `record ${cpu.calibrationRecord}` : undefined;
    if (cal.status === 'unsupported') {
      entries.push({
        field,
        requested: 'calibrated',
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: cal.reason,
        ...base,
        ...(recordNote ? { note: recordNote } : {}),
        sources: [SRC_07_A],
      });
    } else {
      rate = cdpThrottlingRate(cal.rate);
      const slower = cal.rate < 1;
      const status = slower ? 'unsupported' : lowerStatus(cal.status, gate.status);
      const fmt = (v: number) => v.toFixed(3);
      const note = [
        `rate ${fmt(cal.rate)}${cal.interval ? `, ${Math.round(cal.confidence * 100)}% CI [${fmt(cal.interval[0])}, ${fmt(cal.interval[1])}]` : ', no interval'}`,
        `categories ${Object.values(cal.categories)
          .map((c) => `${c.category} ${fmt(c.rate)} (${c.method})`)
          .join(', ')}`,
        recordNote,
      ]
        .filter(Boolean)
        .join('; ');
      let code: Parameters<typeof reason>[0] | undefined;
      let detail: string | undefined;
      if (slower) {
        code = 'host-limited';
        detail = `host is slower than the target (rate ${fmt(cal.rate)} < 1); throttling cannot speed it up`;
      } else if (cal.status === 'approximate' && cal.reason) {
        code = cal.reason.code;
        detail = cal.reason.detail;
      } else if (gate.status !== 'exact') {
        code = gate.code;
        detail = gate.detail;
      }
      const entry = withReason(
        {
          field,
          requested: 'calibrated',
          applied: rate,
          mechanism: 'host',
          via: host.os === 'linux' ? 'cgroup:cpu.max+cdp' : 'job:JobObjectCpuRateControlInformation+cdp',
          expected: status,
          ...base,
          sources: [SRC_04, SRC_07_A],
        },
        code,
        detail,
      );
      entries.push({ ...entry, note: entry.note ? `${entry.note}; ${note}` : note });
    }
  } else if (cpu && cpu.mode !== 'none') {
    const field = 'performance.cpuThrottle';
    if (cpu.rate === undefined) {
      entries.push({
        field,
        requested: cpu.mode,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason(
          cpu.mode === 'calibrated' ? 'no-evidence' : 'unknown-input',
          cpu.mode === 'calibrated' ? 'no calibration record for this host, browser and CPU' : 'rate missing',
        ),
        ...base,
        sources: [SRC_07_A],
      });
    } else {
      rate = cdpThrottlingRate(cpu.rate);
      const slower = cpu.rate < 1;
      // A calibrated rate is accepted within ±15% of the device (plans/07 A5): close. A fixed rate is applied as asked.
      const target: ReportStatus = cpu.mode === 'calibrated' ? 'close' : 'exact';
      const status = slower ? 'unsupported' : lowerStatus(target, gate.status);
      entries.push(
        withReason(
          {
            field,
            requested: cpu.mode === 'calibrated' ? 'calibrated' : cpu.rate,
            applied: rate,
            mechanism: 'host',
            via: host.os === 'linux' ? 'cgroup:cpu.max+cdp' : 'job:JobObjectCpuRateControlInformation+cdp',
            expected: status,
            ...base,
            ...(cpu.calibrationRecord ? { note: `record ${cpu.calibrationRecord}` } : {}),
            sources: [SRC_04, SRC_07_A],
          },
          slower ? 'host-limited' : gate.code,
          slower ? `host is slower than the target (rate ${cpu.rate} < 1); throttling cannot speed it up` : gate.detail,
        ),
      );
    }
  }

  // --- Disk --------------------------------------------------------------------------------------------------
  const hasIo = profile.readMBps !== undefined || profile.writeMBps !== undefined;
  const ioTarget = host.os === 'linux' ? host.ioDevice : host.ioVolume;
  if (hasIo) {
    const status = ioTarget ? lowerStatus('exact', gate.status) : 'approximate';
    entries.push(
      withReason(
        {
          field: 'storage.throughput',
          requested: { readMBps: profile.readMBps, writeMBps: profile.writeMBps },
          mechanism: 'host',
          via: host.os === 'linux' ? 'cgroup:io.max' : 'job:SetIoRateControlInformationJobObject',
          expected: status,
          ...base,
          sources: [SRC_04],
        },
        ioTarget ? gate.code : 'unknown-input',
        ioTarget ? gate.detail : 'session disk device not given',
      ),
    );
  }

  const quota = rate !== undefined ? cpuQuota(rate, sel.cpus.length, host.logicalProcessors) : undefined;
  const cdp: ResourcePlan['cdp'] = {
    setHardwareConcurrencyOverride: { hardwareConcurrency: profile.logicalProcessors },
    ...(rate !== undefined ? { setCPUThrottlingRate: { rate } } : {}),
  };
  const fcOut = frequencyCap ? { frequencyCap } : {};

  if (host.os === 'linux') {
    const slice = ids.slice ?? 'devicelab.slice';
    const unit = `session-${ids.sessionId}.scope`;
    const properties: Array<[string, string]> = [];
    const files: Record<string, string> = {};
    if (enforceCores) {
      properties.push(['AllowedCPUs', cpuList(sel.cpus)]);
      files['cpuset.cpus'] = cpuList(sel.cpus);
    }
    if (quota) {
      properties.push(['CPUQuota', `${quota.systemdCpuQuotaPct}%`]);
      files['cpu.max'] = quota.cpuMax;
    }
    if (memMax !== undefined) {
      const high = Math.round(memMax * MEMORY_HIGH_RATIO);
      const swap = Math.round((profile.swapGB ?? 0) * GIB);
      properties.push(['MemoryMax', `${memMax}`], ['MemoryHigh', `${high}`], ['MemorySwapMax', `${swap}`]);
      files['memory.max'] = `${memMax}`;
      files['memory.high'] = `${high}`;
      files['memory.swap.max'] = `${swap}`;
      files['memory.oom.group'] = '0';
    }
    if (hasIo && host.ioDevice) {
      const io: string[] = [];
      if (profile.readMBps !== undefined) {
        const bps = Math.round(profile.readMBps * MB);
        properties.push(['IOReadBandwidthMax', `${host.ioDevice} ${bps}`]);
        io.push(`rbps=${bps}`);
      }
      if (profile.writeMBps !== undefined) {
        const bps = Math.round(profile.writeMBps * MB);
        properties.push(['IOWriteBandwidthMax', `${host.ioDevice} ${bps}`]);
        io.push(`wbps=${bps}`);
      }
      files['io.max'] = `${host.ioDevice} ${io.join(' ')}`;
    }
    properties.push(['TasksMax', `${DEFAULT_TASKS_MAX}`]);
    files['pids.max'] = `${DEFAULT_TASKS_MAX}`;
    const argv = ['systemd-run', '--user', '--scope', `--unit=${unit}`, `--slice=${slice}`, '-p', 'Delegate=yes'];
    for (const [k, v] of properties) argv.push('-p', `${k}=${v}`);
    return {
      host: host.os,
      cpus: sel.cpus,
      cdp,
      ...fcOut,
      entries,
      linux: {
        unit,
        slice,
        properties,
        cgroupFiles: files,
        command: {
          argv,
          requiresAdmin: false,
          executed: false,
          purpose: 'create the session scope over D-Bus StartTransientUnit (delegated user manager, no root)',
          undo: ['systemctl', '--user', 'stop', unit],
        },
      },
    };
  }

  // Windows job object (plans/04 section 11.3).
  const groupSize = host.processorGroupSize ?? 64;
  const flags = ['JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE'];
  const win: WindowsJobPlan = {
    steps: [
      'CreateJobObjectW',
      'SetInformationJobObject(JobObjectExtendedLimitInformation)',
      'CreateProcessW(CREATE_SUSPENDED)',
      'AssignProcessToJobObject',
      'ResumeThread',
    ],
    basicLimitFlags: flags,
    cpuSetIndices: sel.cpus,
  };
  if (enforceCores) {
    if (host.logicalProcessors <= groupSize) {
      flags.push('JOB_OBJECT_LIMIT_AFFINITY');
      win.affinityMask = affinityMask(sel.cpus);
    } else {
      const groups = new Map<number, number[]>();
      for (const c of sel.cpus) {
        const g = Math.floor(c / groupSize);
        groups.set(g, [...(groups.get(g) ?? []), c % groupSize]);
      }
      win.groupAffinity = [...groups].map(([group, cs]) => ({ group, mask: affinityMask(cs) }));
      win.steps.splice(2, 0, 'SetInformationJobObject(JobObjectGroupInformationEx)');
    }
  }
  if (memMax !== undefined) {
    flags.push('JOB_OBJECT_LIMIT_JOB_MEMORY');
    win.jobMemoryLimitBytes = memMax;
  }
  if (quota) {
    win.cpuRateControl = {
      flags: ['JOB_OBJECT_CPU_RATE_CONTROL_ENABLE', 'JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP'],
      cpuRate: quota.windowsCpuRate,
    };
    win.steps.splice(2, 0, 'SetInformationJobObject(JobObjectCpuRateControlInformation)');
  }
  if (hasIo && host.ioVolume) {
    // One bandwidth cap per volume: the job API has no separate read and write limits; the lower one applies.
    const mbps = Math.min(profile.readMBps ?? Number.POSITIVE_INFINITY, profile.writeMBps ?? Number.POSITIVE_INFINITY);
    win.ioRateControl = {
      volume: host.ioVolume,
      maxBandwidthBytesPerSec: Math.round(mbps * MB),
      flags: ['JOB_OBJECT_IO_RATE_CONTROL_ENABLE'],
    };
    win.steps.splice(2, 0, 'SetIoRateControlInformationJobObject');
    const io = entries.find((e) => e.field === 'storage.throughput');
    if (
      io &&
      profile.readMBps !== undefined &&
      profile.writeMBps !== undefined &&
      profile.readMBps !== profile.writeMBps
    ) {
      io.expected = 'approximate';
      io.reason = reason('mechanism-limited', 'one bandwidth cap per volume; the lower of read and write applies');
      io.applied = { readMBps: mbps, writeMBps: mbps };
      delete io.note;
    }
  }
  return { host: host.os, cpus: sel.cpus, cdp, ...fcOut, entries, windows: win };
}
