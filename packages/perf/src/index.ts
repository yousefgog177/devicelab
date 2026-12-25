/**
 * @devicelab/perf: the pure core of performance shaping (plans/07-performance.md, plans/04-full-engine.md section 11).
 * Calibration math, resource-shaping plans as data (Linux cgroup v2 scopes, Windows job objects, GPU clock locks)
 * and the GPU performance model hook. Nothing here executes a command or changes the system.
 */
export const packageName = '@devicelab/perf';

export * from './bootstrap.js';
export * from './calibration.js';
export * from './frequency-cap.js';
export * from './gpu-clocks.js';
export * from './gpu-model.js';
export * from './plan.js';
export * from './resources.js';
