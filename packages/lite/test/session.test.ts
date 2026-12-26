import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

let session: LiteSession;
beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
});
afterAll(async () => {
  await session.close();
});

describe('navigator', () => {
  it('presents the profile values on Navigator.prototype accessors', async () => {
    const v = await session.page.evaluate(() => ({
      platform: navigator.platform,
      vendor: navigator.vendor,
      language: navigator.language,
      languages: [...navigator.languages],
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: (navigator as unknown as { deviceMemory: number }).deviceMemory,
      maxTouchPoints: navigator.maxTouchPoints,
      appVersion: navigator.appVersion,
      ownUserAgent: Object.hasOwn(navigator, 'userAgent'),
      accessor: typeof Object.getOwnPropertyDescriptor(Navigator.prototype, 'hardwareConcurrency')?.get,
      frozenLanguages: Object.isFrozen(navigator.languages),
    }));
    expect(v).toEqual({
      platform: 'Win32',
      vendor: 'Google Inc.',
      language: 'en-US',
      languages: ['en-US'],
      hardwareConcurrency: 16,
      deviceMemory: 8,
      maxTouchPoints: 0,
      appVersion: session.platform.navigator.userAgent?.replace(/^Mozilla\//, ''),
      ownUserAgent: false,
      accessor: 'function',
      frozenLanguages: true,
    });
  });

  it('exposes navigator.userAgentData with low- and high-entropy values', async () => {
    const v = await session.page.evaluate(async () => {
      const d = (
        navigator as unknown as {
          userAgentData: {
            brands: { brand: string; version: string }[];
            mobile: boolean;
            platform: string;
            getHighEntropyValues(h: string[]): Promise<Record<string, unknown>>;
            toJSON(): unknown;
          };
        }
      ).userAgentData;
      return {
        tag: Object.prototype.toString.call(d),
        brands: d.brands.map((b) => ({ ...b })),
        mobile: d.mobile,
        platform: d.platform,
        high: await d.getHighEntropyValues(['architecture', 'bitness', 'uaFullVersion', 'unknownHint']),
        json: d.toJSON(),
        illegal: (() => {
          try {
            new (globalThis as unknown as { NavigatorUAData: new () => unknown }).NavigatorUAData();
            return 'constructed';
          } catch (e) {
            return (e as Error).constructor.name;
          }
        })(),
      };
    });
    expect(v.tag).toBe('[object NavigatorUAData]');
    expect(v.brands.map((b) => b.brand)).toContain('Microsoft Edge');
    expect(v.brands.map((b) => b.brand)).toContain('Chromium');
    expect(v.mobile).toBe(false);
    expect(v.platform).toBe('Windows');
    expect(v.high).toMatchObject({ architecture: 'x86', bitness: '64', platform: 'Windows', mobile: false });
    expect(v.high).not.toHaveProperty('unknownHint');
    expect(v.json).toEqual({ brands: v.brands, mobile: false, platform: 'Windows' });
    expect(v.illegal).toBe('TypeError');
  });

  it('gates secure-context members by the document URL', async () => {
    const page = await session.newPage();
    const read = () =>
      page.evaluate(() => ({
        secure: isSecureContext,
        deviceMemory: 'deviceMemory' in navigator,
        userAgentData: 'userAgentData' in navigator,
      }));
    await page.goto('<p>insecure</p>', { url: 'http://example.test/' });
    expect(await read()).toEqual({ secure: false, deviceMemory: false, userAgentData: false });
    expect(page.secureContext).toBe(false);
    await page.goto('<p>loopback</p>', { url: 'http://localhost:8080/' });
    expect(await read()).toEqual({ secure: true, deviceMemory: true, userAgentData: true });
    await page.goto('<p>https</p>', { url: 'https://example.test/' });
    expect(await read()).toEqual({ secure: true, deviceMemory: true, userAgentData: true });
    await page.close();
  });

  it('treats the profile’s treatAsSecure origins as secure', async () => {
    const p = await resolveWith({ network: { trust: { treatAsSecure: ['http://intranet.test'] } } });
    const s = await createLiteSession(p, { url: 'http://intranet.test/app', html: '<p>x</p>' });
    expect(await s.page.evaluate(() => isSecureContext)).toBe(true);
    await s.close();
  });
});

describe('screen and window metrics', () => {
  it('presents screen values, orientation and window metrics', async () => {
    const v = await session.page.evaluate(() => {
      const s = screen as Screen & { availLeft: number; availTop: number };
      return {
        width: s.width,
        height: s.height,
        availWidth: s.availWidth,
        availHeight: s.availHeight,
        availLeft: s.availLeft,
        availTop: s.availTop,
        colorDepth: s.colorDepth,
        pixelDepth: s.pixelDepth,
        orientation: { type: s.orientation.type, angle: s.orientation.angle },
        isOrientationTarget: s.orientation instanceof EventTarget,
        dpr: devicePixelRatio,
        inner: [innerWidth, innerHeight],
        outer: [outerWidth, outerHeight],
        screenXY: [screenX, screenY, screenLeft, screenTop],
      };
    });
    expect(v).toEqual({
      width: 2048,
      height: 1152,
      availWidth: 2048,
      availHeight: 1104,
      availLeft: 0,
      availTop: 0,
      colorDepth: 24,
      pixelDepth: 24,
      orientation: { type: 'landscape-primary', angle: 0 },
      isOrientationTarget: true,
      dpr: 1.25,
      inner: [2048, 1104],
      outer: [2048, 1104],
      screenXY: [0, 0, 0, 0],
    });
  });

  it('keeps window metrics replaceable, as browsers do', async () => {
    const page = await session.newPage();
    expect(
      await page.evaluate(() => {
        (globalThis as unknown as { innerWidth: unknown }).innerWidth = 'replaced';
        return innerWidth as unknown;
      }),
    ).toBe('replaced');
    await page.close();
  });

  it('rejects screen.orientation.lock() as desktop browsers do', async () => {
    const r = await session.page.evaluate(() =>
      (screen.orientation as unknown as { lock(o: string): Promise<void> }).lock('portrait').then(
        () => 'locked',
        (e: DOMException) => e.name,
      ),
    );
    expect(r).toBe('NotSupportedError');
  });

  it('derives viewport and DPR from display.viewport and browser zoom', async () => {
    const p = await resolveWith({
      display: { viewport: { width: 1600, height: 900 } },
      browser: { settings: { zoom: 1.5 } },
    });
    const s = await createLiteSession(p);
    const v = await s.page.evaluate(() => ({
      dpr: devicePixelRatio,
      w: innerWidth,
      h: innerHeight,
      mq: matchMedia('(width: 1066px)').matches,
    }));
    expect(v).toEqual({ dpr: 1.875, w: 1066, h: 600, mq: true });
    expect(s.report().entries['display.viewport']?.expected).toBe('reported');
    await s.close();
  });
});

describe('matchMedia', () => {
  it('returns MediaQueryList objects answering from the profile', async () => {
    const v = await session.page.evaluate(() => {
      const m = matchMedia('(prefers-color-scheme:dark)');
      let calls = 0;
      const cb = () => calls++;
      const cb2 = () => calls++;
      m.addListener(cb);
      m.addEventListener('change', cb2);
      m.dispatchEvent(new Event('change'));
      m.removeListener(cb);
      m.dispatchEvent(new Event('change'));
      return {
        isList: m instanceof MediaQueryList && m instanceof EventTarget,
        media: m.media,
        matches: m.matches,
        light: matchMedia('(prefers-color-scheme: light)').matches,
        wide: matchMedia('(min-width: 1920px) and (min-resolution: 1.25dppx)').matches,
        pointer: matchMedia('(pointer: fine) and (hover: hover)').matches,
        calls,
        noArg: (() => {
          try {
            (matchMedia as unknown as () => void)();
            return 'ok';
          } catch (e) {
            return (e as Error).constructor.name;
          }
        })(),
      };
    });
    expect(v).toEqual({
      isList: true,
      media: '(prefers-color-scheme: dark)',
      matches: false,
      light: true,
      wide: true,
      pointer: true,
      calls: 3,
      noArg: 'TypeError',
    });
  });

  it('follows theme and input overrides', async () => {
    const p = await resolveWith({
      theme: { colorScheme: 'dark', reducedMotion: true },
      input: { touch: 5, pointer: 'coarse', hover: false },
    });
    const s = await createLiteSession(p);
    const v = await s.page.evaluate(() => ({
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
      coarse: matchMedia('(pointer: coarse)').matches,
      hoverNone: matchMedia('(hover: none)').matches,
      touchPoints: navigator.maxTouchPoints,
      ontouchstart: 'ontouchstart' in window,
    }));
    expect(v).toEqual({ dark: true, reduce: true, coarse: true, hoverNone: true, touchPoints: 5, ontouchstart: true });
    await s.close();
  });

  it('removes ontouch* handlers without a touch screen', async () => {
    const v = await session.page.evaluate(() => ({
      window: 'ontouchstart' in window,
      document: 'ontouchstart' in document,
      element: 'ontouchend' in document.documentElement,
    }));
    expect(v).toEqual({ window: false, document: false, element: false });
  });
});
