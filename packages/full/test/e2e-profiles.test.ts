/**
 * End to end across the first packages: @devicelab/profiles resolves the example profile (extends, refs, defaults, the
 * built-in rules of @devicelab/rules through the default check), then @devicelab/full plans its launch with the real
 * @devicelab/graphics planner on simulated hosts. Nothing is launched.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Resolution, resolveProfile } from '@devicelab/profiles';
import { type GpuPart, isGpuPart, ReportEntry } from '@devicelab/schema';
import { beforeAll, describe, expect, it } from 'vitest';
import { PINNED } from '../src/data/index.js';
import { planLaunch } from '../src/plan/index.js';
import { fullProfileFromResolved } from '../src/profile.js';
import { entriesFromPlan } from '../src/report.js';
import type { HostInfo, LaunchPlan, PlanEntry } from '../src/types.js';
import { repoRoot } from './fixtures.js';

const PROFILE_ID = 'example-win11-edge-rtx5070ti-1440p';
const GPU_REF = 'gpu/nvidia-rtx-5070-ti';

/**
 * The dataset record the RTX 5070 Ti part is built from: the measured reference record (no longer the pilot). Read from
 * the records file so the test follows a record revision or a re-capture with another browser build.
 */
const referenceRecord = (() => {
  const file = path.join(repoRoot, 'research', 'gpu-dataset', 'records', 'nvidia-blackwell-reference.json');
  const doc = JSON.parse(readFileSync(file, 'utf8')) as { records: { id: string; recordClass: string }[] };
  const rec = doc.records.find((r) => r.recordClass === 'measured-reference' && /rtx-5070-ti/.test(r.id));
  if (!rec) throw new Error('no measured RTX 5070 Ti reference record');
  return rec;
})();

/** The RTX 5070 Ti part's capture host: same PCI ids and driver (part meta.context.driverBranch 32.0.16.2147). */
const rtxHost: HostInfo = {
  os: 'windows',
  osVersion: '10.0.26300',
  arch: 'x64',
  gpu: { vendorId: '0x10de', deviceId: '0x2c05', driverVersion: '32.0.16.2147', d3d11FeatureLevel: '12.1' },
};

/** A Windows 11 host with an Intel Iris Xe GPU (no part: the grid does not know its capabilities). */
const intelHost: HostInfo = {
  os: 'windows',
  osVersion: '10.0.26100',
  arch: 'x64',
  gpu: {
    vendorId: '0x8086',
    deviceId: '0x9a49',
    description: 'Intel(R) Iris(R) Xe Graphics',
    driverVersion: '31.0.101.5186',
    d3d11FeatureLevel: '12.1',
  },
};

/**
 * A synthetic host part for the Intel GPU: the RTX 5070 Ti part's capabilities with Intel PCI ids and a lower texture
 * limit (there is no Intel part in the dataset yet). Only the host-superset check reads it.
 */
function intelHostPart(from: GpuPart): GpuPart {
  const p = structuredClone(from);
  p.id = 'synthetic-intel-iris-xe-host';
  p.data.pci = { vendor: '0x8086', device: '0x9a49' };
  delete p.data.identity;
  delete p.data.decisions;
  for (const api of ['webgl', 'webgl2'] as const) {
    const caps = p.data[api]?.d3d11;
    if (caps) caps.MAX_TEXTURE_SIZE = 8192;
  }
  return p;
}

const entry = (plan: LaunchPlan, field: string): PlanEntry => {
  const e = plan.entries.find((x) => x.field === field);
  if (!e) throw new Error(`no entry for ${field}`);
  return e;
};
const gpuEntries = (plan: LaunchPlan) => plan.entries.filter((e) => e.field.startsWith('gpu.'));

let resolution: Resolution;

beforeAll(async () => {
  resolution = await resolveProfile(PROFILE_ID, { repository: path.join(repoRoot, 'profiles') });
});

