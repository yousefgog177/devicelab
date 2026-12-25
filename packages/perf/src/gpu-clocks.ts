/**
 * GPU clock-lock plans (plans/07-performance.md E1, plans/04-full-engine.md section 11.5). Commands are planned,
 * never executed; every vendor tool here needs Administrator or root.
 */
import type { Basis } from '@devicelab/schema';
import { type PerfPlanEntry, type PlannedCommand, reason } from './plan.js';

export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';

export interface GpuClockTarget {
  vendor: GpuVendor;
  /** Profile GPU model (`nvidia-rtx-3060-laptop-80w` part id or marketing name). */
  model: string;
  /** Core clock range measured on the target device under MotionMark (plans/07 E1). */
  gpuClockMHz?: [number, number];
  memoryClockMHz?: [number, number];
  powerLimitW?: number;
  basis?: Basis;
}

export interface GpuClockHost {
  vendor: GpuVendor;
  model: string;
  /** nvidia-smi / rocm-smi GPU index. */
  index?: number;
  /** Whether the agent can run elevated commands; undefined when unchecked. */
  admin?: boolean;
}

export interface GpuClockPlan {
  commands: PlannedCommand[];
  entry: PerfPlanEntry;
}

const SRC = [
  'plans/07-performance.md#e1-full-mode-technique-the-profiles-gpu-at-its-device-clocks',
  'plans/04-full-engine.md#115-cpu-speed-and-gpu-clocks',
];

function range(r: [number, number]): string {
  const [a, b] = r[0] <= r[1] ? r : [r[1], r[0]];
  return `${Math.round(a)},${Math.round(b)}`;
}

/** Plans the clock lock for the profile's GPU on a host GPU of the same model. */
export function planGpuClocks(target: GpuClockTarget, host: GpuClockHost): GpuClockPlan {
  const base = target.basis ? { basis: target.basis } : {};
  const requested = {
    gpuClockMHz: target.gpuClockMHz,
    memoryClockMHz: target.memoryClockMHz,
    powerLimitW: target.powerLimitW,
  };
  const entryBase = { field: 'performance.gpu.clocks', requested, ...base, sources: SRC };

  if (target.vendor === 'intel' || target.vendor === 'apple') {
    // plans/07 E1: Intel and Apple GPUs run in the profile's own device model; no clock lock.
    return {
      commands: [],
      entry: {
        ...entryBase,
        mechanism: 'host',
        via: 'host:device-model',
        expected: 'close',
        note: 'runs on the profile device model; within ±15% on MotionMark is the acceptance bar (plans/07 E4)',
      },
    };
  }
  if (host.vendor !== target.vendor || host.model !== target.model) {
    return {
      commands: [],
      entry: {
        ...entryBase,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('host-limited', `host GPU ${host.vendor} ${host.model} is not the profile GPU ${target.model}`),
      },
    };
  }
  if (!target.gpuClockMHz) {
    return {
      commands: [],
      entry: {
        ...entryBase,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('unknown-input', 'GPU part has no device clock range'),
      },
    };
  }

  const i = `${host.index ?? 0}`;
  const commands: PlannedCommand[] = [];
  const cmd = (argv: string[], purpose: string, undo?: string[]): void => {
    commands.push({ argv, requiresAdmin: true, executed: false, purpose, ...(undo ? { undo } : {}) });
  };
  let via: string;
  let mechanismLimited: string | undefined;
  if (target.vendor === 'nvidia') {
    via = 'host:nvidia-smi --lock-gpu-clocks';
    cmd(['nvidia-smi', '-i', i, '--persistence-mode=1'], 'keep the driver loaded so locks persist', [
      'nvidia-smi',
      '-i',
      i,
      '--persistence-mode=0',
    ]);
    cmd(['nvidia-smi', '-i', i, `--lock-gpu-clocks=${range(target.gpuClockMHz)}`], 'lock core clocks', [
      'nvidia-smi',
      '-i',
      i,
      '--reset-gpu-clocks',
    ]);
    if (target.memoryClockMHz) {
      cmd(['nvidia-smi', '-i', i, `--lock-memory-clocks=${range(target.memoryClockMHz)}`], 'lock memory clocks', [
        'nvidia-smi',
        '-i',
        i,
        '--reset-memory-clocks',
      ]);
    }
    if (target.powerLimitW !== undefined) {
      // Undo restores the default limit; the caller substitutes the value nvidia-smi -q -d POWER reports.
      cmd(['nvidia-smi', '-i', i, `--power-limit=${Math.round(target.powerLimitW)}`], 'set the device power limit');
    }
  } else if (target.vendor === 'amd') {
    // plans/07 E1: rocm-smi --setperfdeterminism <MHz> pins one sclk ceiling (plans/04 section 11.5 names --setsclk).
    via = 'host:rocm-smi --setperfdeterminism';
    cmd(['rocm-smi', '-d', i, '--setperfdeterminism', `${Math.round(target.gpuClockMHz[1])}`], 'cap the core clock', [
      'rocm-smi',
      '-d',
      i,
      '--resetclocks',
    ]);
    if (target.powerLimitW !== undefined) {
      cmd(['rocm-smi', '-d', i, '--setpoweroverdrive', `${Math.round(target.powerLimitW)}`], 'set the power limit', [
        'rocm-smi',
        '-d',
        i,
        '--resetpoweroverdrive',
      ]);
    }
    if (target.memoryClockMHz) mechanismLimited = 'rocm-smi plan locks the core clock ceiling only, not memory clocks';
  } else {
    return {
      commands: [],
      entry: {
        ...entryBase,
        mechanism: 'none',
        via: 'none',
        expected: 'unsupported',
        reason: reason('no-mechanism', `no clock-lock tool for vendor ${target.vendor}`),
      },
    };
  }

  const entry: PerfPlanEntry = { ...entryBase, mechanism: 'host', via, expected: 'close' };
  if (host.admin === false) {
    return {
      commands,
      entry: {
        ...entry,
        expected: 'unsupported',
        reason: reason('host-limited', 'clock locks need Administrator or root; the agent is not elevated'),
      },
    };
  }
  if (mechanismLimited) {
    entry.expected = 'approximate';
    entry.reason = reason('mechanism-limited', mechanismLimited);
  } else if (host.admin === undefined) {
    entry.expected = 'approximate';
    entry.reason = reason('unknown-input', 'elevation not checked; commands need Administrator or root');
  }
  return { commands, entry };
}
