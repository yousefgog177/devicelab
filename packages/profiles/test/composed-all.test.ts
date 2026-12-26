// Every profile in profiles/composed/ resolves with the built-in rules and no error findings (plans/03 section 8:
// the M1 profile set must pass every rule). Warnings are allowed; inferred GPU parts stay labelled inferred.
import { describe, expect, it } from 'vitest';
import { openRepository, resolveProfile } from '../src/index.js';
import { PROFILES_DIR } from './fixtures.js';

const ids = (await openRepository(PROFILES_DIR)).listProfiles().sort();
const resolve = (id: string) => resolveProfile(id, { repository: PROFILES_DIR, throwOnRuleErrors: false });

describe('every composed profile', () => {
  it('the repository has composed profiles', () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(ids)('%s resolves with no rule error findings', async (id) => {
    const r = await resolve(id);
    expect(r.rules.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it.each(ids)('%s keeps the inferred label of an inferred GPU part', async (id) => {
    const r = await resolve(id);
    const ref = r.value.gpu?.ref;
    const meta = ref === undefined ? undefined : (r.resolved.partFiles?.[ref]?.meta as { recordClass?: string });
    if (meta?.recordClass !== 'inferred') return;
    expect(r.value.reference).not.toBe(true);
    expect(r.provenance('gpu.webgl2.d3d11.MAX_TEXTURE_SIZE')?.chain[0]?.entry).toMatchObject({
      provenance: 'inferred',
    });
    if (!r.value.tags.includes('example')) expect(r.value.tags).toContain('gpu-inferred');
  });
});

describe('the M1 desktop set', () => {
  const desktop = async (os: string) => {
    const out: string[] = [];
    for (const id of ids) {
      const { tags } = (await resolve(id)).value;
      if (tags.includes(os) && tags.includes('desktop') && tags.includes('m1')) out.push(id);
    }
    return out;
  };

  it('has 20 Windows and 4 Linux desktop profiles built from existing parts', async () => {
    expect((await desktop('windows')).length).toBeGreaterThanOrEqual(20);
    expect((await desktop('linux')).length).toBeGreaterThanOrEqual(4);
  });

  it('the Linux set has Chrome and Firefox (pins.json assumedM1ProfileSet)', async () => {
    const browsers = new Set<string>();
    for (const id of await desktop('linux')) browsers.add((await resolve(id)).value.browser.name);
    expect([...browsers].sort()).toEqual(['chrome', 'firefox']);
  });

  it('a profile without a GPU part says so in its tags (the host GPU is not replaced)', async () => {
    for (const id of [...(await desktop('windows')), ...(await desktop('linux'))]) {
      const { value } = await resolve(id);
      expect(value.gpu === undefined, id).toBe(value.tags.includes('gpu-missing'));
      expect(value.cpu === undefined, id).toBe(value.tags.includes('cpu-missing'));
    }
  });

  it('a Linux profile carries no Windows-only GPU or work-area data', async () => {
    for (const id of await desktop('linux')) {
      const { value } = await resolve(id);
      expect(value.os.name).toBe('linux');
      expect(value.gpu, id).toBeUndefined();
      expect(Object.keys(value.display?.availByLayout ?? {}), id).toEqual([]);
    }
  });
});

describe('Firefox profiles', () => {
  const firefoxIds = async () => {
    const out: string[] = [];
    for (const id of ids) if ((await resolve(id)).value.browser.name === 'firefox') out.push(id);
    return out;
  };

  it('include the Ubuntu 24.04 and Windows 11 1080p profiles', async () => {
    expect(await firefoxIds()).toEqual(
      expect.arrayContaining(['ubuntu-24-04-firefox-1080p', 'win11-26200-firefox-1080p']),
    );
  });

  it('use the research-pinned Firefox, a gecko theme or none, and no UA client hints', async () => {
    for (const id of await firefoxIds()) {
      const { value } = await resolve(id);
      expect(value.browser, id).toMatchObject({ ref: 'browser/firefox', version: '162.0.1', family: 'gecko' });
      expect(value.browser.userAgent?.clientHints, id).toBeUndefined();
      // Device profiles say so in their tags (base profiles carry no device tags, as the Chromium bases).
      if (value.theme?.ref === undefined)
        expect(value.tags, id).toContain(value.tags.includes('base') ? 'base' : 'theme-missing');
      else expect(value.theme.family, id).toBe('gecko');
    }
  });

  it('the Ubuntu profile uses the Ubuntu 24.04 gecko theme and fonts', async () => {
    const { value } = await resolve('ubuntu-24-04-firefox-1080p');
    expect(value.theme).toMatchObject({ ref: 'theme/ubuntu-24-04-gecko', family: 'gecko', os: 'ubuntu-24.04' });
    expect(value.fonts?.ref).toBe('fonts/ubuntu-24-04');
    expect(value.os).toMatchObject({ name: 'linux', version: '24.04' });
  });

  it('the OS-specific memory-saver default comes from gecko-prefs.json', async () => {
    for (const [id, want] of [
      ['ubuntu-24-04-firefox-1080p', 'off'],
      ['win11-26200-firefox-1080p', 'on'],
    ] as const) {
      const r = await resolve(id);
      expect(r.value.browser.settings?.memorySaver, id).toBe(want);
      expect(r.provenance('browser.settings.memorySaver')?.chain[0]?.entry, id).toMatchObject({
        record: 'research/browsers/gecko-prefs.json#browser.tabs.unloadOnLowMemory',
      });
    }
  });
});
