import { readFileSync } from 'node:fs';
import { ResolvedProfile } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { formatChain, resolveAlias, resolveProfile } from '../src/index.js';
import { PROFILES_DIR, repo } from './fixtures.js';

const pins = JSON.parse(readFileSync(new URL('../../../research/pins.json', import.meta.url), 'utf8')) as {
  checked: string;
  browsers: Record<string, Record<string, string>>;
};

describe('version aliases (plans/03 section 3 step 6)', () => {
  it('resolves the default alias to the pinned stable version, keeps the channel and records the pin', async () => {
    const r = await resolveProfile('win11-chromium-base', { repository: repo() });
    expect(r.value.browser).toMatchObject({ version: pins.browsers.chrome?.stable, channel: 'stable' });
    expect(r.warnings).toEqual([]);
    expect(r.resolved.provenance['browser.version']).toEqual([
      { layer: 'derived', source: 'pins', path: 'browsers.chrome.stable', op: 'derive', from: ['browser.version'] },
      { layer: 'default', source: 'defaults', path: 'browser.version', op: 'default' },
    ]);
    expect(r.resolved.sources.pins).toEqual({
      layer: 'derived',
      label: `research/pins.json (checked ${pins.checked})`,
      file: 'research/pins.json',
      provenance: {
        'browsers.chrome.stable': {
          record: 'research/pins.json#browsers.chrome.stable',
          note: `channel alias "stable" resolved to ${pins.browsers.chrome?.stable}`,
        },
      },
    });
    const chain = r.provenance('browser.version');
    expect(chain?.chain[0]).toMatchObject({ file: 'research/pins.json', entry: { record: expect.any(String) } });
    expect(chain && formatChain(chain)).toBe(
      `research/pins.json (checked ${pins.checked}) (browsers.chrome.stable) <- devicelab defaults (plans/03 section 1) (browser.version)`,
    );
    expect(ResolvedProfile.safeParse(JSON.parse(JSON.stringify(r.resolved))).success).toBe(true);
  });

  it('resolves a profile-given alias per browser and channel, after the profile layer in the chain', async () => {
    const edgeBeta = await resolveProfile(
      { id: 'edge-beta', extends: 'win11-chromium-base', browser: { ref: 'browser/edge', version: 'beta' } },
      { repository: repo() },
    );
    expect(edgeBeta.value.browser).toMatchObject({ version: pins.browsers.edge?.beta, channel: 'beta' });
    expect(edgeBeta.resolved.provenance['browser.version']?.map((s) => s.source)).toEqual([
      'pins',
      'profile:edge-beta',
    ]);
    const chromium = resolveAlias('chromium', 'stable');
    expect(chromium).toEqual({ alias: 'stable', version: pins.browsers.chrome?.stable, pin: 'browsers.chrome.stable' });
  });

  it('leaves explicit versions alone', async () => {
    for (const version of ['159.0.4402.78', '159']) {
      const r = await resolveProfile(
        { id: 'edge-exact', extends: 'win11-chromium-base', browser: { ref: 'browser/edge', version } },
        { repository: repo() },
      );
      expect(r.value.browser.version).toBe(version);
      expect(r.value.browser.channel).toBeUndefined();
      expect(r.resolved.sources.pins).toBeUndefined();
      expect(r.resolved.provenance['browser.version']?.[0]?.source).toBe('profile:edge-exact');
    }
  });

  it('keeps an alias the pins do not cover, with a resolver warning and the browser.alias-resolved warning', async () => {
    const cases: [string, string, string][] = [
      ['browser/chrome', 'dev', 'pins no chrome dev version'],
      ['browser/chrome', 'stable-1', 'pins no chrome stable-1 version'],
      ['browser/firefox', 'beta', `pins firefox beta as ${pins.browsers.firefox?.beta}`],
      ['browser/firefox', 'esr', `pins firefox esr as ${pins.browsers.firefox?.esr}`],
    ];
    for (const [ref, version, message] of cases) {
      const theme = ref === 'browser/firefox' ? { ref: 'theme/windows-11-gecko' } : {};
      const r = await resolveProfile(
        { id: 'unpinned', extends: 'win11-chromium-base', browser: { ref, version }, theme },
        { repository: repo() },
      );
      expect(r.value.browser.version).toBe(version);
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain(message);
      expect(r.resolved.sources.pins).toBeUndefined();
      const finding = r.rules.findings.find((f) => f.rule === 'browser.alias-resolved');
      expect(finding).toMatchObject({ severity: 'warning', path: 'browser.version' });
    }
  });

  it('resolves every composed Chrome and Edge profile to a pinned version', async () => {
    const { openRepository } = await import('../src/index.js');
    const disk = await openRepository(PROFILES_DIR);
    let chromium = 0;
    for (const id of disk.listProfiles()) {
      const r = await resolveProfile(id, { repository: disk, check: false });
      const { name, version } = r.value.browser;
      expect(version, id).not.toMatch(/^(stable|stable-1|beta|dev|canary|esr)$/);
      if (name === 'chrome' || name === 'edge') {
        chromium++;
        expect(version, id).toBe(pins.browsers[name]?.[r.value.browser.channel ?? 'stable']);
      }
    }
    expect(chromium).toBeGreaterThanOrEqual(33);
  });
});

describe('requestedBrowserVersion', () => {
  it('gives the alias the resolver replaced, else the version', async () => {
    const { requestedBrowserVersion } = await import('../src/index.js');
    const aliased = await resolveProfile('win11-chromium-base', { repository: repo() });
    expect(requestedBrowserVersion(aliased.resolved)).toBe('stable');
    const exact = await resolveProfile(
      { id: 'edge-exact', extends: 'win11-chromium-base', browser: { ref: 'browser/edge', version: '159.0.4402.78' } },
      { repository: repo() },
    );
    expect(requestedBrowserVersion(exact.resolved)).toBe('159.0.4402.78');
    const unpinned = await resolveProfile(
      { id: 'chrome-dev', extends: 'win11-chromium-base', browser: { version: 'dev' } },
      { repository: repo() },
    );
    expect(requestedBrowserVersion(unpinned.resolved)).toBe('dev');
  });
});
