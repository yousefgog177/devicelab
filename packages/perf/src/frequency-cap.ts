/**
 * Frequency-cap planning (plans/07-performance.md A3, "Full mode technique: frequency-matched host"). The cap is
 * returned as planned commands with paired undo commands; nothing here runs a command or writes a file.
 *
 * - Windows: a dedicated power scheme duplicated from Balanced, with PROCFREQMAX (MHz), PROCTHROTTLEMAX (percent)
 *   and boost mode disabled on AC and DC, then activated. Needs Administrator. Undo re-activates the previous scheme
 *   and deletes the devicelab scheme.
 * - Linux: cpufreq sysfs writes of `scaling_max_freq` on the session's cores (or `cpupower frequency-set`), with
 *   turbo/boost off. Needs root. Undo writes back the previous (or hardware maximum) values.
 * - macOS: not capped (A3: the grid host is the profile's own Mac model).
 */
import type { ReportStatus } from '@devicelab/schema';
import { type PerfPlanEntry, type PlannedCommand, reason } from './plan.js';
import { cpuList, type HostOs } from './resources.js';

/**
 * Power scheme and setting GUIDs (powercfg aliases in comments). Settings are addressed by alias in the argv.
 * Checked against `powercfg /aliases` and `powercfg /qh SCHEME_CURRENT SUB_PROCESSOR` on Windows 11 build 26300.
 */
export const POWERCFG_GUIDS = Object.freeze({
  /** SCHEME_BALANCED */
  schemeBalanced: '381b4222-f694-41f0-9685-ff5bb260df2e',
  /** SUB_PROCESSOR */
  subProcessor: '54533251-82be-4824-96c1-47b60b740d00',
  /** PROCFREQMAX: maximum processor frequency, MHz, 0 = no limit */
  procFreqMax: '75b0ae3f-bce0-45a7-8c89-c9611c25e100',
  /** PROCTHROTTLEMAX: maximum processor state, percent */
  procThrottleMax: 'bc5038f7-23e0-4960-96da-33abaf5935ec',
  /** PROCFREQMAX1: maximum processor frequency for Processor Power Efficiency Class 1 (performance cores), MHz */
  procFreqMax1: '75b0ae3f-bce0-45a7-8c89-c9611c25e101',
  /** PROCTHROTTLEMAX1: maximum processor state for Processor Power Efficiency Class 1, percent */
  procThrottleMax1: 'bc5038f7-23e0-4960-96da-33abaf5935ed',
  /** PERFBOOSTMODE: processor performance boost mode, 0 = disabled */
  perfBoostMode: 'be337238-0d82-4146-a960-4f3749d470c7',
});

/** Default GUID of the devicelab session power scheme (callers may pass their own per session). */
export const DEVICELAB_POWER_SCHEME_GUID = 'e9b0c0de-7a3f-4c1e-9d2b-5e17f0a1c2d3';

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CpufreqDriver = 'acpi-cpufreq' | 'intel_pstate' | 'amd-pstate' | 'other';

export interface FrequencyCapHost {
  os: HostOs;
  /** `devicelab doctor` result: writable cpufreq files or power-plan rights. Undefined: not checked. */
  frequencyControl?: boolean;
  /** Highest frequency the session cores reach (turbo excluded), MHz. Caps above it are host-limited. */
  maxMHz?: number;
  /** Nominal (base) frequency, MHz; used to derive Windows PROCTHROTTLEMAX. */
  baseMHz?: number;
  /**
   * Windows: the CPU has more than one Processor Power Efficiency Class (performance and efficiency cores). Windows
   * keeps separate maximum-frequency and maximum-state settings for class 1, so a hybrid host gets both. Undefined:
   * not checked.
   */
  hybrid?: boolean;
  /** Windows, hybrid: nominal frequency of the class 1 (performance) cores, MHz; derives PROCTHROTTLEMAX1. */
  performanceBaseMHz?: number;
  /** Linux cpufreq driver (plans/07 A3 table). */
  driver?: CpufreqDriver;
  /** Linux: plan `cpupower frequency-set` instead of sysfs writes. */
  linuxTool?: 'sysfs' | 'cpupower';
  /** Linux: `scaling_max_freq` (kHz) read before the session, restored at teardown. */
  previousScalingMaxKHz?: number;
  /** Windows: the active scheme GUID before the session (`powercfg /getactivescheme`), restored at teardown. */
  previousScheme?: string;
  /** Windows: the devicelab scheme GUID for this session (default {@link DEVICELAB_POWER_SCHEME_GUID}). */
  schemeGuid?: string;
}

