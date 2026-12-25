import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type ConsistencyChecker,
  createSubmissionServer,
  generateTestKeyPair,
  KitReleaseAllowList,
  listen,
  loadCheckCaptureChecker,
  parsePublicKey,
  RETENTION_PURGE,
  recordIdOf,
  SubmissionStore,
  signForTest,
  WITHDRAWN_REASON,
} from '../src/index.js';
import { CONSENT_VERSION, communityCapture, contributor, type Doc, ROOT, signedReleases, tmpData } from './helpers.js';

const UPLOADER_UA = 'Mozilla/5.0 (UploaderTestAgent/9.9)';
const COOKIE = 'session=secret-cookie-value';

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}

interface Rig {
  base: string;
  dataDir: string;
  store: SubmissionStore;
  close: () => Promise<void>;
}

async function start(
  opts: {
    maxBodyBytes?: number;
    global?: number;
    perKey?: number;
    checker?: ConsistencyChecker;
    releases?: KitReleaseAllowList;
  } = {},
): Promise<Rig> {
  const dataDir = tmpData();
  const store = new SubmissionStore(dataDir);
  const cap = communityCapture();
  const releases = opts.releases ?? signedReleases(cap.kit.buildSha256).releases;
  const { server } = createSubmissionServer({
    store,
    releases,
    consentTextVersions: [CONSENT_VERSION],
    clock: () => new Date('2026-12-25T13:14:15.678Z'),
    ...(opts.checker ? { consistency: opts.checker } : {}),
    ...(opts.maxBodyBytes ? { maxBodyBytes: opts.maxBodyBytes } : {}),
    rateLimits: {
      global: { capacity: opts.global ?? 1000, refillPerSecond: 0 },
      perKey: { capacity: opts.perKey ?? 1000, refillPerSecond: 0 },
      burstMarkMs: 3600_000,
      maxKeys: 100,
    },
  });
  const a = await listen(server, 0, '127.0.0.1');
  return { base: `http://127.0.0.1:${a.port}`, dataDir, store, close: a.close };
}

