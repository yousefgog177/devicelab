import { DeviceLabError, ResolvedProfile } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { resolveProfile } from '../src/index.js';
import { repo } from './fixtures.js';

async function expectProfileError(p: Promise<unknown>, reason: string, code = 'EB_PROFILE_INVALID') {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DeviceLabError);
  expect((e as DeviceLabError).code).toBe(code);
  expect((e as DeviceLabError).reason).toBe(reason);
  return e as DeviceLabError;
}

describe('refs', () => {
  it('turns { ref, ...fields } into part data deep-merged with the fields', async () => {
    const r = await resolveProfile('win11-chromium-base', { repository: repo() });
    expect(r.value.browser).toMatchObject({ ref: 'browser/chrome', name: 'chrome', family: 'chromium' });
    expect(r.value.os).toMatchObject({ name: 'windows', version: '11', build: '26100' });
    expect(r.value.theme).toMatchObject({
      ref: 'theme/windows-11-chromium',
      accentColor: '#0078d4',
      colorScheme: 'light',
    });
    expect(r.resolved.parts.map((p) => `${p.ref}@${p.usedAt}`)).toEqual([
      'browser/chrome@browser',
      'os/windows-11-26100@os',
      'theme/windows-11-chromium@theme',
    ]);
    // The serialised result passes its own schema.
    expect(ResolvedProfile.safeParse(JSON.parse(JSON.stringify(r.resolved))).success).toBe(true);
  });

  it('merges the real GPU part under the gpu section fields', async () => {
    const r = await resolveProfile(
      { id: 'with-gpu', extends: 'win11-chromium-base', gpu: { ref: 'gpu/nvidia-rtx-5070-ti', backend: 'd3d11' } },
      { repository: repo() },
    );
    expect(r.value.gpu?.pci).toEqual({ vendor: '0x10de', device: '0x2c05' });
    expect(r.value.gpu?.backend).toBe('d3d11');
    expect(r.value.gpu?.powerPreference).toBe('default'); // default
    expect(r.value.gpu?.webgl2?.d3d11?.MAX_SAMPLES).toBeTypeOf('number');
  });

  it('a child that names another ref switches the part, keeping the fields of every layer', async () => {
    const r = await resolveProfile(
      { id: 'edge-variant', extends: 'win11-chromium-base', browser: { ref: 'browser/edge' } },
      { repository: repo() },
    );
    expect(r.value.browser.name).toBe('edge');
    expect(r.value.browser.settings?.trackingPrevention).toBe('balanced');
  });

  it('reports a missing part with the path that named it', async () => {
    const e = await expectProfileError(
      resolveProfile(
        { id: 'nogpu', extends: 'win11-chromium-base', gpu: { ref: 'gpu/does-not-exist' } },
        { repository: repo() },
      ),
      'PART_NOT_FOUND',
    );
    expect(e.message).toContain('gpu.ref');
    await expectProfileError(
      resolveProfile(
        { id: 'nocam', extends: 'win11-chromium-base', devices: { cameras: ['camera/missing-one'] } },
        { repository: repo() },
      ),
      'PART_NOT_FOUND',
    );
  });

  it('records parts named by plain strings (device lists)', async () => {
    const r = await resolveProfile(
      { id: 'cam', extends: 'win11-chromium-base', devices: { cameras: ['camera/integrated-hd'] } },
      { repository: repo() },
    );
    expect(r.resolved.parts.find((p) => p.ref === 'camera/integrated-hd')?.usedAt).toBe('devices.cameras');
  });
});

