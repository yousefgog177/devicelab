/**
 * The lite read-back probe: reads, inside a page's window realm, the values the plan says the page observes, keyed by
 * report field. The session compares them with the plan to write evidence records (ADR 0010 section 4), as full
 * mode's read-back does over CDP (packages/full/src/session/probe.ts).
 *
 * Caveat: L1 has no isolated world, so the probe runs in the page's main world; a page that replaced a global before
 * the probe runs changes what the probe reads.
 */

export interface ProbeSpec {
  webgl1Params: string[];
  webgl2Params: string[];
  /** WebGL 2 renderbuffer internal formats to read sample counts for. */
  renderbufferFormats: string[];
}

/** Runs inside the page (serialised by `Page.evaluate`); must not close over anything. */
export function liteProbe(spec: ProbeSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const g = globalThis as unknown as Window & typeof globalThis & Record<string, unknown>;
  const nav = g.navigator as Navigator & Record<string, unknown>;
  const mm = (q: string) => g.matchMedia(q).matches;
  const plain = (v: unknown): unknown =>
    ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : Array.isArray(v) ? Array.from(v) : v;
  const uad = nav.userAgentData as { brands: unknown[]; mobile: boolean; platform: string } | undefined;
  out['browser.userAgent'] = uad
    ? {
        string: nav.userAgent,
        userAgentData: {
          brands: uad.brands.map((b) => ({ ...(b as object) })),
          mobile: uad.mobile,
          platform: uad.platform,
        },
      }
    : { string: nav.userAgent };
  out['browser.settings.languages'] = Array.from(nav.languages);
  out['cpu.hardwareConcurrency'] = nav.hardwareConcurrency;
  out['memory.deviceMemoryGB'] = nav.deviceMemory;
  out['input.touch'] = nav.maxTouchPoints;
  out['display.screen'] = { width: g.screen.width, height: g.screen.height };
  const sc = g.screen as Screen & { availLeft: number; availTop: number };
  out['display.availableArea'] = {
    availWidth: sc.availWidth,
    availHeight: sc.availHeight,
    availLeft: sc.availLeft,
    availTop: sc.availTop,
  };
  out['display.colorDepth'] = { colorDepth: g.screen.colorDepth, pixelDepth: g.screen.pixelDepth };
  // The orientation type, as full mode's probe reads it, so both engines report the same value.
  out['display.orientation'] = g.screen.orientation?.type ?? null;
  out['display.scaleFactor'] = g.devicePixelRatio;
  out['display.viewport'] = {
    innerWidth: g.innerWidth,
    innerHeight: g.innerHeight,
    outerWidth: g.outerWidth,
    outerHeight: g.outerHeight,
  };
  out['display.gamut'] = mm('(color-gamut: rec2020)') ? 'rec2020' : mm('(color-gamut: p3)') ? 'p3' : 'srgb';
  out['display.hdr'] = mm('(dynamic-range: high)');
  out['theme.colorScheme'] = mm('(prefers-color-scheme: dark)') ? 'dark' : 'light';
  out['theme.contrast'] = ['more', 'less', 'custom'].find((c) => mm(`(prefers-contrast: ${c})`)) ?? 'no-preference';
  out['theme.reducedMotion'] = mm('(prefers-reduced-motion: reduce)');
  out['theme.reducedTransparency'] = mm('(prefers-reduced-transparency: reduce)');
  out['theme.forcedColors'] = mm('(forced-colors: active)') ? 'active' : 'none';
  out['theme.invertedColors'] = mm('(inverted-colors: inverted)');
  out['input.pointer'] = ['fine', 'coarse', 'none'].find((p) => mm(`(pointer: ${p})`));
  out['input.hover'] = mm('(hover: hover)');
  const o = Intl.DateTimeFormat().resolvedOptions();
  out.locale = o.locale;
  // The zone, when Date local time agrees with Intl's offsets for it (January and July: both sides of DST).
  const zone = o.timeZone;
  const offsetFromIntl = (t: number): number => {
    const name =
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
        .formatToParts(t)
        .find((p) => p.type === 'timeZoneName')?.value ?? '';
    const m = /GMT([+-])(\d\d):(\d\d)/.exec(name);
    return m ? (m[1] === '-' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  };
  const year = new Date().getUTCFullYear();
  const samples = [Date.UTC(year, 0, 15, 12), Date.UTC(year, 6, 15, 12)];
  const dateOffsets = samples.map((t) => new Date(t).getTimezoneOffset());
  const intlOffsets = samples.map(offsetFromIntl);
  out.timezone = dateOffsets.every((x, i) => x === intlOffsets[i])
    ? zone
    : { timeZone: zone, dateOffsets, intlOffsets };

  const readGl = (kind: 'webgl' | 'webgl2', field: 'webgl' | 'webgl2', params: string[]) => {
    const canvas = g.document.createElement('canvas');
    const gl = canvas.getContext(kind) as (WebGLRenderingContext & Record<string, unknown>) | null;
    if (!gl) return;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info') as Record<string, number> | null;
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic') as Record<string, number> | null;
    const draw = kind === 'webgl' ? (gl.getExtension('WEBGL_draw_buffers') as Record<string, number> | null) : null;
    const timer = gl.getExtension(kind === 'webgl' ? 'EXT_disjoint_timer_query' : 'EXT_disjoint_timer_query_webgl2') as
      | (Record<string, number> & { getQueryEXT?: (t: number, p: number) => unknown })
      | null;
    if (kind === 'webgl' && dbg) {
      out['gpu.webgl.unmaskedVendor'] = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL as number);
      out['gpu.webgl.unmaskedRenderer'] = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL as number);
    }
    if (kind === 'webgl') {
      out['gpu.webgl.vendor'] = gl.getParameter(gl.VENDOR);
      out['gpu.webgl.renderer'] = gl.getParameter(gl.RENDERER);
    }
    for (const name of params) {
      let v: unknown;
      if (name === 'MAX_TEXTURE_MAX_ANISOTROPY_EXT') v = aniso ? gl.getParameter(aniso[name] as number) : null;
      else if (name === 'MAX_DRAW_BUFFERS_WEBGL' || name === 'MAX_COLOR_ATTACHMENTS_WEBGL')
        v = draw ? gl.getParameter(draw[name] as number) : null;
      else if (name === 'QUERY_COUNTER_BITS_TIME_ELAPSED') {
        if (!timer) v = null;
        else if (kind === 'webgl')
          v = timer.getQueryEXT?.(timer.TIME_ELAPSED_EXT as number, timer.QUERY_COUNTER_BITS_EXT as number);
        else
          v = (gl as unknown as WebGL2RenderingContext).getQuery(
            timer.TIME_ELAPSED_EXT as number,
            timer.QUERY_COUNTER_BITS_EXT as number,
          );
      } else v = typeof gl[name] === 'number' ? gl.getParameter(gl[name] as number) : undefined;
      out[`gpu.${field}.params.${name}`] = plain(v);
    }
    out[`gpu.${field}.extensions`] = Array.from(gl.getSupportedExtensions() ?? []);
    const precision: Record<string, number[]> = {};
    for (const shader of ['VERTEX_SHADER', 'FRAGMENT_SHADER']) {
      for (const p of ['LOW_FLOAT', 'MEDIUM_FLOAT', 'HIGH_FLOAT', 'LOW_INT', 'MEDIUM_INT', 'HIGH_INT']) {
        const f = gl.getShaderPrecisionFormat(gl[shader] as number, gl[p] as number);
        if (f) precision[`${shader}.${p}`] = [f.rangeMin, f.rangeMax, f.precision];
      }
    }
    out[`gpu.${field}.precision`] = precision;
    out[`gpu.${field}.contextAttributes`] = { ...(gl.getContextAttributes() as object) };
    out[`gpu.${field}.version`] = {
      version: gl.getParameter(gl.VERSION),
      shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    };
    if (kind === 'webgl2') {
      const gl2 = gl as unknown as WebGL2RenderingContext & Record<string, number>;
      const counts: Record<string, number[]> = {};
      for (const f of spec.renderbufferFormats) {
        const r = gl2.getInternalformatParameter(gl2.RENDERBUFFER, gl2[f] as number, gl2.SAMPLES);
        if (r) counts[f] = Array.from(r as Int32Array);
      }
      out['gpu.webgl2.renderbufferSampleCounts'] = counts;
    }
  };
  readGl('webgl', 'webgl', spec.webgl1Params);
  readGl('webgl2', 'webgl2', spec.webgl2Params);
  return out;
}
