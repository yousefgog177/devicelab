/**
 * The hosted kit page (research/gpu-dataset/capture-kit/submit.html + submit.js) against the submission server,
 * without a browser: submit.js's pure helpers build the upload from a kit result the way the page does, and the
 * test posts it to a running server with the published consent text and a signed release of the page's build.
 */
import { createHash, webcrypto } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CONSENT_TEXTS,
  ContributorKeyRegistry,
  consentVersions,
  contributorIdOf,
  createSubmissionServer,
  KNOWN_CONSENT_TEXT_VERSIONS,
  listen,
  loadCheckCaptureChecker,
  PAGE_ORIGINS,
  parseConsentText,
  parseUpload,
  readConsentDir,
  SubmissionStore,
  signForTest,
} from '../src/index.js';
import { communityCapture, type Doc, ROOT, signedReleases, tmpData } from './helpers.js';

const KIT_DIR = path.join(ROOT, 'research', 'gpu-dataset', 'capture-kit');
const PAGE_ORIGIN = 'http://127.0.0.1:8787';
/** A hosted deployment of submit.html; only the category 'https-hosted' may reach the capture, never this origin. */
const HOSTED_ORIGIN = 'https://kit.example.org';
const HOSTED_HOST = 'kit.example.org';

/** CryptoKeyPair; the DOM lib that declares it is not in this package's types. */
type KeyPair = { publicKey: CryptoKey; privateKey: CryptoKey };

interface SubmitPure {
  KIT_FILES: string[];
  LICENCE: string;
  buildSubmission(o: {
    browserCapture: unknown;
    kit: { version: string; buildSha256: string; signed: boolean; signature?: string };
    env?: Record<string, unknown>;
    consent?: { agreed: boolean; consentTextVersion?: string | null };
    date?: string;
  }): Doc;
  summarise(c: unknown): [string, string][];
  parseConsentText(t: string): { version: string | null; status: string | null; body: string };
  parseGpu(r: string): { pciVendor: string | null; pciDevice: string | null; angle: string };
  isLoopbackHost(h: string): boolean;
  pageOriginOf(env: Record<string, unknown>, browserCapture?: unknown): string | undefined;
  CONTRIBUTOR_KEY_HEADER: string;
  CONTRIBUTOR_SIGNATURE_HEADER: string;
  base64url(b: ArrayBuffer | ArrayBufferView): string;
  contributorKeySupported(subtle: unknown): Promise<boolean>;
  newContributorKey(subtle: SubtleCrypto): Promise<KeyPair>;
  contributorHeaders(subtle: SubtleCrypto, keyPair: KeyPair, body: Uint8Array): Promise<Record<string, string>>;
  contributorIdOf(subtle: SubtleCrypto, publicKey: CryptoKey): Promise<string>;
  revokeEndpointOf(endpoint: string): string;
  revocationRequest(
    subtle: SubtleCrypto,
    keyPair: KeyPair,
  ): Promise<{ id: string; bytes: Uint8Array; headers: Record<string, string> }>;
}

function loadPage(): SubmitPure {
  const ctx: Record<string, unknown> = {};
  runInNewContext(readFileSync(path.join(KIT_DIR, 'submit.js'), 'utf8'), ctx, { filename: 'submit.js' });
  const pure = ctx.__devicelabSubmitPure as SubmitPure | undefined;
  if (!pure) throw new Error('submit.js exposed no helpers outside a browser');
  return pure;
}

const page = loadPage();
/** The page's build hash: SHA-256 of its kit files, concatenated in KIT_FILES order. */
const buildSha256 = createHash('sha256')
  .update(Buffer.concat(page.KIT_FILES.map((f) => readFileSync(path.join(KIT_DIR, f)))))
  .digest('hex');
const consentFile = readFileSync(path.join(KIT_DIR, 'consent', 'v1.md'), 'utf8');
const consentVersion = page.parseConsentText(consentFile).version as string;
/** A signed release of the page build; its minisig is what kit-release.json hands the page. */
const release = signedReleases(buildSha256, '0.2.3');
const minisig = signForTest(release.key, buildSha256);

/**
 * A kit result as window.__devicelabCapture resolves it on the loopback COOP/COEP server: the pilot's browserCapture
 * section plus the members kit 0.2 adds (mode, crossOriginIsolated, pageProtocol).
 */