describe('resolve with @devicelab/profiles (rules enabled by default)', () => {
  it('resolves the example profile and inlines its parts', () => {
    expect(resolution.id).toBe(PROFILE_ID);
    expect(resolution.value.gpu).toMatchObject({ ref: GPU_REF, backend: 'd3d11', pci: { vendor: '0x10de' } });
    expect(Object.keys(resolution.resolved.partFiles ?? {}).sort()).toEqual([
      'browser/edge',
      'display/1440p-125pct',
      GPU_REF,
      'os/windows-11-26100',
    ]);
    const gpu = resolution.resolved.partFiles?.[GPU_REF];
    expect(isGpuPart(gpu) && gpu.meta.recordClass).toBe(referenceRecord.recordClass);
    expect(isGpuPart(gpu) && gpu.meta.recordId).toBe(referenceRecord.id);
  });

  it('runs the built-in rules: no errors; measured GPU values captured elsewhere are flagged as warnings', () => {
    const findings = resolution.rules.findings;
    expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(findings.length).toBeGreaterThan(0);
    expect(new Set(findings.map((f) => f.rule))).toEqual(new Set(['provenance.measured-context-matches']));
    const messages = findings.map((f) => f.message).join('\n');
    // The reference was captured in Edge 159.0.4402.78 on Windows 11 26300; the profile asks for Edge stable on 26100,
    // which the resolver resolves to the pinned stable build.
    expect(resolution.value.browser).toMatchObject({ version: PINNED.browsers.edge.stable, channel: 'stable' });
    expect(messages).toContain(`not edge-${PINNED.browsers.edge.stable}`);
    expect(messages).toMatch(/measured on windows-11-26300, not windows-11-26100/);
  });

  it('gives the planner view the display in CSS px and the GPU part inlined', () => {
    const view = fullProfileFromResolved(resolution.resolved);
    expect(view.display).toMatchObject({ width: 2048, height: 1152, scaleFactor: 1.25, availHeight: 1104 });
    expect(view.gpu?.part?.meta.recordId).toBe(referenceRecord.id);
    expect(view.gpu?.part?.meta.recordId).toMatch(/^gpurec-nvidia-rtx-5070-ti-/);
  });
});

