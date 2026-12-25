// CPU: hw.* rules on the cpu section (plans/03 §1.3, §1.4 and §6).

import type { ConcurrencyClamp, UaArch } from '../data.js';
import { defineRule, type RuleContext } from '../engine.js';
import type { CpuPartData, RulesProfile } from '../types.js';

/** CPU facts a rule compares: the resolved section's values, else the referenced part's. */
export interface CpuFacts {
  readonly cores?: number | undefined;
  readonly threads?: number | undefined;
  readonly arch?: string | undefined;
  readonly hybrid?: { readonly performance: number; readonly efficiency: number } | undefined;
}

export function cpuFacts(p: RulesProfile, ctx: RuleContext): CpuFacts {
  const section = p.cpu;
  if (section === undefined) return {};
  const ref = section.ref;
  const part: Partial<CpuPartData> = (ref === undefined ? undefined : ctx.part(ref)?.data) ?? {};
  return {
    cores: section.cores ?? part.cores,
    threads: section.threads ?? part.threads,
    arch: section.arch ?? part.arch,
    hybrid: section.hybrid ?? part.hybrid,
  };
}

/** Numeric dotted-version comparison (`27.3` vs `15.4`); undefined when either is not numeric. */
function compareVersions(a: string, b: string): number | undefined {
  if (!/^\d+(\.\d+)*$/.test(a) || !/^\d+(\.\d+)*$/.test(b)) return undefined;
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The clamp research records for the profile's browser version, if any. */
export function concurrencyClamp(p: RulesProfile, ctx: RuleContext): ConcurrencyClamp | undefined {
  return ctx.data.cpu.hardwareConcurrency.clamps.find((c) => {
    if (c.browser !== p.browser.name) return false;
    if (c.kind === 'values') return (compareVersions(p.browser.version, c.fromVersion) ?? -1) >= 0;
    return Number(/^(\d+)/.exec(p.browser.version)?.[1]) === c.major;
  });
}

export const concurrencyWithinThreads = defineRule({
  id: 'hw.concurrency-within-threads',
  category: 'hardware',
  severity: 'error',
  title:
    '`hardwareConcurrency` is at most the CPU part’s logical threads, within the clamps research records per browser',
  cites: [
    'https://html.spec.whatwg.org/multipage/workers.html#dom-navigator-hardwareconcurrency',
    'research/specs/hardware-concurrency.json',
    'research/browsers/gecko-prefs.json',
    'research/hardware/cpu.json',
    'profiles/parts/cpu/*.json#threads',
  ],
  appliesTo: (p) => p.cpu?.hardwareConcurrency !== undefined,
  check(p, report, ctx) {
    const value = p.cpu?.hardwareConcurrency as number;
    const { threads } = cpuFacts(p, ctx);
    const clamp = concurrencyClamp(p, ctx);
    const path = 'cpu.hardwareConcurrency';

    if (clamp?.kind === 'values') {
      // The browser reports only these values; of them, those within the threads (the smallest when none is).
      const within = threads === undefined ? clamp.values : clamp.values.filter((v) => v <= threads);
      const allowed = within.length > 0 ? within : [Math.min(...clamp.values)];
      if (!allowed.includes(value)) {
        report.fail(
          path,
          `${p.browser.name} ${p.browser.version} reports hardwareConcurrency as one of ${allowed.join(', ')}${threads === undefined ? '' : ` for a ${threads}-thread CPU`}, not ${value} (${clamp.basis})`,
          { fix: { [path]: Math.max(...allowed) } },
        );
      }
      return;
    }

    const limits: { max: number; why: string }[] = [];
    if (threads !== undefined) limits.push({ max: threads, why: `the CPU's ${threads} logical threads` });
    if (clamp?.kind === 'max') limits.push({ max: clamp.max, why: `${p.browser.name}'s cap (${clamp.basis})` });
    const broken = limits.filter((l) => value > l.max);
    if (broken.length > 0) {
      const max = Math.min(...limits.map((l) => l.max));
      report.fail(path, `${value} exceeds ${broken.map((l) => l.why).join(' and ')}`, { fix: { [path]: max } });
    }
  },
});

export const hybridSum = defineRule({
  id: 'hw.hybrid-sum',
  category: 'hardware',
  severity: 'error',
  title:
    'Performance plus efficiency cores equal the core count, and the thread count follows SMT on or off per core type',
  cites: ['research/hardware/cpu.json', 'profiles/parts/cpu/*.json#hybrid'],
  appliesTo: (p, ctx) => {
    const f = cpuFacts(p, ctx);
    return f.hybrid !== undefined || (f.cores !== undefined && f.threads !== undefined);
  },
  check(p, report, ctx) {
    const { cores, threads, hybrid } = cpuFacts(p, ctx);
    if (hybrid !== undefined && cores !== undefined && hybrid.performance + hybrid.efficiency !== cores) {
      report.fail(
        ['cpu.hybrid', 'cpu.cores'],
        `${hybrid.performance} performance + ${hybrid.efficiency} efficiency cores = ${hybrid.performance + hybrid.efficiency}, not the ${cores} cores`,
      );
      return;
    }
    if (cores === undefined || threads === undefined) return;
    // Each core runs one thread, or two with SMT; SMT is on or off for a whole core type.
    const types = hybrid === undefined ? [cores] : [hybrid.performance, hybrid.efficiency].filter((n) => n > 0);
    const allowed = new Set<number>([cores]);
    for (const n of types) for (const t of [...allowed]) allowed.add(t + n);
    if (!allowed.has(threads)) {
      const options = [...allowed].sort((a, b) => a - b).join(', ');
      const shape =
        hybrid === undefined
          ? `${cores} cores`
          : `${hybrid.performance} performance + ${hybrid.efficiency} efficiency cores`;
      report.fail(
        ['cpu.threads', 'cpu.cores'],
        `${threads} threads do not fit ${shape} with SMT on or off per core type (expected one of ${options})`,
      );
    }
  },
});

function uaArch(arch: string | undefined, ctx: RuleContext): UaArch | undefined {
  return arch === undefined ? undefined : ctx.data.cpu.uaClientHints.osArch[arch];
}

export const archMatchesCpu = defineRule({
  id: 'hw.arch-matches-cpu',
  category: 'hardware',
  severity: 'error',
  title: 'OS architecture runs on the CPU, and UA-CH architecture, bitness and wow64 match the OS architecture',
  cites: [
    'https://wicg.github.io/ua-client-hints/#dom-uadatavalues-architecture',
    'https://wicg.github.io/ua-client-hints/#dom-uadatavalues-bitness',
    'https://wicg.github.io/ua-client-hints/#user-agent-model',
    'research/specs/value-rules.curated.json',
    'research/specs/ua-client-hints.json',
    'research/gpu-dataset/pilot/ua-ch-dev-host-2026-12-25.json',
    'research/hardware/cpu.json',
  ],
  appliesTo: (p, ctx) => {
    const ch = p.browser.userAgent?.clientHints;
    const hasCh = ch?.architecture !== undefined || ch?.bitness !== undefined || ch?.wow64 === true;
    const cpuArch = cpuFacts(p, ctx).arch;
    return (cpuArch !== undefined && p.os.arch !== undefined) || (hasCh && (p.os.arch ?? cpuArch) !== undefined);
  },
  check(p, report, ctx) {
    const cpuArch = cpuFacts(p, ctx).arch;
    const osArch = p.os.arch ?? cpuArch;
    const cpu = uaArch(cpuArch, ctx);
    const os = uaArch(osArch, ctx);

    // A 32-bit OS runs on a 64-bit CPU of the same family; nothing runs across families or on fewer bits.
    if (
      p.os.arch !== undefined &&
      cpu &&
      os &&
      (cpu.architecture !== os.architecture || Number(os.bitness) > Number(cpu.bitness))
    ) {
      report.fail(['os.arch', 'cpu.arch'], `os.arch ${p.os.arch} does not run on a ${cpuArch} CPU`, {
        fix: { 'os.arch': cpuArch },
      });
      return;
    }

    const ch = p.browser.userAgent?.clientHints;
    if (!ch || !os) return;
    // An empty string is allowed: the spec lets a UA withhold the value.
    if (ch.architecture !== undefined && ch.architecture !== '' && ch.architecture !== os.architecture) {
      report.fail(
        'browser.userAgent.clientHints.architecture',
        `UA-CH architecture "${ch.architecture}" does not match os.arch ${osArch} (bucketed as "${os.architecture}")`,
        { fix: { 'browser.userAgent.clientHints.architecture': os.architecture } },
      );
    }
    if (ch.bitness !== undefined && ch.bitness !== '' && ch.bitness !== os.bitness) {
      report.fail(
        'browser.userAgent.clientHints.bitness',
        `UA-CH bitness "${ch.bitness}" does not match os.arch ${osArch} (${os.bitness}-bit)`,
        { fix: { 'browser.userAgent.clientHints.bitness': os.bitness } },
      );
    }
    if (ch.wow64 === true && (p.os.name !== 'windows' || os.bitness !== '64')) {
      report.fail(
        'browser.userAgent.clientHints.wow64',
        `UA-CH wow64 means a ${ctx.data.cpu.uaClientHints.wow64}; the profile is ${p.os.name} ${osArch}`,
        { fix: { 'browser.userAgent.clientHints.wow64': false } },
      );
    }
  },
});

export const cpuRules = [concurrencyWithinThreads, hybridSum, archMatchesCpu];
