import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, evaluateMediaQuery, type LiteSession, mediaHookActive } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

let session: LiteSession;
beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
});
afterAll(async () => {
  await session.close();
});

const css = (w: number) => `
  #a { color: rgb(1, 1, 1); }
  @media (min-width: ${w}px) { #a { color: rgb(2, 2, 2); } }
  @media (min-width: ${w + 1}px) { #b { color: rgb(3, 3, 3); } }
  @media (prefers-color-scheme: dark) { #c { color: rgb(4, 4, 4); } }
  @media (prefers-color-scheme: light) { #c { color: rgb(5, 5, 5); } }
  @media (resolution >= 2dppx) { #d { color: rgb(6, 6, 6); } }
  @media print { #e { color: rgb(7, 7, 7); } }
  @media (pointer: fine) and (hover: hover) { #f { color: rgb(8, 8, 8); } }
`;

describe('stylesheet @media', () => {
  it('evaluates @media rules with the matchMedia evaluator', async () => {
    expect(mediaHookActive()).toBe(true);
    const { media } = session.platform;
    const w = media.viewport.width;
    await session.page.goto(
      `<style>${css(w)}</style><p id="a"></p><p id="b"></p><p id="c"></p><p id="d"></p><p id="e"></p><p id="f"></p>`,
    );
    const v = await session.page.evaluate(() => {
      const c = (id: string) => getComputedStyle(document.getElementById(id) as Element).color;
      const rules = [...(document.styleSheets[0]?.cssRules ?? [])].filter((r) => r instanceof CSSMediaRule);
      return {
        a: c('a'),
        b: c('b'),
        c: c('c'),
        d: c('d'),
        e: c('e'),
        f: c('f'),
        mediaText: (rules[0] as CSSMediaRule).media.mediaText,
        mm: matchMedia('(prefers-color-scheme: dark)').matches,
      };
    });
    const scheme = media.colorScheme;
    expect(v.a).toBe('rgb(2, 2, 2)');
    expect(v.b).not.toBe('rgb(3, 3, 3)');
    expect(v.c).toBe(scheme === 'dark' ? 'rgb(4, 4, 4)' : 'rgb(5, 5, 5)');
    expect(v.d === 'rgb(6, 6, 6)').toBe(evaluateMediaQuery('(resolution >= 2dppx)', media));
    expect(v.e).not.toBe('rgb(7, 7, 7)');
    expect(v.f === 'rgb(8, 8, 8)').toBe(evaluateMediaQuery('(pointer: fine) and (hover: hover)', media));
    expect(v.mediaText).toBe(`(min-width: ${w}px)`);
    expect(v.mm).toBe(scheme === 'dark');
    expect(session.report().entries['css.media']).toMatchObject({ status: 'approximate', mechanism: 'implementation' });
  });

  it('follows the profile theme and display (dark, 2x, coarse touch)', async () => {
    const s = await createLiteSession(
      await resolveWith({
        theme: { colorScheme: 'dark', reducedMotion: true },
        display: { scaleFactor: 2 },
      } as never),
    );
    await s.page.goto(
      `<style>
        @media (prefers-color-scheme: dark) { #c { color: rgb(4, 4, 4); } }
        @media (prefers-reduced-motion: reduce) { #m { color: rgb(9, 9, 9); } }
        @media (-webkit-min-device-pixel-ratio: 2) { #d { color: rgb(6, 6, 6); } }
      </style><p id="c"></p><p id="m"></p><p id="d"></p>`,
    );
    const v = await s.page.evaluate(() =>
      ['c', 'm', 'd'].map((id) => getComputedStyle(document.getElementById(id) as Element).color),
    );
    expect(v).toEqual(['rgb(4, 4, 4)', 'rgb(9, 9, 9)', 'rgb(6, 6, 6)']);
    await s.close();
  });
});
