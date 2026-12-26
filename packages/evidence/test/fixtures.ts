import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fidelityOf, type ReportEntry } from '@devicelab/schema';
import { onTestFinished } from 'vitest';
import type { EvidenceInput, EvidenceKey } from '../src/index.js';

export const KEY: EvidenceKey = {
  profile: 'win11-chrome-stable-i5',
  profileHash: 'sha256:aaaa',
  engineConfig: { browser: 'chrome', version: '134.0.6998.35', executable: 'sha256:exe1' },
  components: { full: '0.0.0', instrumentation: '0.0.0' },
};

export function record(over: Partial<EvidenceInput> = {}): EvidenceInput {
  return {
    kind: 'probe',
    subject: 'navigator.hardwareConcurrency',
    profile: KEY.profile,
    profileHash: KEY.profileHash,
    engineConfig: { ...KEY.engineConfig },
    components: { ...KEY.components },
    realms: ['window'],
    expected: 8,
    observed: 8,
    match: true,
    at: '2026-12-20T10:00:00.000Z',
    ...over,
  } as EvidenceInput;
}

/** A planned-exact entry the session could not verify. */
export function unverified(over: Partial<ReportEntry> = {}): ReportEntry {
  return {
    requested: 8,
    expected: 'exact',
    status: 'approximate',
    mechanism: 'native-hook',
    mechanismDetail: 'cdp:Emulation.setHardwareConcurrencyOverride',
    basis: 'measured',
    fidelity: fidelityOf('approximate', 'measured'),
    reason: { code: 'no-evidence' },
    ...over,
  };
}

/** An entry the session verified itself with a matching probe. */
export function sessionExact(over: Partial<ReportEntry> = {}): ReportEntry {
  return {
    requested: 8,
    observed: 8,
    expected: 'exact',
    status: 'exact',
    mechanism: 'native-hook',
    mechanismDetail: 'cdp:Emulation.setHardwareConcurrencyOverride',
    basis: 'measured',
    fidelity: 'exact',
    verifiedBy: ['probe'],
    evidence: ['ev_session_1'],
    realms: ['window'],
    ...over,
  };
}

/** A fresh temporary directory, removed when the calling test finishes. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'devicelab-evidence-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
