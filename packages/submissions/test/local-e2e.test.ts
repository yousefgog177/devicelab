/**
 * The local run mode end to end (local.ts, the same function `cli.js serve --dir` runs): a real reference capture
 * from research/gpu-dataset/reference/captures/ is turned into a community upload, posted to the local server, and
 * reaches the review queue, where a person decides on it. Plus: privacy rejections of machine names, user names,
 * paths, UUIDs and LUIDs in values, contributor key revocation, the store cap, and the published export.
 *
 * All identifiers below are invented for the tests.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildPublishedDataset,
  ContributorKeyRegistry,
  contributorHeaders,
  createContributorKey,
  DEFAULT_ACCEPTED_SCHEMA_VERSIONS,
  decide,
  findForbidden,
  type LocalServer,
  listForReview,
  pageBuild,
  parseContributorKey,
  revocationBody,
  runConsensus,
  showSubmission,
  startLocalServer,
} from '../src/index.js';
import { communityCapture, contributor, type Doc, ingestRig, ROOT, tmpData, vary } from './helpers.js';

const REF_DIR = path.join(ROOT, 'research', 'gpu-dataset', 'reference', 'captures');
const REF_FILE = path.join(REF_DIR, 'cap-2026-12-25-nvidia-2c05-edge159-d3d11-042113.json');
const KIT_DIR = path.join(ROOT, 'research', 'gpu-dataset', 'capture-kit');
const PILOT_DIR = path.join(ROOT, 'research', 'gpu-dataset', 'pilot', 'captures');
const reference = JSON.parse(readFileSync(REF_FILE, 'utf8')) as Doc;

/** The reference capture as the hosted kit would upload it: community consent, the published text, a signed build. */
function referenceUpload(salt?: number): Doc {
  const c = structuredClone(reference);
  c.consent = {
    mode: 'community-opt-in',
    personalDataCollected: false,
    uploaded: true,
    licence: 'CDLA-Permissive-2.0',
    consentTextVersion: 'community-consent-v1-draft',
  };
  c.kit = { ...c.kit, signed: true };
  if (salt !== undefined) c.browserCapture.totalMs = 1000 + salt;
  return c;
}

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );

describe('local run mode', () => {
  let s: LocalServer;
  beforeAll(async () => {
    s = await startLocalServer({
      dataDir: tmpData(),
      port: 0,
      repoRoot: ROOT,
      extraBuilds: [{ version: reference.kit.version, buildSha256: reference.kit.buildSha256 }],
      clock: () => new Date('2026-12-26T09:10:11.000Z'),
      rateLimits: {
        global: { capacity: 1000, refillPerSecond: 0 },
        perKey: { capacity: 1000, refillPerSecond: 0 },
        burstMarkMs: 1000,
        maxKeys: 100,
      },
    });
  });
  afterAll(() => s.close());

  const post = (doc: unknown, headers: Record<string, string> = {}) => {
    const body = Buffer.from(typeof doc === 'string' ? doc : JSON.stringify(doc));
    return fetch(`${s.url}/v1/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
  };

  it('binds loopback only', async () => {
    await expect(startLocalServer({ dataDir: tmpData(), port: 0, host: '0.0.0.0', repoRoot: ROOT })).rejects.toThrow(
      /loopback/,
    );
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('serves the submit page, its kit files and consent text cross-origin isolated, with a signed kit-release.json', async () => {
    const page = await fetch(`${s.url}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(page.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(await page.text()).toBe(readFileSync(path.join(KIT_DIR, 'submit.html'), 'utf8'));
    for (const f of ['submit.js', 'kit.js', 'consent/v1.md']) expect((await fetch(`${s.url}/${f}`)).status).toBe(200);
    expect((await fetch(`${s.url}/serve.mjs`)).status).toBe(404);
    expect((await fetch(`${s.url}/`, { method: 'POST' })).status).toBe(405);

    const release = (await (await fetch(`${s.url}/kit-release.json`)).json()) as Doc;
    const build = pageBuild(KIT_DIR);
    expect(release.buildSha256).toBe(build.buildSha256);
    expect(release.minisig).toContain('THROWAWAY');
    // the page sends kit-release.json's signature with its upload; the server verifies it with the throwaway key
    expect(
      s.releases.check({ version: release.version, buildSha256: release.buildSha256, signature: release.minisig }),
    ).toMatchObject({ ok: true });
    const listed = (await (await fetch(`${s.url}/v1/kit-releases`)).json()) as Doc;
    expect(listed.releases.map((r: Doc) => r.buildSha256)).toContain(build.buildSha256);
  });

  it('takes a real reference capture through intake into the review queue, where only a person decides', async () => {
    const r = await post(referenceUpload());
    const body = (await r.json()) as Doc;
    expect(r.status, JSON.stringify(body)).toBe(201);
    expect(body.state).toBe('pending');
    expect(body.checks.verdict).not.toBe('skipped'); // check-capture.mjs ran
    expect(s.consistencyChecks).toBe(true);

    // in the data-pipeline review queue as a pending record
    const file = path.join(s.store.dataDir, 'queue', 'submissions', 'pending', `rec-${body.submissionId}.json`);
    const entry = JSON.parse(readFileSync(file, 'utf8')) as Doc;
    expect(entry.state).toBe('pending');
    expect(entry.history[0]).toEqual({ action: 'enqueued', by: 'submissions-ingest', at: '2026-12-26' });
    expect(entry.record.value.capture.consent.mode).toBe('community-opt-in');

    const items = listForReview(s.store, 'submissions', 'pending');
    expect(items.map((i) => i.id)).toContain(body.submissionId);
    const shown = showSubmission(s.store, body.submissionId);
    expect(shown?.summary).toMatchObject({
      browser: 'edge 159.0.4402.78',
      gpu: expect.stringContaining('0x10de:0x2c05'),
    });
    expect(JSON.stringify(items)).not.toContain('browserCapture');

    // no host label, exact time or launch profile text of the source capture reaches the data directory
    const all = filesUnder(s.store.dataDir)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    for (const x of ['dev-win11-local', '09:10', 'fresh temporary', body.deletionToken]) expect(all).not.toContain(x);

    expect(() =>
      decide(s.store, 'submissions', body.submissionId, 'approve', { by: 'review-bot', at: '2026-12-26' }),
    ).toThrow(/automated/);
    const decided = decide(s.store, 'submissions', body.submissionId, 'reject', {
      by: 'Data Owner',
      at: '2026-12-26',
      note: 'test decision',
    });
    expect(decided.state).toBe('rejected');
    expect(listForReview(s.store, 'submissions', 'rejected')[0]?.decision).toMatchObject({ by: 'Data Owner' });
  });

  it('accepts a scripted upload signed with a contributor key file and records only the hashed id', async () => {
    const key = parseContributorKey(JSON.stringify(createContributorKey()));
    const body = Buffer.from(JSON.stringify(referenceUpload(1)));
    const r = await fetch(`${s.url}/v1/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...contributorHeaders(key, body) },
      body,
    });
    const out = (await r.json()) as Doc;
    expect(r.status, JSON.stringify(out)).toBe(201);
    expect(s.store.get(out.submissionId)?.meta.contributor).toBe(key.id);
    const text = filesUnder(s.store.dataDir)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    expect(text).not.toContain(key.publicKey);
  });

  describe('privacy checks reject identifiers in values', () => {
    const cases: [string, (c: Doc) => void, RegExp][] = [
      [
        'a machine-name-like value',
        (c) => {
          c.browserCapture.errors.note = 'captured on DESKTOP-ABC1234';
        },
        /machine name/,
      ],
      [
        'a Windows path',
        (c) => {
          c.browserCapture.errors.note = 'saved to D:\\captures\\example\\out.json';
        },
        /Windows file path/,
      ],
      [
        'a user home path',
        (c) => {
          c.metadata.gpu.driverVendor = '/home/example-user/drivers';
        },
        /home path/,
      ],
      [
        'a UUID',
        (c) => {
          c.browserCapture.errors.note = 'adapter 123e4567-e89b-12d3-a456-426614174000';
        },
        /UUID/,
      ],
      [
        'a LUID',
        (c) => {
          c.browserCapture.errors.note = 'adapter 0x00000000-0x0000abcd';
        },
        /LUID/,
      ],
      [
        'a user name variable',
        (c) => {
          c.browserCapture.errors.note = 'USERNAME=example-user';
        },
        /user or machine name/,
      ],
      [
        'a device instance path',
        (c) => {
          c.browserCapture.errors.note = 'PCI\\VEN_10DE&DEV_2C05&SUBSYS_00000000&REV_A1\\4&0&0008';
        },
        /instance path/,
      ],
    ];
    for (const [what, edit, reason] of cases) {
      it(`rejects ${what} and stores nothing`, async () => {
        const before = s.store.count();
        const c = referenceUpload(100);
        edit(c);
        const r = await post(c);
        expect(r.status).toBe(422);
        const e = (await r.json()) as { error: string; reasons: string[] };
        expect(e.error).toBe('forbidden-field');
        expect(e.reasons.join(' ')).toMatch(reason);
        expect(s.store.count()).toBe(before);
      });
    }

    it('finds nothing in any pilot or reference capture the public endpoint accepts (no false positives)', () => {
      let n = 0;
      for (const dir of [REF_DIR, PILOT_DIR])
        for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
          const doc = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
          // schema 0.3.0 runner captures (renders with file names) are not page uploads and are refused anyway
          if (!(DEFAULT_ACCEPTED_SCHEMA_VERSIONS as readonly string[]).includes(doc.schemaVersion)) continue;
          expect(findForbidden(doc), f).toEqual([]);
          n++;
        }
      expect(n).toBeGreaterThanOrEqual(10);
    });
  });

  it('lets a contributor revoke their own key, after which the key is refused', async () => {
    const key = createContributorKey();
    const other = createContributorKey();
    const revoke = (signer: typeof key, id: string) => {
      const body = revocationBody(id);
      return fetch(`${s.url}/v1/contributor-keys/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...contributorHeaders(signer, body) },
        body,
      });
    };
    expect((await revoke(other, key.id)).status).toBe(400); // a key revokes only itself
    const r = await revoke(key, key.id);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ contributor: key.id, revoked: true, date: '2026-12-26' });
    expect(s.keys.get(key.id)?.by).toBe('contributor');

    const body = Buffer.from(JSON.stringify(referenceUpload(2)));
    const up = await fetch(`${s.url}/v1/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...contributorHeaders(key, body) },
      body,
    });
    expect(up.status).toBe(403);
    expect(((await up.json()) as Doc).error).toBe('contributor-key-revoked');
    // an unsigned revocation is refused
    const unsigned = await fetch(`${s.url}/v1/contributor-keys/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: revocationBody(other.id),
    });
    expect(unsigned.status).toBe(400);
  });
});

