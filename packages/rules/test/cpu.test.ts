import { describe, expect, it } from 'vitest';
import type { CpuPartData, PartFile, RulesProfile } from '../src/index.js';
import { checkProfile, researchData } from '../src/index.js';
import { type Draft, parts, readResearch, variant } from './fixtures.js';

// The generated CPU part (read only), as the resolver would hand it to the rules.
const ultra7 = readResearch<PartFile<CpuPartData>>('profiles/parts/cpu/intel-core-ultra-7-155h.json');
const cpuParts: Readonly<Record<string, PartFile>> = { ...parts, 'cpu/intel-core-ultra-7-155h': ultra7 };

/** The consistent example on the Core Ultra 7 155H: cpu section = part data + hardwareConcurrency; UA-CH as measured. */
function cpuProfile(mutate: (p: Draft<RulesProfile>) => void = () => {}): RulesProfile {
  return variant((d) => {
    d.cpu = { ...structuredClone(ultra7.data), ref: 'cpu/intel-core-ultra-7-155h', hardwareConcurrency: 22 };
    d.os.arch = 'x64';
    d.browser.userAgent = { clientHints: { platform: 'Windows', architecture: 'x86', bitness: '64', wow64: false } };
    mutate(d);
  });
}

function run(rule: string, profile: RulesProfile) {
  const first = checkProfile(profile, { parts: cpuParts, only: [rule] }).outcomes[0];
  if (!first) throw new Error(`rule ${rule} did not run`);
  return first;
}

const CPU_RULES = ['hw.arch-matches-cpu', 'hw.concurrency-within-threads', 'hw.hybrid-sum'];

describe('CPU rules on the consistent Core Ultra 7 155H example', () => {
  it('uses the generated part: 16 cores = 6 P + 10 E, 22 threads, x64', () => {
    expect(ultra7.data).toMatchObject({
      cores: 16,
      threads: 22,
      arch: 'x64',
      hybrid: { performance: 6, efficiency: 10 },
    });
  });

  it('passes every CPU rule, also when only the ref is given (values read from the part)', () => {
    const full = checkProfile(cpuProfile(), { parts: cpuParts, only: CPU_RULES });
    expect(full.outcomes.map((o) => [o.rule, o.status])).toEqual(CPU_RULES.map((r) => [r, 'passed']));
    const refOnly = cpuProfile((d) => {
      d.cpu = { ref: 'cpu/intel-core-ultra-7-155h', hardwareConcurrency: 22 };
    });
    const r = checkProfile(refOnly, { parts: cpuParts, only: CPU_RULES });
    expect(r.outcomes.map((o) => o.status)).toEqual(['passed', 'passed', 'passed']);
  });

  it('adds no hardware violation when the whole built-in rule set runs', () => {
    const result = checkProfile(cpuProfile(), { parts: cpuParts });
    expect(result.violations.filter((v) => v.category === 'hardware')).toEqual([]);
  });
});

describe('hw.concurrency-within-threads', () => {
  const RULE = 'hw.concurrency-within-threads';

  it('fails more than the part’s 22 threads and suggests the thread count', () => {
    const o = run(
      RULE,
      cpuProfile((d) => {
        d.cpu = { ref: 'cpu/intel-core-ultra-7-155h', hardwareConcurrency: 24 };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]).toMatchObject({
      paths: ['cpu.hardwareConcurrency'],
      fix: { 'cpu.hardwareConcurrency': 22 },
    });
    expect(o.violations[0]?.message).toMatch(/24 exceeds the CPU's 22 logical threads/);
  });

  it('allows a lower value (the spec lets the UA report fewer)', () => {
    expect(researchData.cpu.hardwareConcurrency.uaMayLower).toBe(true);
    const o = run(
      RULE,
      cpuProfile((d) => {
        if (d.cpu) d.cpu.hardwareConcurrency = 8;
      }),
    );
    expect(o.status).toBe('passed');
  });

  it('Safari: only 4 or 8 (BCD note), within the threads', () => {
    const safari = (hc: number, threads = 22) =>
      cpuProfile((d) => {
        d.browser = { name: 'safari', version: '27.3' };
        d.os = { name: 'macos', version: '16', arch: 'x64' };
        if (d.cpu) {
          d.cpu.hardwareConcurrency = hc;
          d.cpu.threads = threads;
        }
      });
    expect(run(RULE, safari(8)).status).toBe('passed');
    const o = run(RULE, safari(22));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'cpu.hardwareConcurrency': 8 });
    expect(o.violations[0]?.message).toMatch(/one of 4, 8/);
    expect(run(RULE, safari(8, 6)).violations[0]?.fix).toEqual({ 'cpu.hardwareConcurrency': 4 });
  });

  it('Firefox 162: dom.maxHardwareConcurrency caps the value at 128', () => {
    const ff = (version: string) =>
      cpuProfile((d) => {
        d.browser = { name: 'firefox', version };
        d.cpu = { vendor: 'x', model: 'y', cores: 96, threads: 192, hardwareConcurrency: 192 };
      });
    const o = run(RULE, ff('162.0.1'));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'cpu.hardwareConcurrency': 128 });
    expect(o.violations[0]?.message).toMatch(/dom\.maxHardwareConcurrency = 128/);
    // Research pins the pref at Firefox 162 only; other versions get the threads bound alone.
    expect(run(RULE, ff('150.0')).status).toBe('passed');
  });

  it('does not apply without hardwareConcurrency; passes when the thread count is unknown', () => {
    expect(
      run(
        RULE,
        cpuProfile((d) => {
          d.cpu = { ref: 'cpu/intel-core-ultra-7-155h' };
        }),
      ).status,
    ).toBe('not-applicable');
    expect(
      run(
        RULE,
        cpuProfile((d) => {
          d.cpu = { hardwareConcurrency: 16 };
        }),
      ).status,
    ).toBe('passed');
  });
});