describe('planLaunch with @devicelab/graphics: host with the same RTX 5070 Ti and driver', () => {
  let plan: LaunchPlan;
  beforeAll(() => {
    plan = planLaunch(resolution.resolved, { host: rtxHost });
  });

  it('chooses the hardware tier: only the backend is selected', () => {
    expect(plan.profileId).toBe(PROFILE_ID);
    expect(plan.browser).toMatchObject({ name: 'edge', chromiumMajor: 159 });
    expect(plan.gpu.tier).toBe('hardware');
    expect(plan.gpu.hostSuperset).toMatchObject({ ok: true, verified: true, failures: [] });
    expect(plan.args).toContain('--use-angle=d3d11');
    // The host's GPU count is not given: the browser's own adapter choice is kept (no force_high_performance_gpu).
    expect(plan.args).not.toContain('--force-high-performance-gpu');
    expect(entry(plan, 'gpu.powerPreference')).toMatchObject({
      mechanism: 'browser-default',
      expected: 'approximate',
      reason: { code: 'unknown-input' },
    });
    expect(plan.args).not.toContain('--disable-gpu-driver-bug-workarounds');
  });

  it('every GPU surface is exact and nothing GPU-related is overlaid', () => {
    expect(gpuEntries(plan).length).toBeGreaterThan(0);
    expect(gpuEntries(plan).filter((e) => e.expected !== 'exact' && e.field !== 'gpu.powerPreference')).toEqual([]);
    expect(plan.gpu.overlay).toBeUndefined();
    // The only page script is the keyboard layout map (input.keyboardLayout), not a GPU one.
    expect(
      plan.cdp.filter(
        (c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && c.fields.some((f) => f.startsWith('gpu.')),
      ),
    ).toEqual([]);
    expect(entry(plan, 'gpu.ref')).toMatchObject({ mechanism: 'host', expected: 'exact', applied: '0x10de:0x2c05' });
    expect(plan.scriptOverlay.some((o) => o.field.startsWith('gpu.'))).toBe(false);
  });

  it('plans the non-GPU sections from the resolved profile', () => {
    expect(entry(plan, 'display.screen').requested).toEqual({ width: 2048, height: 1152 });
    expect(entry(plan, 'timezone').requested).toBe('America/New_York');
    expect(entry(plan, 'memory.deviceMemoryGB').requested).toBe(8);
  });
});

describe('planLaunch with @devicelab/graphics: Intel host', () => {
  let plan: LaunchPlan;
  beforeAll(() => {
    plan = planLaunch(resolution.resolved, { host: intelHost });
  });

  it('chooses the identity tier: decisions applied with Chromium switches', () => {
    expect(plan.gpu.tier).toBe('identity');
    expect(plan.args).toContain('--use-angle=d3d11');
    expect(plan.args).toContain('--disable-gpu-driver-bug-workarounds');
    expect(plan.args).toContain('--exit_on_context_lost');
    expect(entry(plan, 'gpu.ref')).toMatchObject({ mechanism: 'grid', expected: 'approximate' });
  });

  it('reports the identity and capability values no switch changes', () => {
    expect(entry(plan, 'gpu.webgl.unmaskedRenderer')).toMatchObject({
      expected: 'reported',
      mechanism: 'script-override',
      requested: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    });
    // Delivered by the session's own init path (the @devicelab/graphics GPU values script), not delegated.
    expect(entry(plan, 'gpu.webgl.unmaskedRenderer').delegatedTo).toBeUndefined();
    expect(
      plan.cdp.find(
        (c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && c.fields.some((f) => f.startsWith('gpu.')),
      )?.fields,
    ).toContain('gpu.webgl.unmaskedRenderer');
    expect(entry(plan, 'gpu.webgl.unmaskedVendor').expected).toBe('reported');
    expect(entry(plan, 'gpu.webgpu.limits').expected).toBe('reported');
    const overlay = new Map(plan.scriptOverlay.map((o) => [o.field, o.value]));
    expect(overlay.get('gpu.webgl.unmaskedVendor')).toBe('Google Inc. (NVIDIA)');
    expect(plan.summary.reported).toBeGreaterThan(0);
    // Pixels, timing and hardware decode stay the host's.
    expect(entry(plan, 'gpu.render.pixels').expected).toBe('approximate');
  });

  it('runs the host-superset check; without a host part the capability comparison is unverified', () => {
    expect(plan.gpu.hostSuperset).toMatchObject({ ok: true, verified: false, failures: [] });
    expect(plan.gpu.hostSuperset?.unverified.join(' ')).toMatch(/no host part/);
  });

  it('with the host part, the superset check verifies capabilities and clamps what the host cannot back', () => {
    const profilePart = resolution.resolved.partFiles?.[GPU_REF];
    if (!isGpuPart(profilePart) || !intelHost.gpu) throw new Error('fixture');
    const host: HostInfo = { ...intelHost, gpu: { ...intelHost.gpu, part: intelHostPart(profilePart) } };
    const p = planLaunch(resolution.resolved, { host });
    expect(p.gpu.tier).toBe('identity');
    expect(p.gpu.hostSuperset).toMatchObject({ ok: false, verified: true });
    expect(p.gpu.hostSuperset?.failures).toContainEqual(
      expect.objectContaining({ field: 'gpu.webgl.params.MAX_TEXTURE_SIZE', profile: 16384, host: 8192 }),
    );
    expect(entry(p, 'gpu.webgl.params.MAX_TEXTURE_SIZE')).toMatchObject({
      requested: 16384,
      applied: 8192,
      expected: 'approximate',
    });
    expect(p.warnings.some((w) => /not a capability superset/.test(w))).toBe(true);
  });
});

describe('planned report entries (ADR 0010)', () => {
  it('every entry validates against the shared ReportEntry schema, and nothing is exact before evidence', () => {
    for (const host of [rtxHost, intelHost]) {
      const entries = entriesFromPlan(planLaunch(resolution.resolved, { host }));
      for (const [field, e] of Object.entries(entries)) {
        const r = ReportEntry.safeParse(e);
        expect(r.success, `${field}: ${JSON.stringify(r.error?.issues)}`).toBe(true);
      }
      expect(Object.values(entries).filter((e) => e.status === 'exact')).toEqual([]);
      // hardware tier on the RTX host plans whole areas; identity tier on the Intel host plans single values
      expect(entries[host === rtxHost ? 'gpu.webgl' : 'gpu.webgl.params.MAX_TEXTURE_SIZE']).toMatchObject({
        basis: 'measured',
        fidelity: 'approximate',
      });
    }
  });

  it('inferred GPU values of a shipped part are allowed and show as predicted (owner decision 5)', () => {
    const fp = fullProfileFromResolved(resolution.resolved);
    const part5080 = JSON.parse(
      readFileSync(path.join(repoRoot, 'profiles', 'parts', 'gpu', 'nvidia-rtx-5080.json'), 'utf8'),
    ) as GpuPart;
    fp.gpu = { ...fp.gpu, ref: 'gpu/nvidia-rtx-5080', part: part5080 };
    const entries = entriesFromPlan(planLaunch(fp, { host: rtxHost }));
    for (const f of ['gpu.webgl.unmaskedRenderer', 'gpu.webgl.params.MAX_TEXTURE_SIZE', 'gpu.webgpu.limits'])
      expect(entries[f], f).toMatchObject({ basis: 'inferred', fidelity: 'predicted' });
    expect(entries['gpu.webgpu.adapterInfo.vendor']).toMatchObject({ basis: 'public' });
    expect(entries.timezone).toMatchObject({ basis: 'authored', fidelity: 'approximate' });
  });
});
