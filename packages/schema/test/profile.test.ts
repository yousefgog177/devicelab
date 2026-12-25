import { describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  DeviceLabError,
  migrateProfile,
  PartFile,
  Profile,
  ProfileLayer,
  ResolvedProfileValue,
} from '../src/index.js';

describe('Profile (file / layer form)', () => {
  it('accepts the plans/03 section 1 example shape, minus out-of-repo refs', () => {
    const r = Profile.safeParse({
      id: 'win11-edge-stable-rtx3060-1440p',
      extends: 'win11-chromium-base',
      description: 'Windows 11 laptop',
      tags: ['desktop', 'windows', 'm1'],
      browser: {
        name: 'edge',
        version: 'stable',
        channel: 'stable',
        settings: {
          thirdPartyCookies: 'default',
          trackingPrevention: 'balanced',
          zoom: 1.0,
          autoplay: 'default',
          languages: ['en-US', 'en'],
        },
      },
      os: { name: 'windows', version: '11', build: '26100', arch: 'x64' },
      cpu: { ref: 'cpu/intel-core-i7-12700h' },
      gpu: { ref: 'gpu/nvidia-rtx-3060-laptop', backend: 'd3d11', powerPreference: 'high-performance' },
      display: { ref: 'display/1440p-125pct', screens: 1 },
      memory: { deviceMemoryGB: 8, enforceGB: 16 },
      locale: 'en-US',
      timezone: 'Europe/Berlin',
      input: { touch: false, pointer: 'fine', hover: true, keyboardLayout: 'en-US' },
      fonts: { ref: 'fonts/windows-11-26100' },
      theme: {
        ref: 'theme/windows-11-chromium',
        colorScheme: 'light',
        contrast: 'no-preference',
        reducedMotion: false,
      },
      network: { ref: 'network/default', shaping: { preset: 'cable' } },
      permissions: { geolocation: 'prompt', notifications: 'denied', camera: 'granted' },
      devices: { cameras: ['camera/integrated-hd'], microphones: ['mic/array'], authenticators: [] },
      performance: { cpuThrottle: 'calibrated', clock: 'real' },
      automation: {
        protocol: 'auto',
        sessionBehaviour: 'ordinary',
        variations: 'seed',
        variationsSeed: 'seeds/chrome-131-stable.json',
        agentSignature: {
          enabled: false,
          keyRef: 'keys/devicelab-ci.jwk',
          signatureAgent: 'https://ci.example.test/.well-known/http-message-signatures-directory',
        },
      },
      sources: ['sources/2027-01-cpu-intel.json', 'sources/2027-01-gpuinfo.json'],
    });
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });

  it('accepts merge directives and null deletions', () => {
    const r = Profile.safeParse({
      id: 'abc',
      theme: { $replace: true, colorScheme: 'dark' },
      tags: { $append: ['x'] },
      browser: { settings: { languages: { $remove: ['en'] } } },
      gpu: null,
      memory: { diskGB: null },
    });
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });

  it('rejects unknown keys (typos), at every level', () => {
    expect(Profile.safeParse({ id: 'abc', thmee: {} }).success).toBe(false);
    expect(Profile.safeParse({ id: 'abc', theme: { colorSchem: 'dark' } }).success).toBe(false);
    expect(Profile.safeParse({ id: 'abc', browser: { settings: { zooom: 1 } } }).success).toBe(false);
  });

  it('rejects bad ids, refs of the wrong kind and bad directives', () => {
    expect(Profile.safeParse({ id: 'AB' }).success).toBe(false);
    expect(Profile.safeParse({}).success).toBe(false);
    expect(Profile.safeParse({ id: 'abc', gpu: { ref: 'cpu/x-y-z' } }).success).toBe(false);
    expect(Profile.safeParse({ id: 'abc', theme: { $replace: false } }).success).toBe(false);
    expect(Profile.safeParse({ id: 'abc', tags: { $append: 'x' } }).success).toBe(false);
  });

  it('ProfileLayer has no file-only keys', () => {
    expect(ProfileLayer.safeParse({ locale: 'de-DE' }).success).toBe(true);
    expect(ProfileLayer.safeParse({ id: 'abc' }).success).toBe(false);
    expect(ProfileLayer.safeParse({ extends: 'abc' }).success).toBe(false);
  });

  it('accepts every deviceMemory value some browser version reports (D-009) and nothing else', () => {
    for (const v of [0.25, 0.5, 1, 2, 4, 8, 16, 32]) {
      expect(ProfileLayer.safeParse({ memory: { deviceMemoryGB: v } }).success).toBe(true);
    }
    for (const v of [3, 64, 0]) expect(ProfileLayer.safeParse({ memory: { deviceMemoryGB: v } }).success).toBe(false);
  });

  it('keeps the TLS fields of D-007 (rules decide per version)', () => {
    expect(
      ProfileLayer.safeParse({
        network: { tls: { minVersion: '1.2', maxVersion: '1.3', postQuantumKeyAgreement: 'on' } },
      }).success,
    ).toBe(true);
  });

  it('accepts provenance on values written in a profile', () => {
    const r = Profile.safeParse({
      id: 'abc',
      memory: { deviceMemoryGB: 8 },
      provenance: {
        'memory.deviceMemoryGB': {
          record: 'sources/2027-01-ram.json',
          provenance: 'public',
          confidence: { band: 'high', score: 0.9 },
        },
      },
    });
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    const bad = Profile.safeParse({
      id: 'abc',
      provenance: {
        memory: { record: 'x', provenance: 'inferred', confidence: { band: 'high', score: 0.9 } }, // no method
      },
    });
    expect(bad.success).toBe(false);
  });
});