describe('hw.hybrid-sum', () => {
  const RULE = 'hw.hybrid-sum';

  it('fails when performance + efficiency differs from the cores', () => {
    const o = run(
      RULE,
      cpuProfile((d) => {
        if (d.cpu) d.cpu.hybrid = { performance: 6, efficiency: 8 };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual(['cpu.hybrid', 'cpu.cores']);
    expect(o.violations[0]?.message).toMatch(/6 performance \+ 8 efficiency cores = 14, not the 16 cores/);
  });

  it('fails thread counts that no per-core-type SMT gives (16, 22, 26, 32 fit 6P + 10E)', () => {
    const withThreads = (threads: number) =>
      cpuProfile((d) => {
        if (d.cpu) d.cpu.threads = threads;
        if (d.cpu) d.cpu.hardwareConcurrency = Math.min(threads, 16);
      });
    for (const ok of [16, 22, 26, 32]) expect(run(RULE, withThreads(ok)).status, String(ok)).toBe('passed');
    for (const bad of [15, 20, 24, 33]) {
      const o = run(RULE, withThreads(bad));
      expect(o.status, String(bad)).toBe('failed');
      expect(o.violations[0]?.message).toMatch(/expected one of 16, 22, 26, 32/);
    }
  });

  it('checks a non-hybrid part as one core type (i7-1165G7: 4 cores, 8 threads)', () => {
    const i7 = readResearch<PartFile<CpuPartData>>('profiles/parts/cpu/intel-core-i7-1165g7.json');
    const p = (threads: number) =>
      variant((d) => {
        d.cpu = { ...structuredClone(i7.data), threads };
      });
    expect(run(RULE, p(8)).status).toBe('passed');
    expect(run(RULE, p(4)).status).toBe('passed');
    expect(run(RULE, p(6)).status).toBe('failed');
  });
});

describe('hw.arch-matches-cpu', () => {
  const RULE = 'hw.arch-matches-cpu';

  it('bundles the UA-CH buckets, checked against the measured Windows x64 browsers', () => {
    expect(researchData.cpu.uaClientHints.osArch.x64).toEqual({ architecture: 'x86', bitness: '64' });
    expect(researchData.cpu.uaClientHints.architectures).toEqual(['x86', 'arm']);
  });

  it('fails an arm64 OS on the x64 CPU, and allows a 32-bit x86 OS on it', () => {
    const o = run(
      RULE,
      cpuProfile((d) => {
        d.os.arch = 'arm64';
        d.browser.userAgent = undefined;
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]).toMatchObject({ paths: ['os.arch', 'cpu.arch'], fix: { 'os.arch': 'x64' } });
    const x86 = cpuProfile((d) => {
      d.os.arch = 'x86';
      d.browser.userAgent = { clientHints: { architecture: 'x86', bitness: '32' } };
    });
    expect(run(RULE, x86).status).toBe('passed');
  });

  it('fails UA-CH architecture or bitness that contradict the OS architecture', () => {
    const o = run(
      RULE,
      cpuProfile((d) => {
        d.browser.userAgent = { clientHints: { architecture: 'arm', bitness: '32' } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations.map((v) => v.fix)).toEqual([
      { 'browser.userAgent.clientHints.architecture': 'x86' },
      { 'browser.userAgent.clientHints.bitness': '64' },
    ]);
  });

  it('allows empty UA-CH values (the UA may withhold them)', () => {
    const p = cpuProfile((d) => {
      d.browser.userAgent = { clientHints: { architecture: '', bitness: '' } };
    });
    expect(run(RULE, p).status).toBe('passed');
  });

  it('fails wow64 outside 64-bit Windows', () => {
    const o = run(
      RULE,
      cpuProfile((d) => {
        d.os = { name: 'linux', version: '24.04', arch: 'x64', distribution: 'ubuntu' };
        d.browser.userAgent = { clientHints: { architecture: 'x86', bitness: '64', wow64: true } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'browser.userAgent.clientHints.wow64': false });
  });

  it('reads the OS architecture from the CPU when os.arch is unset', () => {
    const o = run(
      RULE,
      cpuProfile((d) => {
        d.os.arch = undefined;
        d.browser.userAgent = { clientHints: { architecture: 'arm' } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/os\.arch x64/);
  });
});