const post = (rig: Rig, doc: unknown, headers: Record<string, string> = {}) =>
  fetch(`${rig.base}/v1/submissions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': UPLOADER_UA,
      Cookie: COOKIE,
      'X-Forwarded-For': '203.0.113.7',
      ...headers,
    },
    body: typeof doc === 'string' ? doc : JSON.stringify(doc),
  });

const errorOf = async (r: Response) => (await r.json()) as { error: string; reasons: string[] };

describe('POST /v1/submissions', () => {
  let rig: Rig;
  beforeAll(async () => {
    rig = await start({ checker: await loadCheckCaptureChecker(ROOT) });
  });
  afterAll(() => rig.close());

  it('accepts a consented capture from a signed kit and stores only allow-listed data as pending', async () => {
    const cap = communityCapture();
    cap.metadata.host.favouriteColour = 'teal'; // outside the allow-list: dropped
    const r = await post(rig, cap);
    expect(r.status).toBe(201);
    expect(r.headers.get('set-cookie')).toBeNull();
    const body = (await r.json()) as Doc;
    expect(body.submissionId).toMatch(/^sub-[0-9a-f]{32}$/);
    expect(body.deletionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.receivedDate).toBe('2026-12-25');
    expect(body.state).toBe('pending');
    expect(body.checks.verdict).not.toBe('fail');

    const entry = rig.store.queue.get(`rec-${body.submissionId}`);
    expect(entry?.state).toBe('pending');
    const stored = rig.store.get(body.submissionId);
    const c = stored?.capture as Doc;
    expect(c.consent).toEqual({
      mode: 'community-opt-in',
      personalDataCollected: false,
      uploaded: true,
      licence: 'CDLA-Permissive-2.0',
      consentTextVersion: CONSENT_VERSION,
    });
    expect(c.captureId).toBe(`cap-2026-12-25-community-${body.submissionId.slice(4)}`);
    expect(c.metadata.capturedAt).toBe('2026-12-25T00:00:00.000Z');
    expect(c.metadata.host.label).toBe(`community-${body.submissionId.slice(4)}`);
    expect(c.metadata.host.os.version).toBe('10.0');
    expect(c.metadata.host.cpuModel).toBeUndefined();
    expect(c.metadata.host.favouriteColour).toBeUndefined();
    expect(c.metadata.browser).toEqual({ name: 'edge', version: '159.0.4402.72' });
    expect(c.metadata.launch.profile).toBeUndefined();
    expect(stored?.meta.deletionTokenSha256).not.toContain(body.deletionToken);

    // nothing about the uploader or the exact time anywhere in the data directory
    const all = filesUnder(rig.dataDir)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    for (const s of [
      UPLOADER_UA,
      'UploaderTestAgent',
      'HeadlessChrome',
      'secret-cookie-value',
      '127.0.0.1',
      '203.0.113.7',
      body.deletionToken,
      '13:14',
      'dev-win11-local',
      'i9-12900KF',
    ]) {
      expect(all).not.toContain(s);
    }
    const file = path.join(rig.dataDir, 'queue', 'submissions', 'pending', `rec-${body.submissionId}.json`);
    expect(statSync(file).mtime.toISOString()).toBe('2026-12-25T00:00:00.000Z');
  });

  it('rejects a capture without consent', async () => {
    const cap = communityCapture();
    delete cap.consent;
    const r = await post(rig, cap);
    expect(r.status).toBe(422);
    expect((await errorOf(r)).error).toBe('consent-missing');
  });

  it('rejects owner-run consent on the public endpoint', async () => {
    const cap = communityCapture();
    cap.consent = { mode: 'owner-run', personalDataCollected: false, uploaded: false };
    expect((await errorOf(await post(rig, cap))).error).toBe('consent-mode-not-accepted');
  });

  it('rejects a wrong or missing licence', async () => {
    const cap = communityCapture();
    cap.consent.licence = 'CC-BY-SA-4.0';
    const r = await post(rig, cap);
    expect(r.status).toBe(422);
    expect((await errorOf(r)).error).toBe('licence-not-accepted');
    delete cap.consent.licence;
    expect((await errorOf(await post(rig, cap))).error).toBe('licence-not-accepted');
  });

  it('rejects an unknown consent text version', async () => {
    const cap = communityCapture();
    cap.consent.consentTextVersion = 'never-published';
    expect((await errorOf(await post(rig, cap))).error).toBe('unknown-consent-text-version');
  });

  it('rejects an unknown kit build hash and an unsigned kit', async () => {
    const cap = communityCapture();
    cap.kit.buildSha256 = 'ab'.repeat(32);
    const r = await post(rig, cap);
    expect(r.status).toBe(422);
    expect((await errorOf(r)).error).toBe('unknown-kit-build');
    const unsigned = communityCapture();
    unsigned.kit.signed = false;
    expect((await errorOf(await post(rig, unsigned))).error).toBe('unknown-kit-build');
  });

  it('rejects a kit signature that does not verify', async () => {
    const cap = communityCapture();
    const other = generateTestKeyPair();
    cap.kit.signature = signForTest(other, cap.kit.buildSha256);
    const r = await post(rig, cap);
    expect(r.status).toBe(422);
    expect((await errorOf(r)).error).toBe('bad-kit-signature');
  });

  it('rejects forbidden fields: a machine name and the user-data-dir switch', async () => {
    const a = communityCapture();
    a.metadata.host.machineName = 'DESKTOP-4F2K9';
    const ra = await post(rig, a);
    expect(ra.status).toBe(422);
    const ea = await errorOf(ra);
    expect(ea.error).toBe('forbidden-field');
    expect(ea.reasons.join(' ')).toContain('machineName');

    const b = communityCapture();
    b.metadata.launch.switches.push('--user-data-dir=C:\\Users\\alice\\AppData\\Local\\Temp\\p');
    const eb = await errorOf(await post(rig, b));
    expect(eb.error).toBe('forbidden-field');
    expect(eb.reasons.join(' ')).toMatch(/user-data-dir/);

    const c = communityCapture();
    c.browserCapture.errors.note = 'contact me at alice@example.com';
    expect((await errorOf(await post(rig, c))).error).toBe('forbidden-field');
  });

  it('rejects a profiled session and an inconsistent capture', async () => {
    const p = communityCapture();
    p.metadata.profile = { switch: '--devicelab-gpu-profile', recordId: 'x', sha256: null };
    expect((await errorOf(await post(rig, p))).error).toBe('profiled-session');

    const bad = communityCapture();
    bad.browserCapture.layers.A.webgl2.unmaskedRenderer =
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 9999 (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)x';
    const r = await post(rig, bad);
    expect(r.status).toBe(422);
    expect((await errorOf(r)).error).toBe('consistency-check-failed');
  });

  it('checks the content type and JSON', async () => {
    const r = await fetch(`${rig.base}/v1/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(r.status).toBe(415);
    expect((await post(rig, '{not json')).status).toBe(400);
  });

  it('deletes a pending submission with its token only', async () => {
    const r = await post(
      rig,
      (() => {
        const c = communityCapture();
        c.browserCapture.totalMs = 4242; // distinct payload
        return c;
      })(),
    );
    const { submissionId, deletionToken } = (await r.json()) as Doc;
    const del = (token: string, id = submissionId) =>
      fetch(`${rig.base}/v1/submissions/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    expect((await del('A'.repeat(43))).status).toBe(404);
    expect(rig.store.get(submissionId)).toBeDefined();
    expect((await del(deletionToken, 'sub-0123')).status).toBe(404);
    const remove = vi.spyOn(rig.store.queue, 'remove');
    try {
      expect((await del(deletionToken)).status).toBe(204);
      // the deletion goes through ReviewQueue.remove, with no reason needed for a pending record
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(recordIdOf(submissionId), {});
    } finally {
      remove.mockRestore();
    }
    expect(rig.store.get(submissionId)).toBeUndefined();
    expect(filesUnder(rig.store.queueDir).filter((f) => f.includes(submissionId.slice(4)))).toEqual([]);
    expect((await del(deletionToken)).status).toBe(404);
  });

  it('withdraws a rejected submission with its token, refuses an approved one', async () => {
    const submit = async (salt: number) => {
      const c = communityCapture();
      c.browserCapture.totalMs = salt;
      return (await (await post(rig, c)).json()) as Doc;
    };
    const del = (id: string, token: string) =>
      fetch(`${rig.base}/v1/submissions/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    const reviewer = { by: 'ana.reviewer', at: '2026-12-25' };
    const rejected = await submit(5151);
    const approved = await submit(5252);
    rig.store.queue.reject(recordIdOf(rejected.submissionId), reviewer);
    rig.store.queue.approve(recordIdOf(approved.submissionId), reviewer);

    const remove = vi.spyOn(rig.store.queue, 'remove');
    try {
      expect((await del(rejected.submissionId, rejected.deletionToken)).status).toBe(204);
      expect(remove).toHaveBeenCalledWith(recordIdOf(rejected.submissionId), { decidedReason: WITHDRAWN_REASON });
      expect(rig.store.get(rejected.submissionId)).toBeUndefined();

      const r = await del(approved.submissionId, approved.deletionToken);
      expect(r.status).toBe(409);
      expect((await errorOf(r)).error).toBe('not-deletable');
      expect(rig.store.get(approved.submissionId)?.state).toBe('approved');
    } finally {
      remove.mockRestore();
    }
    // without a reason the queue itself refuses a decided record; the retention reason lets it go
    expect(() => rig.store.remove(approved.submissionId)).toThrow(/needs a reason/);
    expect(rig.store.get(approved.submissionId)?.state).toBe('approved');
    expect(rig.store.remove(approved.submissionId, { decidedReason: RETENTION_PURGE })).toBe(true);
    expect(rig.store.get(approved.submissionId)).toBeUndefined();
  });

  it('lists the signed kit releases', async () => {
    const r = await fetch(`${rig.base}/v1/kit-releases`);
    const body = (await r.json()) as Doc;
    expect(body.releases).toEqual([{ version: '0.1.0', buildSha256: communityCapture().kit.buildSha256 }]);
  });
});