const kitResult = (): Doc => ({
  ...(communityCapture().browserCapture as Doc),
  kitVersion: '0.2.3',
  mode: 'quick',
  crossOriginIsolated: true,
  pageProtocol: 'http',
});
const EDGE_ENV = {
  brands: [
    { brand: 'Not.A/Brand', version: '99' },
    { brand: 'Chromium', version: '159' },
    { brand: 'Microsoft Edge', version: '159' },
  ],
  platform: 'Windows',
  platformVersion: '19.0.0',
  protocol: 'http',
  loopback: true,
};

/** The same browser on the hosted page: https:, not a loopback host, not cross-origin isolated. */
const HOSTED_ENV = { ...EDGE_ENV, protocol: 'https', loopback: false };
const hostedResult = (): Doc => ({ ...kitResult(), crossOriginIsolated: false, pageProtocol: 'https', totalMs: 4321 });

const pageDoc = (o: { consentTextVersion?: string; result?: Doc; env?: Record<string, unknown> } = {}): Doc =>
  page.buildSubmission({
    browserCapture: o.result ?? kitResult(),
    kit: { version: '0.2.3', buildSha256, signed: true, signature: minisig },
    env: o.env ?? EDGE_ENV,
    consent: { agreed: true, consentTextVersion: o.consentTextVersion ?? consentVersion },
    date: '2026-12-25T06:00:00.000Z',
  });

describe('consent text v1', () => {
  it('is a versioned draft file the server knows', () => {
    expect(consentVersion).toBe('community-consent-v1-draft');
    expect(parseConsentText(consentFile)).toEqual({ version: consentVersion, status: 'draft' });
    expect(KNOWN_CONSENT_TEXT_VERSIONS).toContain(consentVersion);
    expect(readConsentDir(path.join(KIT_DIR, 'consent'))).toEqual([consentVersion]);
    for (const t of CONSENT_TEXTS) {
      expect(existsSync(path.join(ROOT, t.file))).toBe(true);
      expect(parseConsentText(readFileSync(path.join(ROOT, t.file), 'utf8')).version).toBe(t.version);
    }
    expect(consentFile).toContain('pending legal review');
    expect(consentFile).toContain(
      'I agree to publish this measurement under CDLA-Permissive-2.0 and confirm it comes from a device I may test.',
    );
    expect(consentVersions(['extra-1', consentVersion])).toEqual([consentVersion, 'extra-1']);
  });

  it('matches the tick-box text and licence of the page', () => {
    const html = readFileSync(path.join(KIT_DIR, 'submit.html'), 'utf8');
    expect(page.LICENCE).toBe('CDLA-Permissive-2.0');
    expect(html.replace(/\s+/g, ' ')).toContain(
      'I agree to publish this measurement under CDLA-Permissive-2.0 and confirm it comes from a device I may test.',
    );
    expect(html).not.toMatch(/<script[^>]+kit\.js/); // kit.js is loaded only when Start is pressed
  });
});

describe('page document', () => {
  it('needs the consent tick box', () => {
    expect(() =>
      page.buildSubmission({ browserCapture: kitResult(), kit: { version: '0.2.3', buildSha256, signed: true } }),
    ).toThrow(/consent/);
    expect(() =>
      page.buildSubmission({
        browserCapture: kitResult(),
        kit: { version: '0.2.3', buildSha256, signed: true },
        consent: { agreed: false, consentTextVersion: consentVersion },
      }),
    ).toThrow(/consent/);
  });

  it('carries only browser-visible metadata: GPU ids from the renderer, browser major, date only', () => {
    const d = pageDoc();
    expect(d.consent).toEqual({
      mode: 'community-opt-in',
      personalDataCollected: false,
      uploaded: true,
      licence: 'CDLA-Permissive-2.0',
      consentTextVersion: consentVersion,
    });
    expect(d.metadata).toEqual({
      capturedAt: '2026-12-25',
      host: {
        label: 'community',
        isReference: false,
        os: { name: 'windows', version: '19.0' },
        gpu: { source: 'unavailable', pciVendor: null, pciDevice: null, driverVersion: null },
      },
      browser: { name: 'edge', version: '159' },
      launch: { headless: false, switches: [], pageOrigin: 'http-loopback-coop-coep' },
      gpu: { pciVendor: '0x10de', pciDevice: '0x2c05', driverVendor: null, driverVersion: null },
      backend: { angle: 'd3d11', webgpu: 'd3d12', glImplementationParts: null, skiaBackendType: null },
    });
    expect(d.kit).toMatchObject({ buildSha256, signed: true, files: ['kit.js', 'submit.html', 'submit.js'] });
    const summary = Object.fromEntries(page.summarise(d.browserCapture));
    expect(summary['PCI vendor / device']).toBe('0x10de / 0x2c05');
    expect(
      page.parseGpu('ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)'),
    ).toEqual({ pciVendor: '0x8086', pciDevice: '0x4680', angle: 'd3d11' });
  });
});

