/**
 * Published consent texts of the hosted kit page (phase0-plan.md section 5.1 item 3). Each text is a versioned file
 * under research/gpu-dataset/capture-kit/consent/ whose header comment names its `consentTextVersion`; the page
 * shows the file and sends that version with the capture, and the ingestion service accepts only known versions.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ConsentText {
  version: string;
  /** Path of the text relative to the repository root. */
  file: string;
  /** draft: pending legal review; final: reviewed and published. */
  status: 'draft' | 'final';
}

/** Consent texts the submission server knows. v1 is a draft pending legal review. */
export const CONSENT_TEXTS: readonly ConsentText[] = [
  {
    version: 'community-consent-v1-draft',
    file: 'research/gpu-dataset/capture-kit/consent/v1.md',
    status: 'draft',
  },
];

/** The consent-text versions the server accepts by default (every entry of {@link CONSENT_TEXTS}). */
export const KNOWN_CONSENT_TEXT_VERSIONS: readonly string[] = CONSENT_TEXTS.map((t) => t.version);

/** The `consentTextVersion:` and `status:` header lines of a consent text file. */
export function parseConsentText(text: string): { version?: string; status?: string } {
  const version = /^consentTextVersion:\s*(\S+)\s*$/m.exec(text)?.[1];
  const status = /^status:\s*(\S+)/m.exec(text)?.[1]?.toLowerCase();
  return { ...(version ? { version } : {}), ...(status ? { status } : {}) };
}

/** Versions declared by the consent text files of a directory (for checks; the server uses the constant list). */
export function readConsentDir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => parseConsentText(readFileSync(join(dir, f), 'utf8')).version)
    .filter((v): v is string => v !== undefined);
}

/** Known versions plus extra ones from a server config, de-duplicated. */
export function consentVersions(extra: Iterable<string> = []): string[] {
  return [...new Set([...KNOWN_CONSENT_TEXT_VERSIONS, ...extra])];
}
