import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findKeyboardLayout, layoutMapEntries } from '../src/input/keyboard.js';
import { planLaunch } from '../src/plan/index.js';
import { startSession } from '../src/session/lifecycle.js';
import type { FullProfile, LaunchPlan } from '../src/types.js';
import { FakeLauncher } from './fake-browser.js';
import { win11EdgeProfile, windowsHostOther } from './fixtures.js';

const withLayout = (keyboardLayout: string, extra: Partial<FullProfile> = {}): FullProfile =>
  win11EdgeProfile({ input: { touch: false, pointer: 'fine', hover: true, keyboardLayout }, ...extra });
const linux = { os: { name: 'linux' as const, version: '24.04', arch: 'x64' as const } };
const entry = (plan: LaunchPlan, field: string) => plan.entries.find((e) => e.field === field);
const deMap = () => {
  const de = findKeyboardLayout('de-DE');
  if (!de) throw new Error('no de-DE');
  return Object.fromEntries(layoutMapEntries(de));
};

describe('planLaunch: input.keyboardLayout', () => {
  it('Windows profile, de-DE: the layout-map script and the session keyboard, approximate because the tables are XKB', () => {
    const plan = planLaunch(withLayout('de-DE'), { host: windowsHostOther });
    expect(entry(plan, 'input.keyboardLayout')).toMatchObject({
      requested: 'de-DE',
      mechanism: 'script-override',
      via: 'script-override:navigator.keyboard.getLayoutMap',
      expected: 'approximate',
      reason: { code: 'mechanism-limited', detail: expect.stringMatching(/windows tables of de-DE are needs-probe/) },
    });
    const e = entry(plan, 'input.keyboardLayout');
    expect(e?.delegatedTo).toBeUndefined();
    expect(e?.note).toMatch(/Input\.dispatchKeyEvent/);
    expect(e?.note).toMatch(/OS-level keyboard input keeps the session OS user's layout/);
    expect(e?.sources).toContain('research/os/keyboard-layouts.json#de-DE/linux');
    expect(plan.keyboard).toEqual({ layout: 'de-DE', dataOs: 'linux', layoutMapFrom: 'de-DE', layoutMap: deMap() });
    const script = plan.cdp.find(
      (c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && c.fields.includes('input.keyboardLayout'),
    );
    expect(script).toMatchObject({ target: 'page', phase: 'launch', realms: ['page', 'iframe'] });
    expect(script?.params.source).toMatch(/\["KeyY","z"\]/);
    expect(plan.cdp.some((c) => c.method === 'Page.enable' && c.fields.includes('input.keyboardLayout'))).toBe(true);
    expect(plan.cdp.find((c) => c.method === 'Input.dispatchKeyEvent')).toMatchObject({
      phase: 'runtime',
      fields: ['input.keyboardLayout'],
    });
    expect(plan.warnings.filter((w) => /CDP/.test(w))).toEqual([]);
  });

  it('Linux profile: the tables are its own OS, so the entry is reported', () => {
    const plan = planLaunch(withLayout('de-DE', linux), { host: windowsHostOther });
    const e = entry(plan, 'input.keyboardLayout');
    expect(e).toMatchObject({ expected: 'reported', mechanism: 'script-override' });
    expect(e?.reason).toBeUndefined();
  });

  it('a locale-named layout resolves to its record and says which', () => {
    const plan = planLaunch(withLayout('es-MX', linux), { host: windowsHostOther });
    expect(entry(plan, 'input.keyboardLayout')).toMatchObject({ requested: 'es-MX', applied: 'es-419' });
    expect(plan.keyboard?.layout).toBe('es-419');
  });

  it('a layout that is not ASCII-capable answers getLayoutMap() with the US map, and the note says so', () => {
    const plan = planLaunch(withLayout('ru-RU', linux), { host: windowsHostOther });
    expect(plan.keyboard).toMatchObject({ layout: 'ru-RU', layoutMapFrom: 'en-US' });
    expect(plan.keyboard?.layoutMap.KeyA).toBe('a');
    expect(entry(plan, 'input.keyboardLayout')?.note).toMatch(/not ASCII-capable/);
  });

  it('without tables for the layout the field stays with os-user provisioning, and nothing is installed', () => {
    const plan = planLaunch(withLayout('hi-IN'), { host: windowsHostOther });
    expect(entry(plan, 'input.keyboardLayout')).toMatchObject({
      mechanism: 'os-user',
      via: 'os-user:keyboard-layout',
      delegatedTo: 'os-user provisioning',
      note: expect.stringMatching(/no tables for hi-IN/),
    });
    expect(plan.keyboard).toBeUndefined();
    expect(plan.cdp.some((c) => c.fields.includes('input.keyboardLayout'))).toBe(false);
  });

  it('a profile without a layout plans nothing for it', () => {
    const plan = planLaunch(win11EdgeProfile(), { host: windowsHostOther });
    expect(entry(plan, 'input.keyboardLayout')).toBeUndefined();
    expect(plan.keyboard).toBeUndefined();
  });
});

describe('session: keyboard layout read-back and the session keyboard (fake browser)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-keyboard-test-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const start = (plan: LaunchPlan, launcher = new FakeLauncher()) =>
    startSession(plan, { executablePath: 'C:\\fake\\msedge.exe', launcher, sessionsDir: dir, timeoutMs: 2000 });

  it('reads getLayoutMap() back on the probe origin: reported, with evidence, the browser map beside it', async () => {
    const launcher = new FakeLauncher({ keyboard: { host: { KeyA: 'a', KeyY: 'y', KeyZ: 'z' } } });
    const plan = planLaunch(withLayout('de-DE', linux), { host: windowsHostOther });
    const session = await start(plan, launcher);
    const report = await session.close();
    const e = report.entries['input.keyboardLayout'];
    expect(e).toMatchObject({
      expected: 'reported',
      status: 'reported',
      mechanism: 'script-override',
      verifiedBy: ['probe'],
      realms: ['window'],
    });
    expect(e?.observed).toEqual({ layoutMap: deMap(), browserLayoutMap: { KeyA: 'a', KeyY: 'y', KeyZ: 'z' } });
    const ev = report.evidence.find((r) => r.id === e?.evidence?.[0]);
    expect(ev).toMatchObject({ subject: 'input.keyboardLayout', match: true, expected: deMap() });
    // The read-back ran on the probe origin, in the page and in devicelab's isolated world.
    const browser = launcher.launched[0];
    const reads = browser?.received.filter(
      (m) => m.method === 'Runtime.evaluate' && String(m.params.expression).startsWith('/*devicelab:keyboard*/'),
    );
    expect(reads?.map((m) => (m.params.contextId === undefined ? 'page' : 'isolated'))).toEqual(['page', 'isolated']);
    expect(report.warnings.filter((w) => w.includes('keyboard'))).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it('a Windows profile keeps approximate / mechanism-limited even when the read-back matches', async () => {
    const session = await start(planLaunch(withLayout('de-DE'), { host: windowsHostOther }));
    const report = await session.close();
    expect(report.entries['input.keyboardLayout']).toMatchObject({
      status: 'approximate',
      reason: { code: 'mechanism-limited' },
      verifiedBy: ['probe'],
    });
  });

  it('a page that reads another map is approximate / readback-mismatch with the differing keys', async () => {
    const launcher = new FakeLauncher({ keyboard: { page: { ...deMap(), KeyY: 'y' } } });
    const session = await start(planLaunch(withLayout('de-DE', linux), { host: windowsHostOther }), launcher);
    const report = await session.close();
    const e = report.entries['input.keyboardLayout'];
    expect(e).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' } });
    expect(e?.deviation).toMatch(/1 key\(s\): KeyY: "y" \(expected "z"\)/);
  });

  it('types into a page with the layout key events, and presses physical keys', async () => {
    const launcher = new FakeLauncher();
    const session = await start(planLaunch(withLayout('de-DE', linux), { host: windowsHostOther }), launcher);
    try {
      const page = await session.newPage();
      const kb = session.keyboard(page.sessionId);
      expect(kb.layout).toBe('de-DE');
      const result = await kb.type('zé😀');
      expect(result.inserted).toEqual(['😀']);
      expect(await kb.press('KeyZ', { shift: true })).toMatchObject({ key: 'Y', code: 'KeyZ', keyCode: 89 });
      const sent = (launcher.launched[0]?.received ?? []).filter(
        (m) => m.sessionId === page.sessionId && m.method.startsWith('Input.'),
      );
      expect(
        sent.map(
          (m) =>
            `${m.method === 'Input.insertText' ? 'insert' : m.params.type} ${m.params.key ?? m.params.text}/${m.params.code ?? ''}`,
        ),
      ).toEqual([
        'keyDown z/KeyY',
        'keyUp z/KeyY',
        'rawKeyDown Dead/Equal',
        'keyUp Dead/Equal',
        'keyDown é/KeyE',
        'keyUp é/KeyE',
        'insert 😀/',
        'rawKeyDown Shift/ShiftLeft',
        'keyDown Y/KeyZ',
        'keyUp Y/KeyZ',
        'keyUp Shift/ShiftLeft',
      ]);
      expect(sent[0]?.params).toMatchObject({ windowsVirtualKeyCode: 90, text: 'z', modifiers: 0 });
    } finally {
      await session.close();
    }
  });

  it('a plan without layout tables has no session keyboard', async () => {
    const session = await start(planLaunch(win11EdgeProfile(), { host: windowsHostOther }));
    try {
      const page = await session.newPage();
      expect(() => session.keyboard(page.sessionId)).toThrow(/no keyboard layout tables/);
    } finally {
      await session.close();
    }
  });
});
