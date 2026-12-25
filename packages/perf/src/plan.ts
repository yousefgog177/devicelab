import type { Basis, Reason, ReasonCode, ReportMechanism, ReportStatus } from '@devicelab/schema';

/**
 * One planned report entry (ADR 0010, same shape as @devicelab/graphics `PlanEntry` but with the ADR 10 mechanism
 * vocabulary). `expected` is the plan-time status; the session's report sets `status` and awards `exact` only with
 * matching evidence. `reason` is set for `approximate` and `unsupported`.
 */
export interface PerfPlanEntry {
  /** Dotted report path (`performance.cores`, `memory.enforceGB`). */
  field: string;
  requested: unknown;
  /** The value actually applied, when it differs from `requested`. */
  applied?: unknown;
  mechanism: ReportMechanism;
  /** `job:JOB_OBJECT_LIMIT_AFFINITY`, `cgroup:cpuset.cpus`, `cdp:Emulation.setCPUThrottlingRate`, ... */
  via: string;
  expected: ReportStatus;
  reason?: Reason;
  note?: string;
  basis?: Basis;
  /** Plan citations (never verification evidence). */
  sources?: string[];
}

export function reason(code: ReasonCode, detail?: string): Reason {
  return detail === undefined ? { code } : { code, detail };
}

/**
 * A command the shaping layer would run. Never executed by this package: `executed` is always false, and
 * `requiresAdmin` marks commands that need elevation (root, Administrator) on the host.
 */
export interface PlannedCommand {
  argv: string[];
  requiresAdmin: boolean;
  executed: false;
  purpose: string;
  /** The command that undoes this one at teardown, when there is one. */
  undo?: string[];
}
