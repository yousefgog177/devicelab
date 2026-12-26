import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { targetProfile } from './fixtures.js';

let session: LiteSession;
beforeEach(async () => {
  session = await createLiteSession(await targetProfile());
});
afterEach(async () => {
  await session.close();
});

type Log = { log: unknown[] };
const log = (s: LiteSession) => (s.page.window as unknown as Log).log;

describe('session.clock', () => {
  it('uses real time by default', async () => {
    expect(session.clock.installed).toBe(false);
    const now = await session.page.evaluate(() => Date.now());
    expect(Math.abs(now - Date.now())).toBeLessThan(5_000);
    await expect(session.clock.advance(10)).rejects.toThrow(/not installed/);
    const fired = await session.page.evaluate(
      () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 1)),
    );
    expect(fired).toBe(true);
  });

  it('runs timers in due order when advanced and freezes Date and performance.now in between', async () => {
    session.clock.install({ now: Date.UTC(2026, 2, 8, 6, 59, 59) });
    await session.page.goto(`<script>
      window.log = [];
      const t0 = performance.now();
      setTimeout(() => log.push(['b', Date.now(), performance.now() - t0]), 20);
      setTimeout(() => log.push(['a', Date.now(), performance.now() - t0]), 10);
      setTimeout(() => log.push(['c', new Date().getHours()]), 1000);
      setTimeout(() => { Promise.resolve().then(() => log.push(['micro'])); log.push(['d']); }, 20);
      log.push(['start', Date.now(), new Date().getHours()]);
    </script>`);
    expect(log(session)).toEqual([['start', Date.UTC(2026, 2, 8, 6, 59, 59), 1]]);
    expect(session.clock.pending()).toBe(4);
    expect(await session.clock.advance(15)).toBe(1);
    expect(await session.clock.advance(5)).toBe(2);
    expect(await session.clock.advance(979)).toBe(0);
    expect(await session.clock.advance(1)).toBe(1);
    expect(log(session)).toEqual([
      ['start', Date.UTC(2026, 2, 8, 6, 59, 59), 1],
      ['a', Date.UTC(2026, 2, 8, 6, 59, 59) + 10, 10],
      ['b', Date.UTC(2026, 2, 8, 6, 59, 59) + 20, 20],
      ['d'],
      ['micro'],
      ['c', 3], // one second later the zone has moved to EDT: 03:00
    ]);
    expect(session.clock.now()).toBe(Date.UTC(2026, 2, 8, 7));
  });

  it('re-arms intervals, honours clearInterval, and runAll stops at its limit', async () => {
    session.clock.install({ now: 0 });
    await session.page.goto(`<script>
      window.log = [];
      let n = 0;
      const id = setInterval(() => { log.push(Date.now()); if (++n === 3) clearInterval(id); }, 100);
      setTimeout(() => log.push('late'), 1000);
      const cancelled = setTimeout(() => log.push('cancelled'), 50);
      clearTimeout(cancelled);
    </script>`);
    expect(await session.clock.runAll()).toBe(4);
    expect(log(session)).toEqual([100, 200, 300, 'late']);
    await session.page.evaluate(() => {
      setInterval(() => {}, 10);
    });
    await expect(session.clock.runAll(50)).rejects.toThrow(/more than 50 timers/);
  });

  it('runs animation frames at 60 Hz with one timestamp per frame', async () => {
    session.clock.install({ now: 1_000_000 });
    await session.page.goto(`<script>
      window.log = [];
      requestAnimationFrame((t) => log.push(['a', t]));
      requestAnimationFrame((t) => log.push(['b', t]));
      const id = requestAnimationFrame(() => log.push('cancelled'));
      cancelAnimationFrame(id);
    </script>`);
    await session.clock.advance(20);
    const frames = log(session) as [string, number][];
    expect(frames.map((f) => f[0])).toEqual(['a', 'b']);
    expect(frames[0]?.[1]).toBe(frames[1]?.[1]);
    expect(frames[0]?.[1]).toBeCloseTo(1000 / 60, 6);
  });

  it('applies to pages opened before install and is removed by uninstall', async () => {
    const before = session.page.window.performance.now();
    session.clock.install({ now: 5_000 });
    const page = await session.newPage();
    expect(page.window.Date.now()).toBe(5_000);
    expect(session.page.window.performance.now()).toBeCloseTo(before, -2);
    await session.clock.advance(250);
    expect(page.window.Date.now()).toBe(5_250);
    expect(page.window.performance.now()).toBe(250);
    session.clock.uninstall();
    expect(Math.abs(page.window.Date.now() - Date.now())).toBeLessThan(5_000);
    await page.close();
  });
});
