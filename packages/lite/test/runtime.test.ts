/**
 * `LiteSession.update` (plans/03 section 3 "Runtime overrides"): the platform values change in place in every open
 * page and frame window, with the events a browser fires, and the next report reads the new values back.
 */
import { applyRuntimeUpdate } from '@devicelab/profiles';
import type { ProfileLayer } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { createLiteSession } from '../src/index.js';
import { targetProfile } from './fixtures.js';

describe('LiteSession.update', () => {
  it('resizes, rotates, zooms and changes touch in pages and frames, firing resize and change events', async () => {
    const profile = await targetProfile();
    const session = await createLiteSession(profile);
    try {
      await session.page.goto(`<iframe width="320" height="240"></iframe><script>
        window.log = [];
        addEventListener('resize', () => log.push('resize ' + innerWidth + 'x' + innerHeight));
        screen.orientation.addEventListener('change', () => log.push('orientation ' + screen.orientation.type));
        const wide = matchMedia('(min-width: 600px)');
        wide.addListener((e) => log.push('min-width:600px ' + e.matches));
        frames[0].addEventListener('resize', () => log.push('frame resize ' + frames[0].innerWidth));
        frames[0].matchMedia('(min-resolution: 2dppx)').onchange = (e) => log.push('frame 2dppx ' + e.matches);
      </script>`);
      const { resolution } = await applyRuntimeUpdate(profile, {
        display: { viewport: { width: 1000, height: 800 }, orientation: 'landscape-secondary' },
        browser: { settings: { zoom: 2 } },
        input: { touch: 5 },
      } as ProfileLayer);
      const result = session.update(resolution);
      expect(result.fields).toEqual(
        expect.arrayContaining(['display.viewport', 'display.orientation', 'browser.settings.zoom', 'input.touch']),
      );
      expect(result.windows).toBe(2);
      const seen = await session.page.evaluate(() => {
        const frame = document.querySelector('iframe')?.contentWindow as Window;
        return {
          log: (window as unknown as { log: string[] }).log,
          inner: [innerWidth, innerHeight],
          dpr: devicePixelRatio,
          frame: [frame.innerWidth, frame.innerHeight, frame.devicePixelRatio],
          orientation: screen.orientation.type,
          touch: navigator.maxTouchPoints,
          frameTouch: frame.navigator.maxTouchPoints,
        };
      });
      expect(seen).toEqual({
        log: [
          'resize 500x400',
          'min-width:600px false',
          'orientation landscape-secondary',
          'frame resize 320',
          'frame 2dppx true',
        ],
        inner: [500, 400],
        dpr: 2.5,
        frame: [320, 240, 2.5],
        orientation: 'landscape-secondary',
        touch: 5,
        frameTouch: 5,
      });
      expect(result.events).toEqual([
        'resize',
        'MediaQueryList change',
        'screen.orientation change',
        // The frame: its own window and screen.
        'resize',
        'MediaQueryList change',
        'screen.orientation change',
      ]);
      expect(session.profile).toBe(resolution.resolved);
      const report = session.report();
      expect(report.entries['input.touch']).toMatchObject({ status: 'exact', observed: 5 });
      expect(report.entries['display.orientation']).toMatchObject({ observed: 'landscape-secondary' });
    } finally {
      await session.close();
    }
    expect(() => session.update(profile)).toThrow(/closed/);
  });

  it('applies the time zone to Date and Intl from the next call, in documents opened later too', async () => {
    const profile = await targetProfile();
    const session = await createLiteSession(profile);
    try {
      const before = await session.page.evaluate(() => new Date(Date.UTC(2026, 0, 1, 12)).getHours());
      const { resolution } = await applyRuntimeUpdate(profile, { timezone: 'Asia/Tokyo' } as ProfileLayer);
      session.update(resolution);
      const after = await session.page.evaluate(() => ({
        hours: new Date(Date.UTC(2026, 0, 1, 12)).getHours(),
        minutes: new Date(Date.UTC(2026, 0, 1, 12)).getMinutes(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        text: new Date(Date.UTC(2026, 0, 1, 12)).toString(),
      }));
      expect(before).toBe(7);
      expect(after).toEqual({
        hours: 21,
        minutes: 0,
        zone: 'Asia/Tokyo',
        text: 'Thu Jan 01 2026 21:00:00 GMT+0900 (Japan Standard Time)',
      });
      const page = await session.newPage();
      expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');
      expect(session.report().entries.timezone).toMatchObject({ status: 'exact', observed: 'Asia/Tokyo' });
    } finally {
      await session.close();
    }
  });
});
