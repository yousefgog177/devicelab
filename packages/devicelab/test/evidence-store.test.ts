/**
 * The evidence store in `launch()` (evidence.ts; docs/adr/0010 section 4): a session persists its read-back evidence,
 * a later session of the same profile and browser reuses it for entries it could not verify, and an edit of the
 * profile makes the stored evidence stale. Full engine on the fake browser process; lite engine in-process.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EvidenceStore } from '@devicelab/evidence';
import { AppliedReport } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FullEngineHooks, type FullLaunchOptions, launch, resolveConfig } from '../src/index.js';
import { FakeLauncher } from './fake-browser.js';
import { cleanEnv, PROFILE, repoRoot, rtxHost, tempDir } from './helpers.js';

const FAKE_EDGE = path.resolve('/fake/msedge.exe');
const FIELD = 'cpu.hardwareConcurrency';

let dir: string;
let store: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
  store = path.join(dir, 'evidence');
});
afterEach(() => cleanup());

function sessionOptions(launcher: FakeLauncher, extra: FullLaunchOptions = {}): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    host: rtxHost,
    timeout: 2000,
    executablePath: FAKE_EDGE,
    full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
    hooks: { launcher, detect: async () => [] },
    ...extra,
  };
}

const REFERENCE_CAPTURE = path.join(
  repoRoot,
  'research/gpu-dataset/reference/captures/cap-2026-12-25-nvidia-2c05-edge159-d3d11-042113.json',
);
const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const STORED_ID = /^ev_[0-9a-f]{64}$/;

/** Hooks of a session that reads nothing back (the browser version check still runs). */
const unprobed = (): FullEngineHooks => ({ launcher: new FakeLauncher(), probe: false });