describe('hosted page origin', () => {
  it('is a category: https-hosted only for an https: page on a host that is not loopback', () => {
    for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', 'kit.localhost', '[::1]'])
      expect(page.isLoopbackHost(h)).toBe(true);
    for (const h of [HOSTED_HOST, '192.168.1.10', '']) expect(page.isLoopbackHost(h)).toBe(false);
    expect(page.pageOriginOf(HOSTED_ENV, hostedResult())).toBe('https-hosted');
    expect(page.pageOriginOf({ ...HOSTED_ENV, protocol: 'http' }, hostedResult())).toBeUndefined();
    expect(page.pageOriginOf({ ...HOSTED_ENV, loopback: true }, hostedResult())).toBeUndefined();
    expect(page.pageOriginOf(EDGE_ENV, kitResult())).toBe('http-loopback-coop-coep');
    expect(page.pageOriginOf({ protocol: 'file' }, {})).toBe('file');
  });

  it('puts only the category in the upload, never the URL or host name', () => {
    const d = pageDoc({ env: HOSTED_ENV, result: hostedResult() });
    expect(d.metadata.launch).toEqual({ headless: false, switches: [], pageOrigin: 'https-hosted' });
    const text = JSON.stringify(d);
    expect(text).not.toContain(HOSTED_HOST);
    expect(text).not.toContain('https://');
  });

  it('matches the schema enum, which the allow-list parse enforces', () => {
    const schema = JSON.parse(
      readFileSync(path.join(ROOT, 'research', 'schemas', 'gpu-dataset-capture.schema.json'), 'utf8'),
    );
    expect(schema.properties.metadata.properties.launch.properties.pageOrigin.enum).toEqual([...PAGE_ORIGINS]);
    expect(parseUpload(pageDoc({ env: HOSTED_ENV, result: hostedResult() })).ok).toBe(true);
    for (const bad of [HOSTED_ORIGIN, HOSTED_HOST, `${HOSTED_ORIGIN}/submit.html`, 'https-hosted:kit.example.org']) {
      const d = pageDoc({ env: HOSTED_ENV, result: hostedResult() });
      d.metadata.launch.pageOrigin = bad;
      const r = parseUpload(d);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.reasons.join(' ')).toContain('/metadata/launch/pageOrigin');
    }
  });
});

describe('contributor key helpers', () => {
  const subtle = webcrypto.subtle as SubtleCrypto;

  it('encode base64url like Buffer and detect Ed25519 support', async () => {
    for (const n of [0, 1, 2, 3, 31, 32, 64]) {
      const b = Buffer.from(Array.from({ length: n }, (_, i) => (i * 97 + 251) & 255));
      expect(page.base64url(b)).toBe(b.toString('base64url'));
      expect(page.base64url(new Uint8Array(b).buffer)).toBe(b.toString('base64url'));
    }
    expect(await page.contributorKeySupported(subtle)).toBe(true);
    expect(await page.contributorKeySupported(undefined)).toBe(false);
    const noEd25519 = { generateKey: () => Promise.reject(new Error('NotSupportedError')) };
    expect(await page.contributorKeySupported(noEd25519)).toBe(false);
  });

  it('make a non-extractable private key and the id the server records', async () => {
    const k = await page.newContributorKey(subtle);
    expect(k.privateKey.extractable).toBe(false);
    await expect(subtle.exportKey('pkcs8', k.privateKey)).rejects.toThrow();
    const raw = Buffer.from(await subtle.exportKey('raw', k.publicKey));
    expect(await page.contributorIdOf(subtle, k.publicKey)).toBe(contributorIdOf(raw));
  });
});

