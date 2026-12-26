/**
 * @devicelab/cli: the `devicelab` command-line tool (plans/09 "CLI"). The `devicelab` binary is `dist/bin.js`; `runCli`
 * runs one invocation in-process (tests, other tools).
 */
export const packageName = '@devicelab/cli';

export { COMMANDS, EXIT, exitCodeFor, type RunCliOptions, runCli } from './cli.js';
export {
  type DoctorArea,
  type DoctorCheck,
  type DoctorDeps,
  type DoctorResult,
  formatDoctor,
  runDoctor,
} from './commands/doctor.js';
export type { Command } from './commands/shared.js';
export { type CliDeps, type CliIo, UsageError } from './context.js';
