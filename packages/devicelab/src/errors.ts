/**
 * devicelab errors (plans/02 "Error model", plans/09 "Errors and diagnostics"): one class with a stable `code`, a
 * one-sentence message, a `cause` chain, a fix and a docs link.
 *
 * The class is @devicelab/schema's `DeviceLabError`, so every package throws and recognises the same type. Two other
 * error types reach this package from its dependencies and are recognised by their `code`:
 * - @devicelab/full's own `DeviceLabError` (its header says it moves to the shared module later);
 * - @devicelab/rules' `RuleViolationError` (`EB_RULE_VIOLATION`).
 */
import {
  DeviceLabError,
  type DeviceLabErrorOptions,
  ERROR_CODES,
  type ErrorCode,
  isDeviceLabError,
} from '@devicelab/schema';

export { DeviceLabError, type DeviceLabErrorOptions, ERROR_CODES, type ErrorCode, isDeviceLabError };

/**
 * Codes this package raises that the schema list does not have yet.
 * TODO(@devicelab/schema): add `EB_CONFIG_INVALID` to `ERROR_CODES`; until then it is cast in {@link devicelabError}.
 */
export type DeviceLabCode = ErrorCode | 'EB_CONFIG_INVALID';

export interface ErrorExtras extends DeviceLabErrorOptions {
  /** What to do about it: a command, an option or a setting. Stored in `details.fix`. */
  fix?: string;
}

/** Creates an devicelab error; `fix` goes into `details.fix`. */
export function devicelabError(code: DeviceLabCode, message: string, extras: ErrorExtras = {}): DeviceLabError {
  const { fix, ...options } = extras;
  const details = { ...(options.details ?? {}), ...(fix === undefined ? {} : { fix }) };
  return new DeviceLabError(code as ErrorCode, message, { ...options, details });
}

/** The `EB_*` code of any devicelab error (schema, @devicelab/full or @devicelab/rules), else undefined. */
export function errorCode(e: unknown): string | undefined {
  if (typeof e !== 'object' || e === null || !('code' in e)) return undefined;
  const code = (e as { code: unknown }).code;
  return typeof code === 'string' && code.startsWith('EB_') ? code : undefined;
}

/** A plain description of an error, for printing and `--json` output. */
export interface ErrorInfo {
  code?: string;
  reason?: string;
  message: string;
  fix?: string;
  docs?: string;
  details?: Record<string, unknown>;
  cause?: string;
}

export function describeError(e: unknown): ErrorInfo {
  if (!(e instanceof Error)) return { message: String(e) };
  const info: ErrorInfo = { message: e.message };
  const code = errorCode(e);
  if (code !== undefined) info.code = code;
  if (isDeviceLabError(e)) {
    if (e.reason !== undefined) info.reason = e.reason;
    info.docs = e.docs;
    const { fix, ...details } = e.details as Record<string, unknown>;
    if (typeof fix === 'string') info.fix = fix;
    if (Object.keys(details).length > 0) info.details = details;
  }
  if (e.cause instanceof Error) info.cause = e.cause.message;
  return info;
}
