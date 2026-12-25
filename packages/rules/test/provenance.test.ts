import { describe, expect, it } from 'vitest';
import { inferredLowConfidence, type ProvenanceEntry, type RulesGpu } from '../src/index.js';
import {
  consistentProfile,
  draft,
  gpuPartFile,
  gpuProvenance,
  outcome,
  parts,
  paths,
  rtx5070Ti,
  variant,
} from './fixtures.js';

const WEBGL_PATH = 'gpu.webgl.d3d11.MAX_TEXTURE_SIZE';
const rtx5080 = gpuPartFile('nvidia-rtx-5080');
const partsWith5080 = { ...parts, 'gpu/nvidia-rtx-5080': rtx5080 };

function entryFor(path: string): ProvenanceEntry {
  const p = consistentProfile();
  const e = p.provenance?.[path];
  if (!e) throw new Error(`no provenance for ${path}`);
  return e as ProvenanceEntry;
}

/** A profile on the inferred RTX 5080 part, built the same way as the consistent example. */
function on5080(reference: boolean) {
  return variant((d) => {
    d.reference = reference;
    const gpu: RulesGpu = { ...structuredClone(rtx5080.data), ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11' };
    d.gpu = draft(gpu);
    d.provenance = draft(gpuProvenance(rtx5080));
  });
}

describe('the provenance fixture', () => {
  it('uses the measured RTX 5070 Ti labels unchanged', () => {
    expect(rtx5070Ti.meta?.recordClass).toBe('measured-reference');
    expect(entryFor(WEBGL_PATH).provenance).toBe('measured');
    expect(entryFor('gpu.pci').provenance).toBe('public');
  });
});

describe('provenance.measured-has-capture', () => {
  it('passes measured values with their record and capture context', () => {
    expect(outcome('provenance.measured-has-capture', consistentProfile()).status).toBe('passed');
  });

  it('fails a measured value without capture metadata', () => {
    const p = variant((d) => {
      const e = d.provenance?.[WEBGL_PATH];
      if (e) delete e.validFor;
    });
    const o = outcome('provenance.measured-has-capture', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual([WEBGL_PATH]);
  });

  it('accepts a complete capture block instead of record plus validFor', () => {
    const p = variant((d) => {
      if (!d.provenance) return;
      d.provenance[WEBGL_PATH] = {
        provenance: 'measured',
        capture: {
          captureIds: ['cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859'],
          browser: 'edge',
          browserVersion: '159.0.4402.78',
          os: 'windows',
          osVersion: '10.0.26300',
          driverVersion: '32.0.16.2147',
          backend: 'd3d11',
          date: '2026-12-20',
          reference: false,
        },
      };
    });
    expect(outcome('provenance.measured-has-capture', p).status).toBe('passed');
    const incomplete = variant((d) => {
      if (d.provenance) d.provenance[WEBGL_PATH] = { provenance: 'measured', capture: { browser: 'edge' } };
    });
    expect(outcome('provenance.measured-has-capture', incomplete).status).toBe('failed');
  });

  it('accepts an OS-level value (display, os) measured with only its OS context', () => {
    const AVAIL = 'display.availByLayout.windows-11-default';
    const osOnly = { provenance: 'measured' as const, record: 'research/hardware/display.json#1440p-125pct' };
    const p = variant((d) => {
      if (d.provenance) d.provenance[AVAIL] = { ...osOnly, validFor: { os: ['windows-11-26300'] } };
    });
    expect(outcome('provenance.measured-has-capture', p).status).toBe('passed');
    const byCapture = variant((d) => {
      if (d.provenance)
        d.provenance[AVAIL] = {
          provenance: 'measured',
          capture: { os: 'windows', osVersion: '10.0.26300', date: '2026-12-20' },
        };
    });
    expect(outcome('provenance.measured-has-capture', byCapture).status).toBe('passed');
    const noOs = variant((d) => {
      if (d.provenance) d.provenance[AVAIL] = osOnly;
    });
    expect(paths(outcome('provenance.measured-has-capture', noOs))).toEqual([AVAIL]);
  });

  it('still requires browser and backend for browser-reported values with only an OS context', () => {
    const p = variant((d) => {
      if (d.provenance)
        d.provenance[WEBGL_PATH] = { provenance: 'measured', record: 'x#y', validFor: { os: ['windows-11-26300'] } };
    });
    const o = outcome('provenance.measured-has-capture', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual([WEBGL_PATH]);
  });
});

describe('provenance.inferred-not-measured', () => {
  it('passes the measured part and the correctly labelled inferred part', () => {
    expect(outcome('provenance.inferred-not-measured', consistentProfile()).status).toBe('passed');
    expect(outcome('provenance.inferred-not-measured', on5080(false), { parts: partsWith5080 }).status).toBe('passed');
  });

  it('fails an inferred value relabelled as measured', () => {
    const p = variant((d) => {
      const inferred = rtx5080.provenance?.['data.decisions.d3d11.driverBugWorkarounds'];
      if (d.provenance && inferred)
        d.provenance['gpu.decisions.d3d11.driverBugWorkarounds'] = draft<ProvenanceEntry>({
          ...inferred,
          provenance: 'measured',
        });
    });
    const o = outcome('provenance.inferred-not-measured', p);
    expect(o.violations[0]?.message).toMatch(/derived by inference rule R-GPULIST-EVAL but labelled measured/);
  });

  it('fails inferred values without a method or above 0.9 confidence', () => {
    const p = variant((d) => {
      if (!d.provenance) return;
      d.provenance['gpu.webgl.d3d11'] = {
        provenance: 'inferred',
        confidence: { score: 0.95 },
        method: 'R-ARCH-INHERIT-D3D11CAPS',
      };
      d.provenance['gpu.webgl2.d3d11'] = { provenance: 'inferred', confidence: { score: 0.85 } };
    });
    const messages = outcome('provenance.inferred-not-measured', p).violations.map((v) => v.message);
    expect(messages).toEqual([
      'gpu.webgl.d3d11: inferred with confidence 0.95 above 0.9',
      'gpu.webgl2.d3d11: labelled inferred without an inference rule (method)',
    ]);
  });
});

describe('provenance.inferred-low-confidence (owner decision 5)', () => {
  it('does not apply without inferred values, and passes the inferred RTX 5080 part (all at 0.5 or above)', () => {
    expect(outcome('provenance.inferred-low-confidence', consistentProfile()).status).toBe('not-applicable');
    expect(outcome('provenance.inferred-low-confidence', on5080(false), { parts: partsWith5080 }).status).toBe(
      'passed',
    );
  });

  it('warns for inferred values below confidence 0.5, citing phase0-plan section 3.3 and the owner decision', () => {
    const p = variant((d) => {
      if (!d.provenance) return;
      d.provenance['gpu.webgl.d3d11'] = {
        provenance: 'inferred',
        confidence: { score: 0.45 },
        method: 'R-ARCH-INHERIT-D3D11CAPS',
      };
      d.provenance['gpu.webgl2.d3d11'] = {
        provenance: 'inferred',
        confidence: { score: 0.5 },
        method: 'R-ARCH-INHERIT-D3D11CAPS',
      };
    });
    const o = outcome('provenance.inferred-low-confidence', p);
    expect(o).toMatchObject({ status: 'failed', severity: 'warning' });
    expect(paths(o)).toEqual(['gpu.webgl.d3d11']);
    expect(o.violations[0]?.message).toMatch(/confidence 0\.45, below 0\.5: reported as predicted/);
    expect(inferredLowConfidence.cites).toContain('research/gpu-dataset/phase0-plan.md');
    expect(o.violations[0]?.message).toMatch(/docs\/OWNER-QUESTIONS\.md item 5/);
  });
});

describe('provenance.reference-no-inferred-gpu', () => {
  it('passes a reference profile on the measured RTX 5070 Ti', () => {
    const p = variant((d) => {
      d.reference = true;
    });
    expect(outcome('provenance.reference-no-inferred-gpu', p).status).toBe('passed');
  });

  it('fails a reference profile on the inferred RTX 5080 part', () => {
    const o = outcome('provenance.reference-no-inferred-gpu', on5080(true), { parts: partsWith5080 });
    expect(o.status).toBe('failed');
    expect(o.violations).toHaveLength(2);
    expect(o.violations[0]?.paths).toContain(WEBGL_PATH);
    expect(o.violations[1]).toMatchObject({ paths: ['gpu.ref'] });
  });

  it('does not apply to profiles that are not references', () => {
    expect(outcome('provenance.reference-no-inferred-gpu', on5080(false), { parts: partsWith5080 }).status).toBe(
      'not-applicable',
    );
  });
});

describe('provenance.measured-context-matches', () => {
  it('passes the capture context: Edge 159.0.4402.78, Windows 11 26300, D3D11', () => {
    expect(outcome('provenance.measured-context-matches', consistentProfile()).status).toBe('passed');
  });

  it('warns when measured values are used for a browser they were not captured in', () => {
    const p = variant((d) => {
      d.browser = { name: 'chrome', version: '159.0.8154.112' };
    });
    const o = outcome('provenance.measured-context-matches', p);
    expect(o).toMatchObject({ status: 'failed', severity: 'warning' });
    expect(o.violations[0]?.message).toMatch(/not chrome-159\.0\.8154\.112; report it as predicted/);
  });

  it('warns for another OS build and another ANGLE backend', () => {
    const build = variant((d) => {
      d.os.build = '26100';
    });
    expect(outcome('provenance.measured-context-matches', build).violations[0]?.message).toMatch(
      /not windows-11-26100/,
    );
    const backend = variant((d) => {
      if (d.gpu) d.gpu.backend = 'vulkan';
    });
    const o = outcome('provenance.measured-context-matches', backend);
    expect(o.violations[0]?.message).toMatch(/measured on the d3d11 backend, not vulkan/);
    expect(o.violations[0]?.paths.every((x) => !x.startsWith('gpu.webgpu.'))).toBe(true);
  });
});