describe('page upload to the submission server', () => {
  let base: string;
  let store: SubmissionStore;
  let close: () => Promise<void>;
  beforeAll(async () => {
    store = new SubmissionStore(tmpData());
    const { server } = createSubmissionServer({
      store,
      keys: new ContributorKeyRegistry(store.dataDir),
      releases: release.releases,
      consentTextVersions: consentVersions(),
      consistency: await loadCheckCaptureChecker(ROOT),
      allowedOrigins: [PAGE_ORIGIN, HOSTED_ORIGIN],
      clock: () => new Date('2026-12-25T06:07:08.000Z'),
    });
    const a = await listen(server, 0, '127.0.0.1');
    base = `http://127.0.0.1:${a.port}`;
    close = a.close;
  });
  afterAll(() => close());

  const post = (doc: Doc, origin = PAGE_ORIGIN) =>
    fetch(`${base}/v1/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(doc),
    });

  it('accepts the page upload, returns a deletion token, and the token withdraws it', async () => {
    const r = await post(pageDoc());
    const body = (await r.json()) as Doc;
    expect(r.status, JSON.stringify(body)).toBe(201);
    expect(r.headers.get('access-control-allow-origin')).toBe(PAGE_ORIGIN);
    expect(body.deletionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.state).toBe('pending');

    const c = store.get(body.submissionId)?.capture as Doc;
    expect(c.consent.consentTextVersion).toBe(consentVersion);
    expect(c.metadata.gpu).toMatchObject({ pciVendor: '0x10de', pciDevice: '0x2c05' });
    expect(c.metadata.browser).toEqual({ name: 'edge', version: '159' });
    expect(c.kit.buildSha256).toBe(buildSha256);

    const del = await fetch(`${base}/v1/submissions/${body.submissionId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${body.deletionToken}`, Origin: PAGE_ORIGIN },
    });
    expect(del.status).toBe(204);
    expect(store.get(body.submissionId)).toBeUndefined();
  });

  it('refuses an unknown consent text version and an unsigned page build', async () => {
    const result = kitResult();
    result.totalMs = 777;
    const r = await post(pageDoc({ consentTextVersion: 'community-consent-v0', result }));
    expect(r.status).toBe(422);
    expect(((await r.json()) as Doc).error).toBe('unknown-consent-text-version');

    const unsigned = pageDoc({ result });
    unsigned.kit.signed = false;
    delete unsigned.kit.signature;
    const u = await post(unsigned);
    expect(u.status).toBe(422);
    expect(((await u.json()) as Doc).error).toBe('unknown-kit-build');
  });

  it('accepts an upload from the hosted https page and stores only the category', async () => {
    const r = await post(pageDoc({ env: HOSTED_ENV, result: hostedResult() }), HOSTED_ORIGIN);
    const body = (await r.json()) as Doc;
    expect(r.status, JSON.stringify(body)).toBe(201);
    expect(r.headers.get('access-control-allow-origin')).toBe(HOSTED_ORIGIN);
    const stored = store.get(body.submissionId)?.capture as Doc;
    expect(stored.metadata.launch.pageOrigin).toBe('https-hosted');
    expect(stored.browserCapture.crossOriginIsolated).toBe(false);
    expect(JSON.stringify(stored)).not.toContain(HOSTED_HOST);
  });

  it('refuses an upload that puts a URL or host name in pageOrigin', async () => {
    for (const [i, bad] of [HOSTED_ORIGIN, HOSTED_HOST, `${HOSTED_ORIGIN}/submit.html`].entries()) {
      const d = pageDoc({ env: HOSTED_ENV, result: { ...hostedResult(), totalMs: 9000 + i } });
      d.metadata.launch.pageOrigin = bad;
      const r = await post(d, HOSTED_ORIGIN);
      const body = (await r.json()) as Doc;
      expect(r.status, bad).toBe(422);
      expect(body.error, bad).toBe('invalid-capture');
      expect(JSON.stringify(body.reasons)).toContain('/metadata/launch/pageOrigin');
      expect(body.submissionId).toBeUndefined();
    }
  });

  /** The page's submit(): body bytes of JSON.stringify(doc), headers from contributorHeaders over those bytes. */
  const keyedPost = async (doc: Doc, keyPair: KeyPair, tamper?: (h: Record<string, string>) => void) => {
    const body = Buffer.from(JSON.stringify(doc));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Origin: HOSTED_ORIGIN,
      ...(await page.contributorHeaders(webcrypto.subtle as SubtleCrypto, keyPair, body)),
    };
    tamper?.(headers);
    return fetch(`${base}/v1/submissions`, { method: 'POST', headers, body });
  };

  it('accepts a keyed upload and records only the hashed contributor id', async () => {
    const subtle = webcrypto.subtle as SubtleCrypto;
    const keyPair = await page.newContributorKey(subtle);
    const raw = Buffer.from(await subtle.exportKey('raw', keyPair.publicKey));
    const id = contributorIdOf(raw);
    expect(await page.contributorIdOf(subtle, keyPair.publicKey)).toBe(id);

    const ids: string[] = [];
    for (const totalMs of [5101, 5102]) {
      const r = await keyedPost(pageDoc({ env: HOSTED_ENV, result: { ...hostedResult(), totalMs } }), keyPair);
      const body = (await r.json()) as Doc;
      expect(r.status, JSON.stringify(body)).toBe(201);
      expect(JSON.stringify(body)).not.toContain(raw.toString('base64url'));
      ids.push(body.submissionId);
    }
    for (const sid of ids) {
      const s = store.get(sid);
      expect(s?.meta.contributor).toBe(id);
      expect(s?.meta.contributor).toMatch(/^ck-[0-9a-f]{32}$/);
      const stored = JSON.stringify(s);
      expect(stored).not.toContain(raw.toString('base64url'));
      expect(stored).not.toContain(raw.toString('hex'));
      expect(stored).not.toContain(raw.toString('base64'));
    }
  });

  it('refuses a tampered signature, a body changed after signing, and a key without a signature', async () => {
    const keyPair = await page.newContributorKey(webcrypto.subtle as SubtleCrypto);
    const before = store.list().length;
    const doc = () => pageDoc({ env: HOSTED_ENV, result: { ...hostedResult(), totalMs: 5201 } });

    const flipped = await keyedPost(doc(), keyPair, (h) => {
      const sig = Buffer.from(h[page.CONTRIBUTOR_SIGNATURE_HEADER] as string, 'base64url');
      sig[10] = (sig[10] as number) ^ 1;
      h[page.CONTRIBUTOR_SIGNATURE_HEADER] = sig.toString('base64url');
    });
    expect(flipped.status).toBe(400);
    expect(((await flipped.json()) as Doc).error).toBe('bad-contributor-signature');

    const body = Buffer.from(JSON.stringify(doc()));
    const headers = await page.contributorHeaders(webcrypto.subtle as SubtleCrypto, keyPair, body);
    const changed = doc();
    changed.browserCapture.totalMs = 5202;
    const moved = await fetch(`${base}/v1/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: HOSTED_ORIGIN, ...headers },
      body: JSON.stringify(changed),
    });
    expect(moved.status).toBe(400);
    expect(((await moved.json()) as Doc).error).toBe('bad-contributor-signature');

    const keyOnly = await keyedPost(doc(), keyPair, (h) => {
      delete h[page.CONTRIBUTOR_SIGNATURE_HEADER];
    });
    expect(keyOnly.status).toBe(400);
    expect(((await keyOnly.json()) as Doc).error).toBe('bad-contributor-signature');
    expect(store.list().length).toBe(before);
  });

  it('revokes its contributor key with a request signed by that key; the key is refused afterwards', async () => {
    const subtle = webcrypto.subtle as SubtleCrypto;
    const keyPair = await page.newContributorKey(subtle);
    expect(page.revokeEndpointOf(`${base}/v1/submissions`)).toBe(`${base}/v1/contributor-keys/revoke`);
    expect(page.revokeEndpointOf(`${base}/v1/submissions/`)).toBe(`${base}/v1/contributor-keys/revoke`);
    const req = await page.revocationRequest(subtle, keyPair);
    expect(req.id).toBe(await page.contributorIdOf(subtle, keyPair.publicKey));
    const r = await fetch(page.revokeEndpointOf(`${base}/v1/submissions`), {
      method: 'POST',
      headers: { ...req.headers, Origin: HOSTED_ORIGIN },
      body: Buffer.from(req.bytes),
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as Doc).contributor).toBe(req.id);

    const after = await keyedPost(pageDoc({ env: HOSTED_ENV, result: { ...hostedResult(), totalMs: 5301 } }), keyPair);
    expect(after.status).toBe(403);
    expect(((await after.json()) as Doc).error).toBe('contributor-key-revoked');
  });
});
