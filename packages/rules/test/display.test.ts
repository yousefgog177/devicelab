import { describe, expect, it } from 'vitest';
import { consistentProfile, display1440p, displayPartFile, outcome, paths, variant } from './fixtures.js';

describe('the display fixture', () => {
  it('comes from the 1440p-125pct record with the Windows 11 available area', () => {
    expect(display1440p.data).toMatchObject({
      physical: { width: 2560, height: 1440 },
      scaleFactor: 1.25,
      css: { width: 2048, height: 1152 },
      avail: { width: 2048, height: 1104 },
      colorDepth: 24,
      gamut: 'srgb',
      hdr: false,
    });
  });
});

describe('display.avail-lt-full', () => {
  it('passes the Windows taskbar layout', () => {
    expect(outcome('display.avail-lt-full', consistentProfile()).status).toBe('passed');
  });

  it('fails an available area equal to the full area on Windows and suggests the taskbar layout', () => {
    const p = variant((d) => {
      if (d.display) d.display.avail = { width: 2048, height: 1152 };
    });
    const o = outcome('display.avail-lt-full', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'display.avail.height': 1104 });
  });

  it('fails an available area larger than the screen on any OS', () => {
    const p = variant((d) => {
      d.os = { name: 'linux', version: '24.04' };
      if (d.display) d.display.avail = { width: 2048, height: 1200 };
    });
    expect(paths(outcome('display.avail-lt-full', p))).toEqual(['display.avail.height', 'display.css.height']);
  });
});

describe('display.scale-offered', () => {
  const ubuntu = (scale: number, physical = { width: 2560, height: 1440 }) =>
    variant((d) => {
      d.os = { name: 'linux', version: '24.04', distribution: 'ubuntu' };
      if (d.display) {
        d.display.scaleFactor = scale;
        d.display.physical = physical;
      }
    });

  it('does not apply on Windows (research covers only the default-scaling table)', () => {
    expect(outcome('display.scale-offered', consistentProfile()).status).toBe('not-applicable');
  });

  it('passes 125% on a 2560x1440 panel under Ubuntu 24.04 (mutter 46)', () => {
    expect(outcome('display.scale-offered', ubuntu(1.25)).status).toBe('passed');
    expect(outcome('display.scale-offered', ubuntu(2)).status).toBe('passed');
  });

  it('fails scales mutter does not offer', () => {
    expect(outcome('display.scale-offered', ubuntu(4.5)).violations[0]?.message).toMatch(/offers scales 1-4/);
    expect(outcome('display.scale-offered', ubuntu(1.375)).violations[0]?.message).toMatch(/not near a 0\.25 step/);
    // 1.1 is near the 1.0 step but gives a fractional logical size.
    expect(outcome('display.scale-offered', ubuntu(1.1)).violations[0]?.message).toMatch(/integral logical size/);
    expect(outcome('display.scale-offered', ubuntu(2, { width: 1366, height: 768 })).status).toBe('failed');
  });

  it('allows only 1x and 2x backing scale factors on macOS', () => {
    const mac = (scale: number) =>
      variant((d) => {
        d.browser = { name: 'safari', version: '27.3' };
        d.os = { name: 'macos', version: '26' };
        if (d.display) d.display.scaleFactor = scale;
      });
    expect(outcome('display.scale-offered', mac(2)).status).toBe('passed');
    expect(outcome('display.scale-offered', mac(1.5)).status).toBe('failed');
  });
});

describe('display.size-matches-scale', () => {
  it('passes 2560x1440 at 125% = 2048x1152 CSS px and devicePixelRatio 1.25', () => {
    expect(outcome('display.size-matches-scale', consistentProfile()).status).toBe('passed');
  });

  it('fails a CSS size that does not follow from the resolution and scale', () => {
    const p = variant((d) => {
      if (d.display) d.display.css = { width: 1920, height: 1080 };
    });
    const o = outcome('display.size-matches-scale', p);
    expect(o.violations[0]?.fix).toEqual({ 'display.css': { width: 2048, height: 1152 } });
  });

  it('fails a devicePixelRatio that is not scale x zoom', () => {
    const p = variant((d) => {
      if (d.browser.settings) d.browser.settings.zoom = 1.1;
    });
    const o = outcome('display.size-matches-scale', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/devicePixelRatio 1\.25 is not scale 1\.25 x zoom 1\.1/);
  });

  it('agrees with every Windows display record in research', () => {
    for (const id of ['1080p-100pct', '1440p-125pct', '4k-150pct']) {
      const part = displayPartFile(id);
      const p = variant((d) => {
        d.display = { ...part.data, ref: `display/${id}` };
      });
      expect(outcome('display.size-matches-scale', p).status, id).toBe('passed');
      expect(outcome('display.avail-lt-full', p).status, id).toBe('passed');
    }
  });
});

describe('display.gamut-hdr', () => {
  it('passes SDR sRGB at 24 bits', () => {
    expect(outcome('display.gamut-hdr', consistentProfile()).status).toBe('passed');
  });

  it('fails colorDepth 30 without HDR in Chromium', () => {
    const p = variant((d) => {
      if (d.display) {
        d.display.colorDepth = 30;
        d.display.pixelDepth = 30;
      }
    });
    const o = outcome('display.gamut-hdr', p);
    expect(o.violations[0]?.fix).toEqual({ 'display.colorDepth': 24, 'display.pixelDepth': 24 });
  });

  it('fails pixelDepth different from colorDepth', () => {
    const p = variant((d) => {
      if (d.display) d.display.pixelDepth = 32;
    });
    expect(paths(outcome('display.gamut-hdr', p))).toEqual(['display.colorDepth', 'display.pixelDepth']);
  });

  it('fails HDR and gamut that contradict the display part', () => {
    const p = variant((d) => {
      if (d.display) {
        d.display.hdr = true;
        d.display.colorDepth = 30;
        d.display.pixelDepth = 30;
        d.display.gamut = 'p3';
      }
    });
    expect(paths(outcome('display.gamut-hdr', p))).toEqual(['display.gamut', 'display.hdr']);
  });
});

describe('display.orientation-matches-size', () => {
  it('passes landscape-primary on a landscape screen', () => {
    expect(outcome('display.orientation-matches-size', consistentProfile()).status).toBe('passed');
  });

  it('fails portrait-primary on a landscape screen', () => {
    const p = variant((d) => {
      if (d.display) d.display.orientation = 'portrait-primary';
    });
    expect(outcome('display.orientation-matches-size', p).violations[0]?.fix).toEqual({
      'display.orientation': 'landscape-primary',
    });
  });
});

describe('display.viewport-within-avail', () => {
  it('passes a viewport inside the available area', () => {
    expect(outcome('display.viewport-within-avail', consistentProfile()).status).toBe('passed');
  });

  it('fails a viewport taller than the available area', () => {
    const p = variant((d) => {
      if (d.display) d.display.viewport = { width: 2048, height: 1152 };
    });
    expect(paths(outcome('display.viewport-within-avail', p))).toEqual(['display.viewport', 'display.avail']);
  });
});
