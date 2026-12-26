import type { Rule } from '../engine.js';
import { browserRules } from './browser.js';
import { cpuRules } from './cpu.js';
import { displayRules } from './display.js';
import { fontsRules } from './fonts.js';
import { gpuRules } from './gpu.js';
import { hardwareRules } from './hardware.js';
import { networkRules } from './network.js';
import { provenanceRules } from './provenance.js';
import { themeRules } from './theme.js';

/** Every built-in rule, sorted by id. */
export const builtinRules: readonly Rule[] = Object.freeze(
  [
    ...browserRules,
    ...cpuRules,
    ...gpuRules,
    ...hardwareRules,
    ...displayRules,
    ...networkRules,
    ...provenanceRules,
    ...fontsRules,
    ...themeRules,
  ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
);

export * from './browser.js';
export * from './cpu.js';
export * from './display.js';
export * from './fonts.js';
export * from './gpu.js';
export * from './hardware.js';
export * from './network.js';
export * from './provenance.js';
export * from './theme.js';