describe('extends', () => {
  it('applies the plans/03 worked example: ref from the base, colorScheme from the variant, the rest from the part', async () => {
    const repository = repo({
      profiles: [
        { id: 'win11-edge-1440p', extends: 'win11-chromium-base', browser: { ref: 'browser/edge' } },
        { id: 'win11-edge-dark', extends: 'win11-edge-1440p', theme: { colorScheme: 'dark' } },
      ],
    });
    const r = await resolveProfile('win11-edge-dark', { repository });
    expect(r.value.theme).toMatchObject({
      ref: 'theme/windows-11-chromium',
      colorScheme: 'dark',
      accentColor: '#0078d4',
      scrollbarWidth: 17,
    });
    expect(r.resolved.layers.filter((l) => l.layer !== 'part').map((l) => `${l.layer}:${l.source}`)).toEqual([
      'extends:profile:win11-chromium-base',
      'extends:profile:win11-edge-1440p',
      'profile:profile:win11-edge-dark',
    ]);
  });

  it('resolves arrays depth-first, left to right; later parents win; shared ancestors apply once', async () => {
    const repository = repo({
      profiles: [
        { id: 'dark-mixin', extends: 'win11-chromium-base', theme: { colorScheme: 'dark' }, locale: 'de-DE' },
        { id: 'tokyo-mixin', extends: 'win11-chromium-base', timezone: 'Asia/Tokyo', locale: 'ja-JP' },
        { id: 'both', extends: ['dark-mixin', 'tokyo-mixin'] },
      ],
    });
    const r = await resolveProfile('both', { repository });
    expect(r.value.theme?.colorScheme).toBe('dark');
    expect(r.value.timezone).toBe('Asia/Tokyo');
    expect(r.value.locale).toBe('ja-JP');
    expect(r.resolved.layers.filter((l) => l.layer !== 'part').map((l) => l.source)).toEqual([
      'profile:win11-chromium-base',
      'profile:dark-mixin',
      'profile:tokyo-mixin',
      'profile:both',
    ]);
  });

  it('stops a cycle with PROFILE_CYCLE and the cycle path', async () => {
    const repository = repo({
      profiles: [
        { id: 'cyc-a', extends: 'cyc-b' },
        { id: 'cyc-b', extends: 'cyc-c' },
        { id: 'cyc-c', extends: 'cyc-a' },
      ],
    });
    const e = await expectProfileError(resolveProfile('cyc-a', { repository }), 'PROFILE_CYCLE');
    expect(e.message).toContain('cyc-a -> cyc-b -> cyc-c -> cyc-a');
    expect(e.details.cycle).toEqual(['cyc-a', 'cyc-b', 'cyc-c', 'cyc-a']);
  });

  it('allows a depth of 8 and refuses 9', async () => {
    const chain = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `lvl-${i + 1}`,
        extends: i === 0 ? 'win11-chromium-base' : `lvl-${i}`,
      }));
    // win11-chromium-base <- lvl-1 <- ... <- lvl-8: lvl-8 has 8 ancestors.
    await expect(resolveProfile('lvl-8', { repository: repo({ profiles: chain(8) }) })).resolves.toBeDefined();
    await expectProfileError(resolveProfile('lvl-9', { repository: repo({ profiles: chain(9) }) }), 'EXTENDS_DEPTH');
  });

  it('reports a missing parent', async () => {
    const e = await expectProfileError(
      resolveProfile({ id: 'orphan', extends: 'not-there' }, { repository: repo() }),
      'PROFILE_NOT_FOUND',
    );
    expect(e.message).toContain('orphan extends not-there');
  });
});

describe('merge semantics', () => {
  const resolveWith = (layer: Record<string, unknown>) =>
    resolveProfile({ id: 'merge-test', extends: 'win11-chromium-base', ...layer }, { repository: repo() });

  it('objects deep-merge; $replace replaces the lower object wholesale', async () => {
    const merged = await resolveWith({ theme: { colorScheme: 'dark' } });
    expect(merged.value.theme?.accentColor).toBe('#0078d4');
    const replaced = await resolveWith({ theme: { $replace: true, colorScheme: 'dark' } });
    expect(replaced.value.theme?.colorScheme).toBe('dark');
    expect(replaced.value.theme?.accentColor).toBeUndefined();
    expect(replaced.value.theme?.ref).toBeUndefined();
    // The part is not loaded when $replace drops the ref.
    expect(replaced.resolved.parts.some((p) => p.kind === 'theme')).toBe(false);
  });

  it('arrays are replaced; $append and $remove edit them', async () => {
    expect((await resolveWith({ tags: ['x'] })).value.tags).toEqual(['x']);
    expect((await resolveWith({ tags: { $append: ['x', 'y'] } })).value.tags).toEqual(['windows', 'x', 'y']);
    expect((await resolveWith({ tags: { $remove: ['windows'] } })).value.tags).toEqual([]);
    const r = await resolveWith({ cpu: { ref: 'cpu/test-cpu-8c16t', isaExtensions: { $append: ['avx512f'] } } });
    expect(r.value.cpu?.isaExtensions).toEqual(['sse4.2', 'avx2', 'avx512f']);
  });

  it('null deletes the key so the default applies', async () => {
    const r = await resolveWith({ timezone: null, theme: { colorScheme: null } });
    expect(r.value.timezone).toBe('UTC');
    expect(r.value.theme?.colorScheme).toBe('light');
    const chain = r.provenance('timezone')?.chain.map((s) => `${s.layer}:${s.op}`);
    expect(chain).toEqual(['default:default', 'profile:delete', 'extends:set']);
  });

  it('rejects unknown keys and misused directives', async () => {
    await expectProfileError(resolveWith({ thme: {} }), 'SCHEMA');
    await expectProfileError(resolveWith({ theme: { $replace: 'yes' } }), 'SCHEMA');
    await expectProfileError(resolveWith({ tags: { $append: ['a'], $remove: ['b'] } }), 'SCHEMA');
  });

  it('a $append over a non-array is a directive error', async () => {
    const repository = repo({
      profiles: [
        { id: 'screens-int', extends: 'win11-chromium-base', display: { ref: 'display/1080p-100pct', screens: 2 } },
      ],
    });
    await expectProfileError(
      resolveProfile(
        {
          id: 'screens-append',
          extends: 'screens-int',
          display: { screens: { $append: [{ left: 0, top: 0, width: 10, height: 10 }] } },
        },
        { repository },
      ),
      'DIRECTIVE',
    );
  });

  it('launch() overrides sit above the profile', async () => {
    const r = await resolveProfile('win11-chromium-base', {
      repository: repo(),
      overrides: { timezone: 'Asia/Tokyo', theme: { colorScheme: 'dark' } },
    });
    expect(r.value.timezone).toBe('Asia/Tokyo');
    expect(r.provenance('timezone')?.chain[0]?.layer).toBe('override');
    await expectProfileError(
      resolveProfile('win11-chromium-base', { repository: repo(), overrides: { timezon: 'x' } as never }),
      'SCHEMA',
    );
  });
});