export interface FrequencyCapPlan {
  /** Requested cap, MHz. */
  capMHz: number;
  /** Cap actually planned (clamped to the host's maximum). */
  appliedMHz: number;
  /** Logical processors capped (Linux); Windows power schemes are machine-wide. */
  cpus: number[];
  commands: PlannedCommand[];
  entry: PerfPlanEntry;
}

const SRC_07_A3 = 'plans/07-performance.md#a3-full-mode-technique-frequency-matched-host';
const FIELD = 'performance.cpuFrequencyCap';

function powercfg(...args: string[]): string[] {
  return ['powercfg', ...args];
}

function windowsCommands(capMHz: number, host: FrequencyCapHost, sessionId: string): PlannedCommand[] {
  const scheme = host.schemeGuid ?? DEVICELAB_POWER_SCHEME_GUID;
  const previous = host.previousScheme ?? POWERCFG_GUIDS.schemeBalanced;
  if (!GUID_RE.test(scheme)) throw new RangeError(`schemeGuid is not a GUID: ${scheme}`);
  if (!GUID_RE.test(previous)) throw new RangeError(`previousScheme is not a GUID: ${previous}`);
  const cmd = (argv: string[], purpose: string, undo: string[]): PlannedCommand => ({
    argv,
    requiresAdmin: true,
    executed: false,
    purpose,
    undo,
  });
  const out: PlannedCommand[] = [
    cmd(
      powercfg('/duplicatescheme', POWERCFG_GUIDS.schemeBalanced, scheme),
      'create the devicelab session power scheme from Balanced',
      powercfg('/delete', scheme),
    ),
    cmd(
      powercfg('/changename', scheme, `devicelab session ${sessionId}`),
      'name the scheme after the session',
      powercfg('/changename', scheme, 'devicelab'),
    ),
  ];
  const settings: Array<[string, number, number, string]> = [
    ['PROCFREQMAX', capMHz, 0, `cap the maximum processor frequency at ${capMHz} MHz`],
  ];
  if (host.baseMHz !== undefined && host.baseMHz > 0) {
    const pct = Math.min(100, Math.max(1, Math.ceil((100 * capMHz) / host.baseMHz)));
    settings.push(['PROCTHROTTLEMAX', pct, 100, `cap the maximum processor state at ${pct}%`]);
  }
  if (host.hybrid) {
    settings.push(['PROCFREQMAX1', capMHz, 0, `cap the performance cores' maximum frequency at ${capMHz} MHz`]);
    if (host.performanceBaseMHz !== undefined && host.performanceBaseMHz > 0) {
      const pct1 = Math.min(100, Math.max(1, Math.ceil((100 * capMHz) / host.performanceBaseMHz)));
      settings.push(['PROCTHROTTLEMAX1', pct1, 100, `cap the performance cores' maximum state at ${pct1}%`]);
    }
  }
  settings.push(['PERFBOOSTMODE', 0, 2, 'disable processor boost so results do not depend on temperature']);
  for (const [alias, value, restore, purpose] of settings) {
    for (const ac of ['/setacvalueindex', '/setdcvalueindex']) {
      out.push(
        cmd(
          powercfg(ac, scheme, 'SUB_PROCESSOR', alias, `${value}`),
          `${purpose} (${ac === '/setacvalueindex' ? 'AC' : 'DC'})`,
          powercfg(ac, scheme, 'SUB_PROCESSOR', alias, `${restore}`),
        ),
      );
    }
  }
  out.push(cmd(powercfg('/setactive', scheme), 'activate the session scheme', powercfg('/setactive', previous)));
  return out;
}

function linuxCommands(capMHz: number, cpus: readonly number[], host: FrequencyCapHost): PlannedCommand[] {
  const capKHz = Math.round(capMHz * 1000);
  const cmd = (argv: string[], purpose: string, undo: string[]): PlannedCommand => ({
    argv,
    requiresAdmin: true,
    executed: false,
    purpose,
    undo,
  });
  const out: PlannedCommand[] = [];
  const driver = host.driver ?? 'other';
  if (driver === 'intel_pstate') {
    const f = '/sys/devices/system/cpu/intel_pstate/no_turbo';
    out.push(cmd(['sh', '-c', `echo 1 > ${f}`], 'disable turbo (intel_pstate)', ['sh', '-c', `echo 0 > ${f}`]));
  } else if (driver === 'acpi-cpufreq' || driver === 'amd-pstate') {
    const f = '/sys/devices/system/cpu/cpufreq/boost';
    out.push(cmd(['sh', '-c', `echo 0 > ${f}`], `disable boost (${driver})`, ['sh', '-c', `echo 1 > ${f}`]));
  }
  if (host.linuxTool === 'cpupower') {
    const list = cpuList(cpus);
    const restore =
      host.previousScalingMaxKHz !== undefined
        ? `${Math.round(host.previousScalingMaxKHz / 1000)}MHz`
        : host.maxMHz !== undefined
          ? `${host.maxMHz}MHz`
          : undefined;
    const undo = restore
      ? ['cpupower', '-c', list, 'frequency-set', '--max', restore]
      : ['sh', '-c', restoreFromCpuinfo(cpus)];
    out.push(
      cmd(
        ['cpupower', '-c', list, 'frequency-set', '--max', `${capMHz}MHz`],
        `cap cores ${list} at ${capMHz} MHz`,
        undo,
      ),
    );
    return out;
  }
  for (const c of cpus) {
    const f = `/sys/devices/system/cpu/cpu${c}/cpufreq/scaling_max_freq`;
    const undo =
      host.previousScalingMaxKHz !== undefined
        ? ['sh', '-c', `echo ${host.previousScalingMaxKHz} > ${f}`]
        : ['sh', '-c', restoreFromCpuinfo([c])];
    out.push(cmd(['sh', '-c', `echo ${capKHz} > ${f}`], `cap cpu${c} at ${capMHz} MHz`, undo));
  }
  return out;
}