describe('limits', () => {
  it('rejects an oversized body with 413 and stores nothing', async () => {
    const rig = await start({ maxBodyBytes: 10_000 });
    try {
      const r = await post(rig, communityCapture());
      expect(r.status).toBe(413);
      expect(rig.store.list()).toHaveLength(0);
    } finally {
      await rig.close();
    }
  });

  it('refuses a release whose signature is bad, so its builds are rejected', async () => {
    const cap = communityCapture();
    const key = generateTestKeyPair();
    const other = generateTestKeyPair();
    const releases = new KitReleaseAllowList(parsePublicKey(key.publicKeyText), [
      { version: '0.1.0', buildSha256: cap.kit.buildSha256, minisig: signForTest(other, cap.kit.buildSha256) },
    ]);
    expect(releases.accepted.size).toBe(0);
    const rig = await start({ releases });
    try {
      const r = await post(rig, cap);
      expect(r.status).toBe(422);
      expect((await errorOf(r)).error).toBe('bad-kit-signature');
    } finally {
      await rig.close();
    }
  });

  it('rate-limits globally and per contributor key, and flags bursting keys', async () => {
    const rig = await start({ global: 3, perKey: 1 });
    try {
      const who = contributor();
      const send = (salt: number) => {
        const c = communityCapture();
        c.browserCapture.totalMs = salt;
        const body = Buffer.from(JSON.stringify(c));
        const p = who.proof(body);
        return post(rig, body.toString(), {
          'DeviceLab-Contributor-Key': p.key,
          'DeviceLab-Contributor-Signature': p.signature,
        });
      };
      const first = await send(1);
      expect(first.status).toBe(201);
      expect(rig.store.list()[0]?.meta.contributor).toMatch(/^ck-[0-9a-f]{32}$/);
      expect(JSON.stringify(rig.store.list())).not.toContain(who.key);
      expect((await send(2)).status).toBe(429); // per-key bucket empty
      const anon = communityCapture();
      anon.browserCapture.totalMs = 3;
      expect((await post(rig, anon)).status).toBe(201);
      expect((await post(rig, anon)).status).toBe(429); // global bucket empty (3 taken)
    } finally {
      await rig.close();
    }
  });

  it('rejects a contributor key whose signature does not cover the body', async () => {
    const rig = await start();
    try {
      const who = contributor();
      const p = who.proof(Buffer.from('something else'));
      const r = await post(rig, communityCapture(), {
        'DeviceLab-Contributor-Key': p.key,
        'DeviceLab-Contributor-Signature': p.signature,
      });
      expect(r.status).toBe(400);
      expect((await errorOf(r)).error).toBe('bad-contributor-signature');
    } finally {
      await rig.close();
    }
  });
});