describe('defaults, derivation and validation', () => {
  it('fills defaults and derives values from other fields', async () => {
    const r = await resolveProfile(
      {
        id: 'derive',
        extends: 'win11-chromium-base',
        cpu: { ref: 'cpu/test-cpu-8c16t' },
        display: { ref: 'display/1440p-125pct' },
        browser: { version: 'beta' },
      },
      { repository: repo() },
    );
    const v = r.value;
    expect(v.cpu?.hardwareConcurrency).toBe(16);
    expect(v.cpu?.enforceCores).toBe(16);
    expect(v.os.arch).toBe('x64');
    expect(v.browser.channel).toBe('beta');
    expect(v.browser.settings?.languages).toEqual(['en-US']);
    expect(v.input).toEqual({ touch: false, pointer: 'fine', hover: true, pen: false, keyboardLayout: 'en-US' });
    expect(v.display?.orientation).toBe('landscape-primary');
    expect(v.display?.screens).toBe(1);
    expect(v.performance?.refreshRate).toBe(144);
    expect(v.permissions?.prompts).toBe('manual');
    expect(v.automation).toEqual({ protocol: 'auto', agentSignature: { enabled: false } });
    expect(v.schemaVersion).toBe(1);
  });

  it('an explicit value always wins over derivation', async () => {
    const r = await resolveProfile(
      { id: 'explicit', extends: 'win11-chromium-base', cpu: { ref: 'cpu/test-cpu-8c16t', hardwareConcurrency: 8 } },
      { repository: repo() },
    );
    expect(r.value.cpu?.hardwareConcurrency).toBe(8);
    expect(r.value.cpu?.enforceCores).toBe(8);
  });

  it('a resolved profile missing required fields is a schema error', async () => {
    const e = await expectProfileError(
      resolveProfile({ id: 'no-os', browser: { name: 'chrome' } }, { repository: repo() }),
      'SCHEMA',
    );
    expect(e.issues.some((i) => i.path === 'os')).toBe(true);
  });

  it('freezes the result', async () => {
    const r = await resolveProfile('win11-chromium-base', { repository: repo() });
    expect(Object.isFrozen(r.value)).toBe(true);
    expect(Object.isFrozen(r.value.browser)).toBe(true);
  });
});

describe('rules hook', () => {
  it('error findings throw EB_RULE_VIOLATION; warnings are kept', async () => {
    const check = () => [
      { rule: 'test.warn', severity: 'warning' as const, message: 'just a warning' },
      { rule: 'test.err', severity: 'error' as const, path: 'gpu', message: 'broken' },
    ];
    const e = await expectProfileError(
      resolveProfile('win11-chromium-base', { repository: repo(), check }),
      'RULES',
      'EB_RULE_VIOLATION',
    );
    expect(e.message).toContain('test.err');
    const r = await resolveProfile('win11-chromium-base', {
      repository: repo(),
      check: () => [{ rule: 'test.warn', severity: 'warning', message: 'w' }],
    });
    expect(r.rules.findings).toHaveLength(1);
  });
});
