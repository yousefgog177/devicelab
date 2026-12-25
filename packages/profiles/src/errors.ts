import { DeviceLabError, type ProfileErrorReason, type SchemaIssue } from '@devicelab/schema';
import { formatPath } from './paths.js';

/** The parts of a Zod issue this module reads (structural, so this package needs no zod dependency). */
interface Issue {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly errors?: readonly (readonly Issue[])[];
}
interface IssueList {
  readonly issues: readonly Issue[];
}

/** Flattens Zod issues (including union branches) into path + message pairs. */
export function toSchemaIssues(issues: readonly Issue[], prefix: readonly PropertyKey[] = []): SchemaIssue[] {
  const out: SchemaIssue[] = [];
  for (const issue of issues) {
    const path = [...prefix, ...issue.path];
    if (issue.code === 'invalid_union' && issue.errors && issue.errors.length > 0) {
      // Report the branch that got furthest (fewest issues), which is nearly always the one the author meant.
      const best = [...issue.errors].sort((a, b) => a.length - b.length)[0] ?? [];
      out.push(...toSchemaIssues(best, path));
      continue;
    }
    out.push({ path: formatPath(path.map(String)), message: issue.message, code: issue.code });
  }
  return out;
}

export function schemaError(what: string, error: IssueList, file?: string): DeviceLabError {
  const issues = toSchemaIssues(error.issues);
  const summary = issues
    .slice(0, 5)
    .map((i) => `${i.path || '(root)'}: ${i.message}`)
    .join('; ');
  return new DeviceLabError('EB_PROFILE_INVALID', `${what} is invalid: ${summary}`, {
    reason: 'SCHEMA',
    issues,
    cause: error,
    ...(file === undefined ? {} : { file }),
  });
}

export function profileError(
  reason: ProfileErrorReason,
  message: string,
  extra: { file?: string; details?: Record<string, unknown>; cause?: unknown } = {},
): DeviceLabError {
  return new DeviceLabError('EB_PROFILE_INVALID', message, { reason, ...extra });
}