/** Shell fragment that restores `scaling_max_freq` from the hardware maximum (`cpuinfo_max_freq`). */
function restoreFromCpuinfo(cpus: readonly number[]): string {
  return cpus
    .map((c) => {
      const d = `/sys/devices/system/cpu/cpu${c}/cpufreq`;
      return `cat ${d}/cpuinfo_max_freq > ${d}/scaling_max_freq`;
    })
    .join('; ');
}

/**
 * Plans a frequency cap for the session's cores (plans/07 A3). `capMHz` is the frequency the closed loop converged
 * to (A2 step 5). Returns the commands and one ADR 0010 report entry; with `calibrated` the target status is
 * `close` (accepted within ±15%, A5), otherwise `exact`.
 */
export function planFrequencyCap(
  capMHz: number | undefined,
  cpus: readonly number[],
  host: FrequencyCapHost,
  sessionId: string,
  calibrated = true,
): FrequencyCapPlan | { entry: PerfPlanEntry } {
  const base = { field: FIELD, sources: [SRC_07_A3] };
  if (host.os === 'macos') {
    return {
      entry: {
        ...base,
        requested: capMHz,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('no-mechanism', 'macOS hosts are the target Mac model and run uncapped (plans/07 A3)'),
      },
    };
  }
  const via = host.os === 'windows' ? 'powercfg:SUB_PROCESSOR/PROCFREQMAX' : 'sysfs:cpufreq/scaling_max_freq';
  if (capMHz === undefined || !Number.isFinite(capMHz) || capMHz <= 0) {
    return {
      entry: {
        ...base,
        requested: capMHz,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('unknown-input', 'no converged frequency cap (calibration record missing capMHz)'),
      },
    };
  }
  if (host.frequencyControl === false) {
    return {
      entry: {
        ...base,
        requested: capMHz,
        mechanism: 'none',
        via,
        expected: 'unsupported',
        reason: reason('not-applied', 'no frequency-control access on this host (devicelab doctor)'),
      },
    };
  }
  const hostLimited = host.maxMHz !== undefined && capMHz > host.maxMHz;
  const appliedMHz = hostLimited ? (host.maxMHz as number) : capMHz;
  const commands =
    host.os === 'windows' ? windowsCommands(appliedMHz, host, sessionId) : linuxCommands(appliedMHz, cpus, host);

  let expected: ReportStatus = calibrated ? 'close' : 'exact';
  let entryReason: PerfPlanEntry['reason'];
  if (hostLimited) {
    expected = 'approximate';
    entryReason = reason('host-limited', `cap ${capMHz} MHz is above the host maximum ${host.maxMHz} MHz`);
  } else if (host.frequencyControl === undefined) {
    expected = 'approximate';
    entryReason = reason('unknown-input', 'frequency-control access not checked (devicelab doctor)');
  }
  const entry: PerfPlanEntry = {
    ...base,
    requested: capMHz,
    ...(hostLimited ? { applied: appliedMHz } : {}),
    mechanism: 'host',
    via,
    expected,
    ...(entryReason ? { reason: entryReason } : {}),
    ...(host.os === 'windows'
      ? {
          note: [
            'power schemes are machine-wide: every core is capped, not only the session cores',
            ...(host.hybrid === undefined
              ? [
                  'hybrid CPU not checked: the efficiency-class-1 settings (PROCFREQMAX1, PROCTHROTTLEMAX1) are not planned, so on a CPU with performance and efficiency cores the cap may not reach the performance cores',
                ]
              : []),
          ].join('; '),
        }
      : {}),
  };
  return { capMHz, appliedMHz, cpus: host.os === 'windows' ? [] : [...cpus], commands, entry };
}
