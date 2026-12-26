/**
 * @devicelab/perf: the pure core of performance shaping (plans/07-performance.md, plans/04-full-engine.md section 11).
 * Calibration math, resource-shaping plans as data (Linux cgroup v2 scopes, Windows job objects, GPU clock locks)
 * and the GPU performance model hook. Nothing here executes a command or changes the system, except the Windows job
 * executor (windows-job.ts: `applyWindowsJob`, `prepareWindowsJob`), the Linux cgroup executor (linux-scope.ts:
 * `prepareLinuxScope`) and the calibration runner (calibrate-runner.ts: `runCalibration` starts a browser), which
 * callers opt into explicitly. The `devicelab doctor` host checks (host-check.ts) read files and run read-only queries
 * only.
 */
export const packageName = '@devicelab/perf';

export * from './bootstrap.js';
export * from './calibrate-runner.js';
export * from './calibrated-rate.js';
export * from './calibration.js';
export * from './calibration-record.js';
export * from './cdp.js';
export * from './cpu-suite.js';
export * from './frequency-cap.js';
export * from './gpu-clocks.js';
export * from './gpu-model.js';
export * from './host-check.js';
export * from './linux-scope.js';
export * from './plan.js';
export * from './resources.js';
export * from './windows-job.js';
