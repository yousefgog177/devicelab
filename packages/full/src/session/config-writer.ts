/**
 * Writes the launch-time files into the session root (plans/04 §1 "config writer"): `Default/Preferences`,
 * `Local State`, and the session's policy file.
 *
 * Policies take effect only where the browser reads them. Scoping them to one session needs a per-session OS user,
 * a bind-mounted policy directory or a user-scoped configuration profile (plans/04 §4.3); a PolicyWriter that can do
 * that is injected. The default writer only writes `<session-root>/policies/managed/devicelab.json` and reports the
 * policies as not applied, so the report never claims them. It never writes the host user's registry or /etc.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LaunchPlan, PolicySpec } from '../types.js';

export interface PolicyWriteResult {
  applied: boolean;
  location: string;
  detail: string;
}

export interface PolicyWriter {
  write(policies: PolicySpec[], plan: LaunchPlan, sessionRoot: string): Promise<PolicyWriteResult>;
  cleanup?(): Promise<void>;
}

export const sessionFilePolicyWriter: PolicyWriter = {
  async write(policies, _plan, sessionRoot) {
    const dir = path.join(sessionRoot, 'policies', 'managed');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'devicelab.json');
    await writeFile(file, `${JSON.stringify(Object.fromEntries(policies.map((p) => [p.name, p.value])), null, 2)}\n`);
    return {
      applied: false,
      location: file,
      detail:
        'policies written to the session root only; no session-scoped policy writer (per-session OS user, mount namespace or configuration profile) is configured',
    };
  },
};

export interface WrittenConfig {
  userDataDir: string;
  preferencesFile: string;
  localStateFile: string;
  policies?: PolicyWriteResult;
}

export async function writeLaunchConfig(
  plan: LaunchPlan,
  sessionRoot: string,
  policyWriter: PolicyWriter = sessionFilePolicyWriter,
): Promise<WrittenConfig> {
  const userDataDir = path.join(sessionRoot, 'user-data');
  const preferencesFile = path.join(userDataDir, 'Default', 'Preferences');
  const localStateFile = path.join(userDataDir, 'Local State');
  await mkdir(path.dirname(preferencesFile), { recursive: true });
  await writeFile(preferencesFile, JSON.stringify(plan.preferences));
  await writeFile(localStateFile, JSON.stringify(plan.localState));
  const out: WrittenConfig = { userDataDir, preferencesFile, localStateFile };
  if (plan.policies.length > 0) out.policies = await policyWriter.write(plan.policies, plan, sessionRoot);
  return out;
}