describe('ResolvedProfileValue', () => {
  const base = {
    id: 'abc',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    tags: [],
    sources: [],
    browser: { name: 'chrome', version: 'stable' },
    os: { name: 'windows', version: '11' },
    locale: 'en-US',
    timezone: 'UTC',
  };
  it('requires the required keys', () => {
    expect(ResolvedProfileValue.safeParse(base).success).toBe(true);
    expect(ResolvedProfileValue.safeParse({ ...base, browser: { version: 'stable' } }).success).toBe(false);
    expect(ResolvedProfileValue.safeParse({ ...base, os: { name: 'windows' } }).success).toBe(false);
    expect(ResolvedProfileValue.safeParse({ ...base, locale: undefined }).success).toBe(false);
  });
  it('does not accept directives', () => {
    expect(ResolvedProfileValue.safeParse({ ...base, tags: { $append: ['x'] } }).success).toBe(false);
    expect(ResolvedProfileValue.safeParse({ ...base, theme: { $replace: true } }).success).toBe(false);
  });
});

describe('generic parts', () => {
  it('accepts a hand-written part with a record-only provenance entry', () => {
    const r = PartFile.safeParse({
      kind: 'display',
      id: '1080p-100pct',
      version: 1,
      data: { width: 1920, height: 1080, scaleFactor: 1 },
      provenance: { data: { record: 'example:hand-written' } },
      meta: { status: 'example' },
    });
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });
  it('rejects parts missing required data, of unknown kinds or with bad provenance keys', () => {
    expect(PartFile.safeParse({ kind: 'display', id: 'abc', version: 1, data: { width: 1 } }).success).toBe(false);
    expect(PartFile.safeParse({ kind: 'printer', id: 'abc', version: 1, data: {} }).success).toBe(false);
    expect(
      PartFile.safeParse({
        kind: 'os',
        id: 'abc',
        version: 1,
        data: { name: 'linux', version: '24.04' },
        provenance: { 'name.x': { record: 'r' } },
      }).success,
    ).toBe(false);
  });
});

describe('migrateProfile', () => {
  it('passes current profiles through and refuses newer ones', () => {
    const p = { id: 'abc', schemaVersion: 1 };
    expect(migrateProfile(p)).toBe(p);
    expect(() => migrateProfile({ id: 'abc', schemaVersion: 99 })).toThrow(DeviceLabError);
  });
});