describe('launch() with the evidence store (full engine, fake browser)', () => {
  it('persists, reuses current evidence, and marks evidence of an edited profile stale', async () => {
    // Session 1 reads the profile back and stores the evidence.
    const first = await launch(PROFILE, sessionOptions(new FakeLauncher(), { evidence: { store } }));
    const one = (await first.close()).toJSON();
    expect(AppliedReport.safeParse(one).success).toBe(true);
    const verified = one.entries[FIELD];
    expect(verified).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
    const storedId = verified?.evidence?.[0] ?? '';
    expect(storedId).toMatch(STORED_ID);
    expect(one.evidence.some((r) => r.id === storedId)).toBe(true);
    expect(one.evidence.every((r) => !r.id.startsWith('ev_session_'))).toBe(true);
    expect(one.storedEvidence).toMatchObject({ dir: store, reuse: true, reused: [], stale: [] });
    expect(Object.values(one.storedEvidence?.persisted ?? {})).toContain(storedId);
    const record = new EvidenceStore({ dir: store }).get(storedId);
    expect(record).toMatchObject({
      subject: FIELD,
      profile: PROFILE,
      profileHash: one.profile.hash,
      components: { devicelab: one.devicelabVersion },
      match: true,
    });

    // Session 2: same profile and browser, no read-back. The entry reuses the stored record.
    const second = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher(), { evidence: { store }, hooks: unprobed() }),
    );
    try {
      const two = second.report().toJSON();
      expect(AppliedReport.safeParse(two).success).toBe(true);
      expect(two.entries[FIELD]).toMatchObject({ status: 'exact', fidelity: 'exact', evidence: [storedId] });
      expect(two.entries[FIELD]?.reason).toBeUndefined();
      expect(two.evidence.find((r) => r.id === storedId)).toMatchObject({ subject: FIELD, match: true });
      expect(two.storedEvidence?.reused).toContain(FIELD);
      expect(two.storedEvidence?.changes.find((c) => c.field === FIELD)).toMatchObject({
        from: { status: 'approximate', reason: { code: 'no-evidence' } },
        to: { status: 'exact' },
        cited: [storedId],
      });
      expect(two.notes.some((n) => n.startsWith(`evidence store ${store}`))).toBe(true);
      expect(second.report().toHTML()).toContain('exact from stored evidence');
    } finally {
      await second.close();
    }

    // Without the store, the same session leaves the entry unverified.
    const plain = await launch(PROFILE, sessionOptions(new FakeLauncher(), { hooks: unprobed() }));
    const off = (await plain.close()).toJSON();
    expect(off.entries[FIELD]).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
    expect(off.storedEvidence).toBeUndefined();

    // Session 3: the profile is edited (a new profile hash): the stored evidence is stale.
    const third = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher(), {
        evidence: { store },
        overrides: { cpu: { hardwareConcurrency: 6 } },
        hooks: unprobed(),
      }),
    );
    const three = (await third.close()).toJSON();
    expect(three.profile.hash).not.toBe(one.profile.hash);
    expect(three.entries[FIELD]).toMatchObject({ status: 'approximate', reason: { code: 'stale-evidence' } });
    expect(three.entries[FIELD]?.reason?.detail).toContain(storedId);
    expect(three.entries[FIELD]?.reason?.detail).toContain('profile hash');
    expect(three.entries[FIELD]?.evidence ?? []).not.toContain(storedId);
    expect(three.storedEvidence?.stale).toContain(FIELD);
    expect(three.storedEvidence?.reused).toEqual([]);
  });

  it('only writes with reuse: false, and building the report again stores nothing new', async () => {
    const env = await launch(PROFILE, sessionOptions(new FakeLauncher(), { evidence: { store, reuse: false } }));
    const before = await countRecords(store);
    expect(before).toBeGreaterThan(0); // persisted when the session started
    env.report();
    const doc = (await env.close()).toJSON();
    expect(await countRecords(store)).toBe(before);
    expect(doc.storedEvidence).toMatchObject({ reuse: false, changes: [] });
    expect(doc.notes.some((n) => n.includes('stored evidence not applied'))).toBe(true);

    const next = await launch(
      PROFILE,
      sessionOptions(new FakeLauncher(), {
        evidence: { store, reuse: false },
        hooks: unprobed(),
      }),
    );
    const two = (await next.close()).toJSON();
    expect(two.entries[FIELD]).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
  });

  it('reports a store it cannot use as a warning and keeps the session evidence', async () => {
    // A file where the store directory should be.
    const file = path.join(dir, 'not-a-directory');
    await writeFile(file, '');
    const env = await launch(PROFILE, sessionOptions(new FakeLauncher(), { evidence: { store: file } }));
    const doc = (await env.close()).toJSON();
    expect(doc.storedEvidence?.error).toBeTypeOf('string');
    expect(doc.warnings.some((w) => w.startsWith('evidence store '))).toBe(true);
    expect(doc.entries[FIELD]).toMatchObject({ status: 'exact' });
    expect(doc.entries[FIELD]?.evidence?.[0]).toMatch(/^ev_session_\d+$/);
  });
});

describe('launch() with the evidence store: GPU capture evidence', () => {
  it('stores the capture records and the capture summary cites the stored ids', async () => {
    const ref = JSON.parse(await readFile(REFERENCE_CAPTURE, 'utf8'));
    const kitCapture = structuredClone(ref.browserCapture);
    kitCapture.layers.pixels.scenes[0].png = PNG_1X1;
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78', kitCapture, systemInfo: ref.systemInfo });
    const env = await launch(
      PROFILE,
      sessionOptions(launcher, { host: { os: 'windows', arch: 'x64' }, timeout: 5000, evidence: { store } }),
    );
    let summary: Awaited<ReturnType<typeof env.capture>>['summary'];
    try {
      ({ summary } = await env.capture({ out: path.join(dir, 'out', 'capture.json') }));
    } finally {
      await env.close();
    }
    expect(summary.evidence.length).toBeGreaterThan(50);
    expect(summary.evidence.every((id) => STORED_ID.test(id))).toBe(true);
    const doc = env.report().toJSON();
    expect(doc.captures?.[0]?.evidence).toEqual(summary.evidence);
    const byId = new Map(doc.evidence.map((r) => [r.id, r]));
    expect(byId.size).toBe(doc.evidence.length);
    for (const e of Object.values(doc.entries)) for (const id of e.evidence ?? []) expect(byId.has(id), id).toBe(true);
    const evidence = new EvidenceStore({ dir: store });
    for (const id of summary.evidence) expect(evidence.has(id), id).toBe(true);
    expect(evidence.get(summary.evidence[0] ?? '')).toMatchObject({ profile: PROFILE, profileHash: doc.profile.hash });
  });
});

