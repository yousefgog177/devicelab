/**
 * devicelab errors (plans/02 "Error model"): typed, with a stable `code`, a `cause` chain and a docs link.
 *
 * The class lives here, in the lowest package of the graph, so every package can throw and recognise it.
 * `reason` refines a code without adding new top-level codes (for example `EB_PROFILE_INVALID` with
 * `reason: 'PROFILE_CYCLE'`, the cycle error plans/03 section 3 names).
 */

export const ERROR_CODES = [
  'EB_PROFILE_INVALID',
  'EB_RULE_VIOLATION',
  'EB_ENGINE_UNAVAILABLE',
  'EB_COMPONENT_MISSING',
  'EB_BROWSER_LAUNCH',
  'EB_PROTOCOL',
  'EB_TIMEOUT',
  'EB_GRID_PLACEMENT',
  'EB_SNAPSHOT',
  'EB_REPLAY_DIVERGED',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Sub-codes of `EB_PROFILE_INVALID` and `EB_RULE_VIOLATION` raised by schema and profile resolution. */
export type ProfileErrorReason =
  | 'PARSE' // a file is not valid JSON
  | 'SCHEMA' // a profile, part, matrix or resolved profile fails the Zod schema
  | 'SCHEMA_VERSION' // schemaVersion newer than this package supports
  | 'PROFILE_NOT_FOUND'
  | 'PART_NOT_FOUND'
  | 'MATRIX_NOT_FOUND'
  | 'DUPLICATE_ID'
  | 'FILE_NAME' // file name or directory disagrees with id or kind
  | 'PROFILE_CYCLE' // extends cycle (plans/03 section 3)
  | 'EXTENDS_DEPTH' // extends deeper than the maximum of 8
  | 'REF_KIND' // a ref names a part of the wrong kind for its section
  | 'DIRECTIVE' // a misused $replace / $append / $remove
  | 'MATRIX' // invalid matrix (template, duplicate generated ids)
  | 'RUNTIME_FIELD' // a runtime update touches a field that cannot change during a session
  | 'RULES'; // the rules engine reported error findings

export interface SchemaIssue {
  path: string;
  message: string;
  code?: string;
}

export interface DeviceLabErrorOptions {
  cause?: unknown;
  reason?: ProfileErrorReason;
  /** File the error is about, when there is one. */
  file?: string;
  issues?: readonly SchemaIssue[];
  details?: Readonly<Record<string, unknown>>;
}

const DOCS_BASE = 'https://github.com/yousefgog177/devicelab/blob/main/docs/errors.md';

export class DeviceLabError extends Error {
  readonly code: ErrorCode;
  readonly reason: ProfileErrorReason | undefined;
  readonly file: string | undefined;
  readonly issues: readonly SchemaIssue[];
  readonly details: Readonly<Record<string, unknown>>;
  readonly docs: string;

  constructor(code: ErrorCode, message: string, options: DeviceLabErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'DeviceLabError';
    this.code = code;
    this.reason = options.reason;
    this.file = options.file;
    this.issues = options.issues ?? [];
    this.details = options.details ?? {};
    this.docs = `${DOCS_BASE}#${(options.reason ?? code).toLowerCase()}`;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      reason: this.reason,
      message: this.message,
      file: this.file,
      issues: this.issues,
      details: this.details,
      docs: this.docs,
    };
  }
}

export function isDeviceLabError(e: unknown, code?: ErrorCode): e is DeviceLabError {
  return e instanceof DeviceLabError && (code === undefined || e.code === code);
}
