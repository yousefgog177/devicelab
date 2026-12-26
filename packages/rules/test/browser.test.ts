import { describe, expect, it } from 'vitest';
import { builtinRules } from '../src/index.js';
import { outcome, variant } from './fixtures.js';

const brave = (mutate: (b: Record<string, unknown>) => void = () => undefined) =>
  variant((d) => {
    const b: Record<string, unknown> = {
      name: 'brave',
      version: '1.101.67',
      engine: { chromium: '159' },
      settings: { zoom: 1, shields: { level: 'up', fingerprinting: 'standard' } },
    };
    mutate(b);
    (d as { browser: unknown }).browser = b;
  });

describe('browser and Shields rules', () => {
  it('are registered', () => {
    const ids = builtinRules.map((r) => r.id);
    for (const id of [
      'browser.brand-in-client-hints',
      'browser.brave-chromium-milestone',
      'settings.shields-brave-only',
      'settings.shields-level-known',
      'settings.shields-strict-hidden',
    ])
      expect(ids).toContain(id);
  });

  it('a Brave profile with the default Shields passes every one of them', () => {
    const p = brave();
    for (const id of [
      'settings.shields-brave-only',
      'settings.shields-level-known',
      'browser.brave-chromium-milestone',
    ])
      expect(outcome(id, p).status, id).toBe('passed');
    expect(outcome('settings.shields-strict-hidden', p).status).toBe('not-applicable');
  });

  it('settings.shields-brave-only fails Shields on Edge', () => {
    const p = variant((d) => {
      (d.browser as { settings: unknown }).settings = { shields: { level: 'up' } };
    });
    const o = outcome('settings.shields-brave-only', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/only in Brave; edge/);
  });

  it('settings.shields-level-known fails levels Brave does not offer and suggests the default', () => {
    const o = outcome(
      'settings.shields-level-known',
      brave((b) => {
        b.settings = { shields: { level: 'aggressive', fingerprinting: 'maximum' } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations.map((v) => v.fix)).toEqual([
      { 'browser.settings.shields.level': 'up' },
      { 'browser.settings.shields.fingerprinting': 'standard' },
    ]);
  });

  it('settings.shields-strict-hidden warns that strict behaves as standard in Brave 1.101', () => {
    const o = outcome(
      'settings.shields-strict-hidden',
      brave((b) => {
        b.settings = { shields: { fingerprinting: 'strict' } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/kBraveShowStrictFingerprintingMode/);
  });

  it('browser.brave-chromium-milestone warns when the Chromium version is missing', () => {
    const o = outcome(
      'browser.brave-chromium-milestone',
      brave((b) => {
        delete b.engine;
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual(['browser.engine.chromium']);
  });

  it('browser.brand-in-client-hints needs "Brave" in a Brave brand list, and the product brand for Chrome and Edge', () => {
    const withBrands = (name: string, brands: string[]) =>
      brave((b) => {
        b.name = name;
        b.userAgent = { clientHints: { brands: brands.map((brand) => ({ brand, version: '159' })) } };
      });
    const RULE = 'browser.brand-in-client-hints';
    expect(outcome(RULE, withBrands('brave', ['Brave', 'Not/A)Brand', 'Chromium'])).status).toBe('passed');
    const o = outcome(RULE, withBrands('brave', ['Google Chrome', 'Not/A)Brand', 'Chromium']));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/brave-checks\.txt/);
    expect(outcome(RULE, withBrands('edge', ['Microsoft Edge', 'Chromium'])).status).toBe('passed');
    expect(outcome(RULE, withBrands('chrome', ['Chromium'])).status).toBe('failed');
    expect(outcome(RULE, withBrands('chromium', ['Chromium'])).status).toBe('not-applicable');
  });
});