describe('operator revocation, store cap and the published export', () => {
  const FIELD = 'webgl2.params.MAX_TEXTURE_SIZE';

  it('leaves an operator-revoked key out of consensus and aggregates', async () => {
    const rig = ingestRig();
    const keys = [contributor(), contributor(), contributor()];
    for (const [i, k] of keys.entries())
      await rig.submit(
        vary(communityCapture(), { salt: i, driver: i ? '32.0.15.9186' : '32.0.15.9174' }),
        `2026-12-0${i + 1}`,
        k,
      );
    const registry = new ContributorKeyRegistry(rig.dataDir);
    const target = rig.store.list().find((x) => x.meta.contributor)?.meta.contributor as string;
    registry.revoke({ id: target, date: '2026-12-10', by: 'operator', reason: 'test: anchor disagreement' });
    expect(registry.excluded()).toEqual(new Set([target]));
    // a later contributor revocation does not downgrade it
    registry.revoke({ id: target, date: '2026-12-11', by: 'contributor' });
    expect(new ContributorKeyRegistry(rig.dataDir).get(target)?.by).toBe('operator');

    const all = runConsensus({ store: rig.store, anchors: [], date: '2026-12-12', enqueue: false });
    const without = runConsensus({
      store: rig.store,
      anchors: [],
      date: '2026-12-12',
      enqueue: false,
      excludeContributors: registry.excluded(),
    });
    expect(all.report.totals.submissions).toBe(3);
    expect(without.report.totals.submissions).toBe(2);
    expect(all.groups[0]?.categorical.find((c) => c.field === FIELD)?.corroborated).toBe(true);
    expect(without.groups[0]?.categorical.find((c) => c.field === FIELD)?.corroborated).toBe(false);

    const ds = buildPublishedDataset({
      store: rig.store,
      date: '2026-12-12',
      minGroupSubmissions: 2,
      excludeContributors: registry.excluded(),
    });
    expect(ds.groups[0]?.submissions).toBe(2);
  });

  it('refuses uploads with 503 once the store holds maxStoredSubmissions', async () => {
    const rig = ingestRig();
    await rig.submit(vary(communityCapture(), { salt: 1 }), '2026-12-01');
    const { Ingestor } = await import('../src/index.js');
    const capped = new Ingestor({ ...rig.ingestor.opts, maxStoredSubmissions: 1 });
    const r = await capped.ingest(Buffer.from(JSON.stringify(vary(communityCapture(), { salt: 2 }))));
    expect(r).toMatchObject({ ok: false, status: 503, error: 'store-full' });
    expect(rig.store.count()).toBe(1);
  });

  it('publishes aggregates of groups with enough submissions only, never ids, keys or captures', async () => {
    const rig = ingestRig();
    const subs = [];
    for (let i = 0; i < 3; i++)
      subs.push(await rig.submit(vary(communityCapture(), { salt: i }), `2026-12-0${i + 1}`, contributor()));
    // a lone submission of another card: its group is withheld
    const lone = vary(communityCapture(), { salt: 9 });
    lone.metadata.gpu.pciDevice = '0x2c02';
    lone.browserCapture.layers.A.webgl2.unmaskedRenderer = lone.browserCapture.layers.A.webgl2.unmaskedRenderer.replace(
      '2C05',
      '2C02',
    );
    subs.push(await rig.submit(lone, '2026-12-04', contributor()));

    const ds = buildPublishedDataset({ store: rig.store, date: '2026-12-20' });
    expect(ds.licence).toBe('CDLA-Permissive-2.0');
    expect(ds.groups).toHaveLength(1);
    expect(ds.withheldGroups).toBe(1);
    expect(ds.groups[0]?.submissions).toBe(3);
    expect(ds.groups[0]?.fields[FIELD]).toMatchObject({ kind: 'categorical', clusters: [{ count: 3, value: 16384 }] });
    const text = JSON.stringify(ds);
    for (const x of subs) expect(text).not.toContain(x.submissionId.slice(4));
    for (const x of ['ck-', 'deletionToken', 'browserCapture', 'captureId', '2026-12-01'])
      expect(text).not.toContain(x);
  });
});
