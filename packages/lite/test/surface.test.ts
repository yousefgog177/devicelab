/**
 * Feature gating per browser version from the compatibility data (data/compat.ndjson, generated from
 * research/browsers/bcd-ranges.json and bcd-diff.json).
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compatData,
  compatTable,
  createLiteSession,
  cssDeclarationSupport,
  gateSurface,
  type LiteSession,
  supportAt,
} from '../src/index.js';
import { readRepoJson, resolveWith, targetProfile } from './fixtures.js';

let edge: LiteSession;
let chrome100: LiteSession;
beforeAll(async () => {
  edge = await createLiteSession(await targetProfile());
  chrome100 = await createLiteSession(await resolveWith({ browser: { name: 'chrome', version: '100' } } as never));
});
afterAll(async () => {
  await edge.close();
  await chrome100.close();
});

describe('compatibility data', () => {
  it('is generated from the current research data', () => {
    const ranges = readRepoJson<{ revision: string; generated: string; records: { id: string }[] }>(
      'research/browsers/bcd-ranges.json',
    );
    const d = compatData();
    expect(d.revision).toBe(ranges.revision);
    expect(d.generated).toBe(ranges.generated);
    expect(d.counts.features).toBe(ranges.records.length);
    const lines = readFileSync(new URL('../data/compat.ndjson', import.meta.url), 'utf8')
      .trim()
      .split('\n');
    expect(lines.length - 1).toBe(d.records.length);
    expect(d.records.length).toBe(d.counts.kept);
  });

  it('reads the range forms', () => {
    expect(supportAt(['66-'], '100')).toBe('yes');
    expect(supportAt(['66-'], '65')).toBe('no');
    // The end of a range is the version that removed the feature.
    expect(supportAt(['90-152', '18-79'], '151')).toBe('yes');
    expect(supportAt(['90-152', '18-79'], '152')).toBe('no');
    expect(supportAt(['90-152', '18-79'], '78')).toBe('yes');
    expect(supportAt(['11.1-12.1 partial'], '12')).toBe('partial');
    expect(supportAt(['79- flag'], '159')).toBe('flag');
    expect(supportAt(['4- prefix:-webkit-'], '159')).toBe('prefixed');
    expect(supportAt(['≤18-'], '159')).toBe('yes');
    expect(supportAt(['preview-'], '159')).toBe('no');
    expect(supportAt(['no'], '159')).toBe('no');
    expect(supportAt(['17.4-'], '17.10')).toBe('yes');
  });
});

describe('built-in and interface gating', () => {
  it('uses the Chromium major for Brave, whose own version is not a milestone', async () => {
    // Brave 1.101 on Chromium 159: gating at "version 1" would remove nearly every built-in.
    const brave = await createLiteSession(
      await resolveWith({
        browser: { name: 'brave', family: 'chromium', version: '1.101.67', engine: { chromium: '159' } },
      } as never),
    );
    try {
      expect(await brave.page.evaluate(() => [typeof Symbol, typeof Array.prototype.toSorted])).toEqual([
        'function',
        'function',
      ]);
    } finally {
      await brave.close();
    }
  });

  it('removes what Chrome 100 lacks and keeps what Edge 159 has', async () => {
    const probe = () => ({
      toSorted: typeof (Array.prototype as unknown as Record<string, unknown>).toSorted,
      withResolvers: typeof (Promise as unknown as Record<string, unknown>).withResolvers,
      groupBy: typeof (Object as unknown as Record<string, unknown>).groupBy,
      fromAsync: typeof (Array as unknown as Record<string, unknown>).fromAsync,
      canParse: typeof (URL as unknown as Record<string, unknown>).canParse,
      toggleEvent: typeof (globalThis as unknown as Record<string, unknown>).ToggleEvent,
      at: typeof Array.prototype.at,
    });
    expect(await chrome100.page.evaluate(probe)).toEqual({
      toSorted: 'undefined',
      withResolvers: 'undefined',
      groupBy: 'undefined',
      fromAsync: 'undefined',
      canParse: 'undefined',
      toggleEvent: 'undefined',
      at: 'function',
    });
    expect(await edge.page.evaluate(probe)).toEqual({
      toSorted: 'function',
      withResolvers: 'function',
      groupBy: 'function',
      fromAsync: 'function',
      canParse: 'function',
      toggleEvent: 'function',
      at: 'function',
    });
  });

  it('reports what was gated, what matched and what jsdom lacks (Edge 159)', () => {
    const s = edge.surface();
    expect(s).toBeDefined();
    if (!s) return;
    expect(s).toMatchObject({ browser: 'edge', version: '159', data: { revision: compatData().revision } });
    expect(s.builtins.records).toBeGreaterThan(800);
    expect(s.interfaces.records).toBeGreaterThan(5000);
    // Edge 159 lacks a few things jsdom implements (Safari- and Firefox-only CSSOM members, removed members).
    expect(s.removed).toContain('api.CSSStyleProperties');
    // AbstractRange.endContainer left Chromium in 152 for Range and StaticRange; jsdom inherits it, so it stays.
    expect(s.removed).not.toContain('api.AbstractRange.endContainer');
    expect(s.inherited.some((x) => x.startsWith('api.AbstractRange.endContainer ('))).toBe(true);
    expect(s.interfaces.removed).toBe(s.removed.filter((id) => id.startsWith('api.')).length);
    // Missing members are recorded, not faked.
    expect(s.missing).toContain('javascript.builtins.Temporal');
    expect(s.missing).toContain('api.AudioContext');
    const r = edge.report();
    expect(r.entries['surface.interfaces']).toMatchObject({
      status: 'approximate',
      mechanism: 'implementation',
      reason: { code: 'mechanism-limited' },
    });
    expect(r.entries['surface.builtins']?.applied).toMatchObject({ removed: s.builtins.removed });
    expect(r.surface?.removed).toEqual(s.removed);
  });

  it('keeps members that moved to a supported subinterface working', async () => {
    const v = await edge.page.evaluate(() => {
      const r = document.createRange();
      r.selectNodeContents(document.documentElement);
      return { start: r.startContainer === document.documentElement, own: 'startContainer' in AbstractRange.prototype };
    });
    expect(v).toEqual({ start: true, own: true });
  });

  it('lets a page detect the version as the browser would (Chrome 100 report)', () => {
    const s = chrome100.surface();
    expect(s?.builtins.removed).toBeGreaterThan(30);
    expect(s?.removed).toContain('javascript.builtins.Array.toSorted');
    expect(s?.removed).toContain('api.URL.canParse_static');
    expect(s?.builtins.matched).toBeGreaterThan(s?.builtins.records ? s.builtins.records * 0.95 : 0);
  });
});

describe('secure contexts', () => {
  it('removes secure-context-only features from insecure windows', async () => {
    const page = await edge.newPage();
    await page.goto('<p>insecure</p>', { url: 'http://example.test/' });
    const insecure = await page.evaluate(() => ({
      secure: isSecureContext,
      userAgentData: 'userAgentData' in navigator,
      caches: 'caches' in globalThis,
    }));
    expect(insecure).toEqual({ secure: false, userAgentData: false, caches: false });
    const s = edge.surface(page);
    expect(s?.secureContext).toMatchObject({ records: 26, secureContext: false, stillPresent: [] });
    expect(s?.secureContext.applies).toBeGreaterThan(15);
    expect(edge.report(page).entries['surface.secureContext']).toMatchObject({ status: 'exact' });
    await page.goto('<p>secure</p>', { url: 'https://example.test/' });
    expect(await page.evaluate(() => 'userAgentData' in navigator)).toBe(true);
    await page.close();
  });

  it('deletes a secure-context-only feature the realm has (jsdom implements none of them)', async () => {
    const page = await edge.newPage();
    await page.goto('<p>insecure</p>', { url: 'http://example.test/' });
    const win = page.window as unknown as Record<string, unknown>;
    win.caches = {};
    (win.Navigator as { prototype: Record<string, unknown> }).prototype.getBattery = () => undefined;
    const r = gateSurface(page.window, compatTable({ browser: 'edge', version: '159' }), false);
    expect(r.secureContextRemoved).toEqual(expect.arrayContaining(['api.caches', 'api.Navigator.getBattery']));
    expect('caches' in win).toBe(false);
    await page.close();
  });
});

describe('CSS.supports()', () => {
  it('answers from the property, value and selector data for the version', async () => {
    const probe = () => ({
      grid: CSS.supports('display', 'grid'),
      balance: CSS.supports('text-wrap', 'balance'),
      oklch: CSS.supports('color', 'oklch(0.5 0.1 100)'),
      has: CSS.supports('selector(:has(a))'),
      condition: CSS.supports('(display: grid) and (not (display: nonsense))'),
      or: CSS.supports('(text-wrap: balance) or (display: flex)'),
      invalid: CSS.supports('display', 'nonsense'),
      unknown: CSS.supports('not-a-property', '1px'),
      custom: CSS.supports('--x', 'anything'),
    });
    expect(await edge.page.evaluate(probe)).toEqual({
      grid: true,
      balance: true,
      oklch: true,
      has: true,
      condition: true,
      or: true,
      invalid: false,
      unknown: false,
      custom: true,
    });
    expect(await chrome100.page.evaluate(probe)).toEqual({
      grid: true,
      balance: false, // text-wrap: Chrome 114
      oklch: false, // oklch(): Chrome 111
      has: false, // :has(): Chrome 105
      condition: true,
      or: true,
      invalid: false,
      unknown: false,
      custom: true,
    });
  });

  it('reads vendor prefixes from the data', () => {
    const t = compatTable({ browser: 'chrome', version: '159' });
    expect(cssDeclarationSupport(t, '-webkit-user-select', 'none')).toBe(true);
    expect(cssDeclarationSupport(t, '-moz-user-select', 'none')).toBe(false);
  });
});