describe('launch() with the evidence store (lite engine)', () => {
  it('persists the read-back and reuses it in a later lite session', async () => {
    const base = { cwd: repoRoot, env: cleanEnv(), config: false as const, evidence: { store } };
    const first = await launch(PROFILE, { ...base, engine: 'lite' });
    const one = (await first.close()).toJSON();
    const verified = Object.entries(one.entries).find(
      ([, e]) => e.status === 'exact' && e.verifiedBy?.includes('probe'),
    );
    expect(verified).toBeDefined();
    const [field, entry] = verified as [string, (typeof one.entries)[string]];
    expect(entry.evidence?.[0]).toMatch(STORED_ID);
    const record = new EvidenceStore({ dir: store }).get(entry.evidence?.[0] ?? '');
    expect(record).toMatchObject({ subject: field, profileHash: one.profile.hash, engineConfig: { engine: 'lite' } });
    expect(Object.keys(record?.components ?? {}).sort()).toEqual(['jsdom', 'node', 'v8']);

    const second = await launch(PROFILE, { ...base, engine: 'lite' });
    const two = (await second.close()).toJSON();
    expect(two.storedEvidence).toMatchObject({ dir: store, reuse: true });
    // The second session verified the field itself; its new record is stored too.
    expect(two.entries[field]).toMatchObject({ status: 'exact' });
    expect(two.entries[field]?.evidence?.[0]).toMatch(STORED_ID);
  });
});

describe('evidence configuration', () => {
  it('is off by default and follows the layer precedence', async () => {
    const none = await resolveConfig({ cwd: dir, env: {}, config: false });
    expect(none.values.evidence).toEqual({ store: false, reuse: true });

    const fromEnv = await resolveConfig({
      cwd: dir,
      env: { DEVICELAB_CACHE: path.join(dir, 'cache'), DEVICELAB_EVIDENCE_STORE: '1' },
      config: { evidence: { store: 'from-file', reuse: false } },
    });
    expect(fromEnv.values.evidence).toEqual({ store: path.join(dir, 'cache', 'evidence'), reuse: false });
    expect(fromEnv.sources['evidence.store']).toBe('env');
    expect(fromEnv.sources['evidence.reuse']).toBe('config-file');

    const option = await resolveConfig({
      cwd: dir,
      env: { DEVICELAB_EVIDENCE_STORE: 'env-store' },
      cli: { evidence: { store: 'cli-store' } },
      options: { evidence: { store: 'option-store' } },
    });
    expect(option.values.evidence.store).toBe(path.join(dir, 'option-store'));
    expect(option.sources['evidence.store']).toBe('launch-option');

    const off = await resolveConfig({ cwd: dir, env: { DEVICELAB_EVIDENCE_STORE: 'off' }, config: false });
    expect(off.values.evidence.store).toBe(false);

    await expect(
      resolveConfig({ cwd: dir, env: {}, config: { evidence: { store: 3 } } as never }),
    ).rejects.toMatchObject({ code: 'EB_CONFIG_INVALID' });
  });
});

async function countRecords(storeDir: string): Promise<number> {
  const shards = await readdir(path.join(storeDir, 'records'));
  let n = 0;
  for (const s of shards)
    n += (await readdir(path.join(storeDir, 'records', s))).filter((f) => f.endsWith('.json')).length;
  return n;
}
