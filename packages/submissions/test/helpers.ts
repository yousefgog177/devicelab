import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ContributorProof,
  generateTestKeyPair,
  Ingestor,
  KitReleaseAllowList,
  parsePublicKey,
  SubmissionStore,
  signForTest,
} from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..', '..');
export const RECORDS_DIR = path.join(ROOT, 'research', 'gpu-dataset', 'records');
export const PILOT = path.join(
  ROOT,
  'research',
  'gpu-dataset',
  'pilot',
  'captures',
  'cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859.json',
);
export const CONSENT_VERSION = 'test-consent-1';

// biome-ignore lint/suspicious/noExplicitAny: test fixtures are edited freely
export type Doc = Record<string, any>;

const pilot = JSON.parse(readFileSync(PILOT, 'utf8')) as Doc;

/** The pilot capture (read-only source) turned into a community upload of the hosted kit. */
export function communityCapture(): Doc {
  const c = structuredClone(pilot);
  c.consent = {
    mode: 'community-opt-in',
    personalDataCollected: false,
    uploaded: true,
    licence: 'CDLA-Permissive-2.0',
    consentTextVersion: CONSENT_VERSION,
  };
  c.kit = { ...c.kit, signed: true };
  delete c.kit.signatureNote;
  return c;
}

/** Varies a capture for consensus tests; `salt` makes the measured payload distinct. */
export function vary(c: Doc, o: { driver?: string; fill?: number; maxSamples?: number; salt?: number }): Doc {
  const x = structuredClone(c);
  if (o.driver) x.metadata.gpu.driverVersion = o.driver;
  if (o.fill !== undefined) x.browserCapture.layers.D.webgl.blendFillRate.gpixps = o.fill;
  if (o.maxSamples !== undefined) x.browserCapture.layers.A.webgl2.params.MAX_SAMPLES = o.maxSamples;
  if (o.salt !== undefined) x.browserCapture.totalMs = 1000 + o.salt;
  return x;
}

export const tmpData = (): string => mkdtempSync(path.join(tmpdir(), 'devicelab-submissions-'));

export function signedReleases(buildSha256: string, version = '0.1.0') {
  const key = generateTestKeyPair();
  const releases = new KitReleaseAllowList(parsePublicKey(key.publicKeyText), [
    { version, buildSha256, minisig: signForTest(key, buildSha256) },
  ]);
  return { key, releases };
}

/** A contributor keypair that signs request bodies. */
export function contributor() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'jwk' }).x as string;
  return {
    key,
    proof: (body: Buffer): ContributorProof => ({ key, signature: sign(null, body, privateKey).toString('base64url') }),
  };
}

/** An ingestor without consistency checks whose clock date can be moved. */
export function ingestRig() {
  const dataDir = tmpData();
  const store = new SubmissionStore(dataDir);
  const { releases } = signedReleases(pilot.kit.buildSha256);
  const now = { date: '2026-12-01' };
  const ingestor = new Ingestor({
    store,
    releases,
    consentTextVersions: [CONSENT_VERSION],
    clock: () => new Date(`${now.date}T15:42:17.123Z`),
  });
  const submit = async (doc: Doc, date: string, who?: ReturnType<typeof contributor>) => {
    now.date = date;
    const body = Buffer.from(JSON.stringify(doc));
    const r = await ingestor.ingest(body, who?.proof(body));
    if (!r.ok) throw new Error(`${r.error}: ${r.reasons.join('; ')}`);
    return r;
  };
  return { dataDir, store, ingestor, submit, now };
}
