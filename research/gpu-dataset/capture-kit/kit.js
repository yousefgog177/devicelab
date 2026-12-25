// devicelab GPU capture kit, browser part, v0.2.0 (Phase 0).
// Records one GPU's web-visible capabilities (layer A), numerical behaviour (B), reference-scene pixels,
// microbenchmarks (D) and media capability answers (E) as the page sees them. It reads no personal data:
// no storage, cookies, history, user agent hints beyond the browser version, IP address or device serials.
// Every probe draws or computes synthetic content generated here; nothing loads files. Only the canvas2d-text scene (kit 0.2.4)
// depends on installed fonts: it uses the generic families sans-serif, serif and monospace, never named fonts.
// Output: window.__devicelabCapture (a Promise resolving to an object matching
// research/schemas/gpu-dataset-capture.schema.json `browserCapture` section). The CDP runner adds metadata.
// Page parameters: ?mode=quick (default; whole run well under 30 s) or ?mode=perf (more repetitions for layer D);
// &enforcement=1 (kit 0.2.3) adds layers.enforcement (limit-enforcement probes, COMPARE.md); without it the output is unchanged.
// v0.2 changes over v0.1.0: per-range numerics with the spec's absolute-error domains, true-perspective
// texture-filtering scene, timing with warm-up, >= 10 repetitions, median and a distribution-free confidence
// interval (cross-origin isolation detected and used), more manifest scenes, WebGPU and WebGL format tables,
// MSAA sample-position and unorm8/sRGB blend-rounding probes.
// When loaded outside a browser (no `window`), only the pure helpers are exposed as globalThis.__devicelabKitPure
// for unit checks; nothing runs.
'use strict';
(() => {
  const KIT_VERSION = '0.2.4'; // 0.2.4: canvas2d-text scene (generic families, measureText table); 0.2.3: optional enforcement layer (?enforcement=1); 0.2.2: benchmark calibration warms up and sizes on GPU time
  const now = () => performance.now();
  const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
  const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  const f32bits = (x) => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, x); return b.getUint32(0); };
  const bitsF32 = (u) => { const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, u >>> 0); return b.getFloat32(0); };
  const bitsHex = (u) => '0x' + (u >>> 0).toString(16).padStart(8, '0');
  const ord = (u) => (u >= 0x80000000 ? -(u - 0x80000000) : u);
  const isNaNBits = (u) => (u & 0x7f800000) === 0x7f800000 && (u & 0x007fffff) !== 0;
  const r4 = (x) => (Number.isFinite(x) ? +x.toFixed(4) : null);
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const errors = {};
  const guard = async (name, fn) => { try { return await fn(); } catch (e) { errors[name] = String(e && e.message || e); return null; } };

  // ---------- shared numeric corpus (65,536 fp32 inputs, deterministic; unchanged from v0.1.0 so output hashes stay comparable) ----------
  function makeInputs() {
    const n = 65536, x = new Float32Array(n), seg = n / 4;
    for (let i = 0; i < seg; i++) x[i] = Math.fround(-Math.PI + (2 * Math.PI * i) / (seg - 1));
    for (let i = 0; i < seg; i++) x[seg + i] = Math.fround(2 ** (-20 + (40 * i) / (seg - 1)));
    for (let i = 0; i < seg; i++) x[2 * seg + i] = Math.fround(-100 + (200 * i) / (seg - 1));
    const u = new Uint32Array(x.buffer); let s = 0x12345678 >>> 0;
    for (let i = 0; i < seg; i++) {
      s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      let b = s; if ((b & 0x7f800000) === 0x7f800000) b &= 0xbfffffff; // keep finite
      u[3 * seg + i] = b;
    }
    return x;
  }
  const FUNCS = [
    // name, JS reference, v0.1 domain predicate (kept for inDomain / bitExact comparability)
    ['sin', Math.sin, (v) => Math.abs(v) <= Math.PI],
    ['cos', Math.cos, (v) => Math.abs(v) <= Math.PI],
    ['tan', Math.tan, (v) => Math.abs(v) < 1.5],
    ['exp', Math.exp, (v) => v > -80 && v < 80],
    ['exp2', (v) => 2 ** v, (v) => v > -120 && v < 120],
    ['log', Math.log, (v) => v > 0 && Number.isFinite(v)],
    ['log2', Math.log2, (v) => v > 0 && Number.isFinite(v)],
    ['sqrt', Math.sqrt, (v) => v >= 0 && Number.isFinite(v)],
    ['inverseSqrt', (v) => 1 / Math.sqrt(v), (v) => v > 0 && Number.isFinite(v)],
    ['atan', Math.atan, (v) => Number.isFinite(v)],
  ];
  // Spec tolerances (research/gpu-identity-options.md section 13): Vulkan SPIR-V environment appendix, "Precision of
  // GLSL.std.450 Instructions"; D3D11.3 functional spec section 22.10 (exp, log, rsq, sincos) and 3.1 (sqrt 1 ULP).
  // They are instruction-level bounds: a shading-language function can be lowered to several instructions
  // (for example GLSL exp(x) to exp2(x * log2(e)) on D3D11), so a violation is a finding, not a conformance verdict.
  const B_ = {
    vkSincos: ['vulkan', 'sin/cos: absolute error <= 2^-11 inside [-pi, pi]', (e) => e.abs <= 2 ** -11],
    d3dSincos: ['d3d11', 'sincos: absolute error <= 0.0008 in [-100pi, 100pi]', (e) => e.abs <= 0.0008],
    vkExp: ['vulkan', 'exp/exp2: <= 3 + 2|x| ULP', (e) => e.ulp <= 3 + 2 * Math.abs(e.x)],
    d3dExp2: ['d3d11', 'exp (base 2) instruction: relative error <= 2^-21', (e) => e.rel <= 2 ** -21],
    vkLogCore: ['vulkan', 'log/log2: absolute error < 2^-21 inside [0.5, 2]', (e) => e.abs < 2 ** -21],
    d3dLogCore: ['d3d11', 'log (base 2) instruction: absolute error <= 2^-21 for x in [0.5, 2]', (e) => e.abs <= 2 ** -21],
    vkLogOut: ['vulkan', 'log/log2: 3 ULP outside [0.5, 2]', (e) => e.ulp <= 3],
    d3dLogOut: ['d3d11', 'log (base 2) instruction: relative error <= 2^-21 outside [0.5, 2]', (e) => e.rel <= 2 ** -21],
    vkIsqrt: ['vulkan', 'inversesqrt: 2 ULP', (e) => e.ulp <= 2],
    d3dRsq: ['d3d11', 'rsq: relative error <= 2^-21', (e) => e.rel <= 2 ** -21],
    d3dSqrt: ['d3d11', 'sqrt: 1 ULP', (e) => e.ulp <= 1],
    vkAtan: ['vulkan', 'atan: 4096 ULP', (e) => e.ulp <= 4096],
  };
  const TINY = 2 ** -12, PI = Math.PI;
  const rg = (range, test, metric, bounds, extra = {}) => ({ range, test, metric, bounds, ...extra });
  // Per-function ranges. metric: 'abs' where the specs bound absolute error, 'ulp' elsewhere, 'abs+ulp' for tiny
  // arguments of tan and atan, where results equal to x are expected and either measure alone misleads.
  const NUM_RANGES = {
    sin: [rg('core |x| <= pi', (v) => Math.abs(v) <= PI, 'abs', [B_.vkSincos, B_.d3dSincos]), rg('wide pi < |x| <= 100pi', (v) => Math.abs(v) > PI && Math.abs(v) <= 100 * PI, 'abs', [B_.d3dSincos]), rg('beyond |x| > 100pi', (v) => Math.abs(v) > 100 * PI && Number.isFinite(v), 'abs', [], { note: 'no spec bound; shows range reduction' })],
    cos: [rg('core |x| <= pi', (v) => Math.abs(v) <= PI, 'abs', [B_.vkSincos, B_.d3dSincos]), rg('wide pi < |x| <= 100pi', (v) => Math.abs(v) > PI && Math.abs(v) <= 100 * PI, 'abs', [B_.d3dSincos]), rg('beyond |x| > 100pi', (v) => Math.abs(v) > 100 * PI && Number.isFinite(v), 'abs', [], { note: 'no spec bound; shows range reduction' })],
    tan: [rg('tiny |x| < 2^-12', (v) => Math.abs(v) < TINY, 'abs+ulp', [], { tiny: true, note: 'Vulkan: inherited from sin()/cos(), so about 2^-11 absolute; correctly rounded tan(x) equals x here' }), rg('core 2^-12 <= |x| < 1.5', (v) => Math.abs(v) >= TINY && Math.abs(v) < 1.5, 'ulp', [], { note: 'Vulkan: inherited from sin()/cos(); no direct bound' })],
    exp: [rg('|x| <= 1', (v) => Math.abs(v) <= 1, 'ulp', [B_.vkExp]), rg('1 < |x| < 80', (v) => Math.abs(v) > 1 && Math.abs(v) < 80, 'ulp', [B_.vkExp])],
    exp2: [rg('|x| <= 1', (v) => Math.abs(v) <= 1, 'ulp', [B_.vkExp, B_.d3dExp2]), rg('1 < |x| < 120', (v) => Math.abs(v) > 1 && Math.abs(v) < 120, 'ulp', [B_.vkExp, B_.d3dExp2])],
    log: [rg('near 1: [0.5, 2]', (v) => v >= 0.5 && v <= 2, 'abs', [B_.vkLogCore]), rg('(0, 0.5)', (v) => v > 0 && v < 0.5, 'ulp', [B_.vkLogOut]), rg('(2, +inf)', (v) => v > 2 && Number.isFinite(v), 'ulp', [B_.vkLogOut])],
    log2: [rg('near 1: [0.5, 2]', (v) => v >= 0.5 && v <= 2, 'abs', [B_.vkLogCore, B_.d3dLogCore]), rg('(0, 0.5)', (v) => v > 0 && v < 0.5, 'ulp', [B_.vkLogOut, B_.d3dLogOut]), rg('(2, +inf)', (v) => v > 2 && Number.isFinite(v), 'ulp', [B_.vkLogOut, B_.d3dLogOut])],
    sqrt: [rg('[2^-126, 1)', (v) => v >= 2 ** -126 && v < 1, 'ulp', [B_.d3dSqrt], { note: 'Vulkan: inherited from 1.0 / inversesqrt()' }), rg('[1, +inf)', (v) => v >= 1 && Number.isFinite(v), 'ulp', [B_.d3dSqrt], { note: 'Vulkan: inherited from 1.0 / inversesqrt()' })],
    inverseSqrt: [rg('[2^-126, 1)', (v) => v >= 2 ** -126 && v < 1, 'ulp', [B_.vkIsqrt, B_.d3dRsq]), rg('[1, +inf)', (v) => v >= 1 && Number.isFinite(v), 'ulp', [B_.vkIsqrt, B_.d3dRsq])],
    atan: [rg('tiny |x| < 2^-12', (v) => Math.abs(v) < TINY, 'abs+ulp', [B_.vkAtan], { tiny: true }), rg('2^-12 <= |x| <= 1', (v) => Math.abs(v) >= TINY && Math.abs(v) <= 1, 'ulp', [B_.vkAtan]), rg('|x| > 1', (v) => Math.abs(v) > 1 && Number.isFinite(v), 'ulp', [B_.vkAtan])],
  };
  const ULP_BUCKETS = [[0, 0], [1, 1], [2, 2], [3, 4], [5, 16], [17, 256], [257, 4096], [4097, Infinity]];
  const bucketName = ([lo, hi]) => (lo === hi ? `${lo}` : hi === Infinity ? `>${lo - 1}` : `${lo}-${hi}`);
  const nearestRank = (sorted, p) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1))];
  async function summarise(inputs, outBits, fnIdx) {
    const [name, ref, dom] = FUNCS[fnIdx];
    let n = 0, exact = 0, nanCount = 0, denormIn = 0, denormInFlushed = 0, unsummarised = 0;
    const acc = (NUM_RANGES[name] || []).map((r) => ({ r, n: 0, exact: 0, nan: 0, inf: 0, eqIn: 0, maxRel: 0, abs: [], ulp: [], viol: r.bounds.map(() => 0) }));
    for (let i = 0; i < inputs.length; i++) {
      const v = inputs[i], got = outBits[i] >>> 0;
      if (v !== 0 && Math.abs(v) < 2 ** -126) { denormIn++; const z = f32bits(Math.fround(ref(0 * Math.sign(v)))); if (got === z || got === f32bits(Math.fround(ref(0)))) denormInFlushed++; continue; }
      const want = f32bits(Math.fround(ref(v)));
      if (dom(v)) { n++; if (isNaNBits(got)) nanCount++; else if (got === want) exact++; }
      const a = acc.find((x) => x.r.test(v)); if (!a) { unsummarised++; continue; }
      a.n++; if (isNaNBits(got)) { a.nan++; continue; }
      if (got === want) a.exact++;
      if (got === f32bits(v)) a.eqIn++;
      const r = ref(v), gf = bitsF32(got), ulp = Math.abs(ord(got) - ord(want));
      const abs = Number.isFinite(gf) ? Math.abs(gf - r) : Infinity;
      const rel = r === 0 ? (gf === 0 ? 0 : Infinity) : abs / Math.abs(r);
      if (Number.isFinite(abs)) a.abs.push(abs); else a.inf++;
      a.ulp.push(ulp); if (Number.isFinite(rel) && rel > a.maxRel) a.maxRel = rel;
      a.r.bounds.forEach((b, k) => { if (!b[2]({ x: v, abs, ulp, rel })) a.viol[k]++; });
    }
    const ranges = acc.map((a) => {
      const o = { range: a.r.range, metric: a.r.metric, n: a.n, bitExact: a.exact, nan: a.nan };
      if (a.inf) o.infiniteOutputs = a.inf;
      if (a.r.metric.includes('abs')) { const s = Float64Array.from(a.abs).sort(); o.maxAbsError = s.length ? s[s.length - 1] : null; o.meanAbsError = s.length ? s.reduce((x, y) => x + y, 0) / s.length : null; o.p99AbsError = s.length ? nearestRank(s, 0.99) : null; }
      if (a.r.metric.includes('ulp')) {
        const s = Float64Array.from(a.ulp).sort();
        o.maxUlp = s.length ? s[s.length - 1] : null; o.meanUlp = s.length ? +(s.reduce((x, y) => x + y, 0) / s.length).toFixed(4) : null;
        o.p50Ulp = s.length ? nearestRank(s, 0.5) : null; o.p99Ulp = s.length ? nearestRank(s, 0.99) : null;
        o.ulpHistogram = Object.fromEntries(ULP_BUCKETS.map((b) => [bucketName(b), s.filter((u) => u >= b[0] && u <= b[1]).length]));
        if (!a.r.metric.includes('abs')) { const s2 = Float64Array.from(a.abs).sort(); o.maxAbsError = s2.length ? s2[s2.length - 1] : null; }
        o.maxRelError = a.maxRel;
      }
      if (a.r.tiny) o.outputEqualsInput = a.eqIn;
      o.specChecks = a.r.bounds.map((b, k) => ({ spec: b[0], bound: b[1], violations: a.viol[k] }));
      if (a.r.note) o.note = a.r.note;
      return o;
    });
    return {
      function: name, domain: 'normal fp32 inputs in the function domain (v0.1.0 definition, kept for comparability)', inDomain: n, denormalInputs: denormIn, denormalInputsActingAsZero: denormInFlushed, bitExactVsCorrectlyRounded: exact, nanInDomain: nanCount,
      metric: 'per-range', reference: 'correctly rounded fp32 of the JavaScript double result; absolute and relative error against the double result', ranges, notSummarised: unsummarised,
      outputSha256: await sha256(new Uint8Array(outBits.buffer.slice(0))),
    };
  }
  // Special-value probes: inputs chosen so that each answer reveals one implementation choice.
  const SPECIAL_IN = new Float32Array([
    1 + 2 ** -12, -(1 + 2 ** -11),      // 0,1 fma contraction: x*x + c  -> 2^-24 if fused, 0 if not
    2 ** -140, 1.0,                       // 2,3 denormal input * 1
    2 ** -70, 2 ** -70,                   // 4,5 product underflows to a denormal
    0.0, 0.0,                             // 6,7 0/0
    1.0, 3.0,                             // 8,9 1/3 division
    2.0, 1e30,                            // 10,11 sqrt(2); 1e30*1e30 overflow
  ]);
  const SPECIAL_NAMES = ['fmaContraction', 'denormalInputTimesOne', 'denormalProduct', 'zeroDivZero', 'oneDivThree', 'sqrt2', 'overflowProduct', 'minNaN1'];
  function interpretSpecial(bits) {
    const o = {}; SPECIAL_NAMES.forEach((k, i) => { o[k] = bitsHex(bits[i]); });
    o.interpretation = {
      fmaContracted: bits[0] === f32bits(2 ** -24) ? true : bits[0] === 0 ? false : 'other',
      denormalInputFlushed: bits[1] === 0 || bits[1] === 0x80000000,
      denormalOutputFlushed: bits[2] === 0 || bits[2] === 0x80000000,
      divisionCorrectlyRounded: bits[4] === f32bits(Math.fround(1 / 3)),
      sqrtCorrectlyRounded: bits[5] === f32bits(Math.fround(Math.SQRT2)),
    };
    return o;
  }

  // ---------- timing statistics (pure) ----------
  // Distribution-free confidence interval for the median: ranks k and n-k+1 of the sorted sample, with k the largest
  // rank such that P(Binomial(n, 1/2) <= k-1) <= (1 - level) / 2. Returns null when n is too small (n < 6 at 95%).
  function medianCiRanks(n, level = 0.95) {
    const a = (1 - level) / 2; let p = 0.5 ** n, cdf = 0, k = 0;
    for (let i = 0; i <= n; i++) { if (cdf + p > a) break; cdf += p; k = i + 1; p = (p * (n - i)) / (i + 1); }
    if (k < 1) return null;
    return { lo: k, hi: n - k + 1, coverage: 1 - 2 * cdf };
  }
  function statsOf(samples) {
    const s = [...samples].sort((x, y) => x - y), n = s.length;
    if (!n) return null;
    const q = (p) => { const i = (n - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
    const mean = s.reduce((x, y) => x + y, 0) / n, sd = n > 1 ? Math.sqrt(s.reduce((x, y) => x + (y - mean) ** 2, 0) / (n - 1)) : 0;
    const med = q(0.5), mad = median(s.map((x) => Math.abs(x - med))), ci = medianCiRanks(n);
    return { n, median: r4(med), p25: r4(q(0.25)), p75: r4(q(0.75)), min: r4(s[0]), max: r4(s[n - 1]), mean: r4(mean), sd: r4(sd), cv: mean ? r4(sd / mean) : null, mad: r4(mad), ci95Median: ci ? [r4(s[ci.lo - 1]), r4(s[ci.hi - 1])] : null, ciCoverage: ci ? r4(ci.coverage) : null };
  }
  // Throughput from a time statistic: work / time, so the interval bounds swap.
  const rateOf = (work, st, unitScale) => (st ? { median: r4(work / (st.median / 1e3) / unitScale), ci95: st.ci95Median ? [r4(work / (st.ci95Median[1] / 1e3) / unitScale), r4(work / (st.ci95Median[0] / 1e3) / unitScale)] : null } : null);
  const gcdBig = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
  // Calibrate a scale factor so one sample lasts about targetMs, then warm up and take reps samples.
  async function timed(runOnce, { init, min, max }, proto) {
    const call = async (s) => { const r = await runOnce(s); return typeof r === 'number' ? { ms: r } : r; };
    // Size the work on GPU time when the benchmark reports it (WebGPU timestamp-query), else on wall time. Wall time
    // carries a fixed submit/readback cost (about 2 ms on the dev host), and the first call also pays pipeline
    // compilation, so one discarded call runs first (kit 0.2.2 fix: 0.2.0-0.2.1 calibrated on that first, slow call and
    // shrank workloads until the GPU ran for one 65.5 us timestamp tick per sample).
    const busy = (x) => (typeof x.gpuMs === 'number' && x.gpuMs > 0 ? x.gpuMs : x.ms);
    let scale = init;
    await call(scale);
    let r = await call(scale);
    let overheadMs = null;
    if (typeof r.gpuMs === 'number' && r.gpuMs > 0) {
      for (let i = 0; i < 12 && busy(r) < proto.targetMs / 4 && scale < max; i++) { scale = Math.min(max, scale * 4); r = await call(scale); }
      scale = Math.max(min, Math.min(max, Math.round((scale * proto.targetMs) / Math.max(busy(r), proto.timerResolutionMs, 1e-3))));
    } else {
      // No GPU timer: fit wall time = overhead + k * scale from the medians of two sizes, size so k * scale is about
      // targetMs, and keep the fitted overhead so callers can report a net rate next to the wall rate.
      const med = async (sc) => { const t = []; for (let i = 0; i < 5; i++) t.push((await call(sc)).ms); t.sort((a, b) => a - b); return t[2]; };
      const s1 = scale, t1 = await med(s1);
      const s2 = Math.min(max, Math.max(s1 * 4, s1 + 1)), t2 = await med(s2);
      const k = s2 > s1 ? Math.max((t2 - t1) / (s2 - s1), 1e-6) : t1 / s1;
      overheadMs = Math.max(0, t1 - k * s1);
      scale = Math.max(min, Math.min(max, Math.round(proto.targetMs / k)));
    }
    for (let i = 0; i < proto.warmup; i++) await call(scale);
    const samples = [], extra = [];
    for (let i = 0; i < proto.reps; i++) { const x = await call(scale); samples.push(x.ms); extra.push(x); }
    return { scale, samples, extra, stats: statsOf(samples), overheadMs: overheadMs === null ? null : r4(overheadMs) };
  }

  // ---------- MSAA sample positions (pure parts) ----------
  // Five half-plane sweeps at 1/64-pixel steps. Sweep k, step i is drawn into its own pixel (2i, 2k) of a 128 x 16 target,
  // with empty pixels between cells. Threshold t = (i + 0.5) / 64; the region is the pixel square grown by 0.25 pixel on
  // every side (so samples on pixel edges are never on a drawn edge) and clipped to one half-plane:
  //   sweep 0: fx < t     sweep 1: fy < t     sweep 2: fx + fy < 2t     sweep 3: fx - fy < 2t - 1     sweep 4: fx + 2fy < 3t
  // Sweeps 2-4 pair the x and y coordinates; sweep 4 separates a pattern from its transpose (same x+y and x-y multisets).
  // Vertex coordinates are multiples of 1/256 pixel and the target size is a power of two, so normalised coordinates are
  // exact in fp32 and unchanged by 8-bit sub-pixel snapping; thresholds never lie on the 1/16-pixel grid of the standard
  // patterns, so no sample sits on a moving edge.
  // fy runs along the API's increasing pixel-row direction: up in WebGL (window coordinates), down in WebGPU.
  const SP_SWEEPS = [[1, 0, (t) => t], [0, 1, (t) => t], [1, 1, (t) => 2 * t], [1, -1, (t) => 2 * t - 1], [1, 2, (t) => 3 * t]];
  const SP_STEPS = 64, SP_W = 2 * SP_STEPS, SP_H = 16;
  // Clip a convex polygon to a*x + b*y < c (Sutherland-Hodgman, one plane).
  function clipHalfPlane(poly, a, b, c) {
    const out = [], f = ([x, y]) => c - (a * x + b * y);
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k], q = poly[(k + 1) % poly.length], fp = f(p), fq = f(q);
      if (fp > 0) out.push(p);
      if ((fp > 0) !== (fq > 0) && fp !== fq) { const u = fp / (fp - fq); out.push([p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1])]); }
    }
    return out;
  }
  function sampleProbeGeometry(yDown) {
    const v = []; const P = (x, y) => v.push(x / SP_W * 2 - 1, yDown ? 1 - y / SP_H * 2 : y / SP_H * 2 - 1);
    const sq = [[-0.25, -0.25], [1.25, -0.25], [1.25, 1.25], [-0.25, 1.25]];
    SP_SWEEPS.forEach(([a, b, thr], k) => {
      for (let i = 0; i < SP_STEPS; i++) {
        const poly = clipHalfPlane(sq, a, b, thr((i + 0.5) / SP_STEPS));
        for (let j = 1; j + 1 < poly.length; j++) for (const [x, y] of [poly[0], poly[j], poly[j + 1]]) P(2 * i + x, 2 * k + y);
      }
    });
    return new Float32Array(v);
  }
  // counts[i]: samples covered at step i (non-decreasing). A sample first covered at step i lies between thresholds i-1 and
  // i; its coordinate is estimated at the midpoint, (i / 64) * scale + offset. Samples never covered get scale + offset.
  function coverageToCoords(counts, N, scale = 1, offset = 0) {
    const out = []; let prev = 0, monotonic = true;
    for (let i = 0; i < counts.length; i++) { const c = Math.min(N, counts[i]); if (c < prev) monotonic = false; for (let k = prev; k < c; k++) out.push((i / SP_STEPS) * scale + offset); prev = Math.max(prev, c); }
    while (out.length < N) out.push(scale + offset);
    return { coords: out, monotonic };
  }
  // Sorted multisets agree element-wise within tol. Estimates carry quantisation error (x, y: 0.5/64; x+y and x-y: 1/64;
  // x+2y: 1.5/64), so a pairing is accepted when its sums lie within the combined error of the swept estimates.
  const msClose = (a, b, tol) => { const p = [...a].sort((u, v) => u - v), q = [...b].sort((u, v) => u - v); return p.every((v, i) => Math.abs(v - q[i]) <= tol + 1e-9); };
  // Pair x and y coordinates so that x + y, x - y and x + 2y match the diagonal sweeps (N <= 8: exhaustive).
  function pairSamples(X, Y, S, Dm, E) {
    const N = X.length; if (N > 8) return { solutions: null, positions: null };
    const seen = new Map();
    const perm = (arr, k) => {
      if (k === arr.length) { if (msClose(arr.map((j, i) => X[i] + Y[j]), S, 2 / SP_STEPS) && msClose(arr.map((j, i) => X[i] - Y[j]), Dm, 2 / SP_STEPS) && msClose(arr.map((j, i) => X[i] + 2 * Y[j]), E, 3 / SP_STEPS)) { const pos = arr.map((j, i) => [X[i], Y[j]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]); seen.set(JSON.stringify(pos), pos); } return; }
      for (let i = k; i < arr.length; i++) { [arr[k], arr[i]] = [arr[i], arr[k]]; perm(arr, k + 1); [arr[k], arr[i]] = [arr[i], arr[k]]; }
    };
    perm(Y.map((_, i) => i), 0);
    const sols = [...seen.values()].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    return { solutions: sols.length, positions: sols.length === 1 ? sols[0] : null, candidates: sols.length > 1 ? sols.slice(0, 8) : undefined };
  }
  // D3D11 standard multisample patterns (offsets from the pixel centre in 1/16 pixel, y down), D3D11.3 spec section 3.5.
  const STANDARD_PATTERNS = {
    2: [[4, 4], [-4, -4]],
    4: [[-2, -6], [6, -2], [-6, 2], [2, 6]],
    8: [[1, -3], [-1, 3], [5, 1], [-3, -5], [-5, 5], [-7, -1], [3, 7], [7, -7]],
    16: [[1, 1], [-1, -3], [-3, 2], [4, -1], [-5, -2], [2, 5], [5, 3], [3, -5], [-2, 6], [0, -7], [-4, -6], [-6, 4], [-8, 0], [7, -4], [6, 7], [-7, -8]],
  };
  const standardPositions = (N, yDown) => (STANDARD_PATTERNS[N] || null) && STANDARD_PATTERNS[N].map(([dx, dy]) => [0.5 + dx / 16, yDown ? 0.5 + dy / 16 : 0.5 - dy / 16]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const sameMultiset = (a, b) => a.length === b.length && [...a].sort((x, y) => x - y).every((v, i) => Math.abs(v - [...b].sort((x, y) => x - y)[i]) < 1e-9);
  function derivePositions(rowCounts, N, yDown) {
    const X = coverageToCoords(rowCounts[0], N), Y = coverageToCoords(rowCounts[1], N), S = coverageToCoords(rowCounts[2], N, 2), Dm = coverageToCoords(rowCounts[3], N, 2, -1), E = coverageToCoords(rowCounts[4], N, 3);
    const pair = pairSamples(X.coords, Y.coords, S.coords, Dm.coords, E.coords), std = standardPositions(N, yDown);
    const m = (f) => std && std.map(f);
    const stdKey = std && JSON.stringify(std);
    return {
      samples: N, convention: yDown ? 'pixel origin top-left, y down (WebGPU/D3D)' : 'pixel origin bottom-left, y up (WebGL window coordinates)', resolution: '1/64 pixel',
      xCoords: X.coords, yCoords: Y.coords, xPlusY: S.coords, xMinusY: Dm.coords, xPlus2Y: E.coords, monotonic: X.monotonic && Y.monotonic && S.monotonic && Dm.monotonic && E.monotonic,
      pairing: pair,
      d3dStandardPattern: std ? {
        marginalsMatch: sameMultiset(X.coords, m((p) => p[0])) && sameMultiset(Y.coords, m((p) => p[1])) && sameMultiset(S.coords, m((p) => p[0] + p[1])) && sameMultiset(Dm.coords, m((p) => p[0] - p[1])) && msClose(E.coords, m((p) => p[0] + 2 * p[1]), 1.5 / SP_STEPS),
        positionsMatch: pair.positions ? JSON.stringify(pair.positions) === stdKey : null,
        standardAmongSolutions: pair.solutions ? [pair.positions, ...(pair.candidates || [])].some((c) => c && JSON.stringify(c) === stdKey) : null,
      } : null,
    };
  }

  // ---------- blend rounding (pure parts) ----------
  const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const linearToSrgb = (l) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const roundHalfEven = (r) => { const f = Math.floor(r), d = r - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); };
  const BLEND_CONV_OFFSETS = [0, 0.25, 0.5, 0.75, 0.49, 0.51];
  const BLEND_CASES = [[1, 1 / 255], [1, 64 / 255], [1, 0.5], [1, 127 / 255], [1, 128 / 255], [1, 0.25], [1, 0.75], [1, 254 / 255], [0, 0.5], [0, 0.25], [0.5, 0.5], [0.5, 0.75]].map(([c, a]) => [Math.fround(c), Math.fround(a)]);
  const encodeUnorm8 = (srgb) => (v) => (srgb ? linearToSrgb(clamp01(v)) : clamp01(v)) * 255;
  // values: the fp32 values the shader wrote; got: the bytes read back.
  function analyseConversion(values, got, srgb) {
    const enc = encodeUnorm8(srgb), counts = { nearestEven: 0, nearestTiesAway: 0, floor: 0, ceil: 0 }; let ties = 0, maxDev = 0;
    for (let x = 0; x < got.length; x++) {
      const r = enc(values[x]), g = got[x];
      if (r - Math.floor(r) === 0.5) ties++;
      if (g === roundHalfEven(r)) counts.nearestEven++; if (g === Math.floor(r + 0.5)) counts.nearestTiesAway++; if (g === Math.floor(r)) counts.floor++; if (g === Math.ceil(r)) counts.ceil++;
      maxDev = Math.max(maxDev, Math.abs(g - r));
    }
    return { n: got.length, counts, exactTies: ties, maxAbsDeviation: r4(maxDev) };
  }
  // Blend SRC_ALPHA, ONE_MINUS_SRC_ALPHA of source c (all channels) and alpha a over the destination bytes dst.
  function analyseBlend(dst, got, c, a, srgb) {
    const ref = (alpha) => (d) => { if (srgb) return linearToSrgb(clamp01(c * alpha + srgbToLinear(d / 255) * (1 - alpha))) * 255; return clamp01(c * alpha + (d / 255) * (1 - alpha)) * 255; };
    const exact = ref(a), quant = ref(Math.round(a * 255) / 255);
    const counts = { nearest: 0, floor: 0, ceil: 0, nearestWithAlphaQuantisedToUnorm8: 0 }, hist = { '-2': 0, '-1': 0, '0': 0, '1': 0, '2': 0, other: 0 }; let maxDev = 0;
    for (let x = 0; x < got.length; x++) {
      const r = exact(dst[x]), g = got[x], d = g - Math.floor(r + 0.5);
      if (d === 0) counts.nearest++; if (g === Math.floor(r)) counts.floor++; if (g === Math.ceil(r)) counts.ceil++; if (g === Math.floor(quant(dst[x]) + 0.5)) counts.nearestWithAlphaQuantisedToUnorm8++;
      if (hist[String(d)] !== undefined) hist[String(d)]++; else hist.other++;
      maxDev = Math.max(maxDev, Math.abs(g - r));
    }
    return { n: got.length, counts, deviationFromNearest: hist, maxAbsDeviation: r4(maxDev) };
  }

  const pure = { clipHalfPlane, SP_STEPS, KIT_VERSION, makeInputs, FUNCS, NUM_RANGES, summarise, interpretSpecial, SPECIAL_IN, medianCiRanks, statsOf, rateOf, timed, sampleProbeGeometry, coverageToCoords, pairSamples, standardPositions, derivePositions, srgbToLinear, linearToSrgb, roundHalfEven, analyseConversion, analyseBlend, BLEND_CONV_OFFSETS, BLEND_CASES, f32bits, bitsF32 };
  if (typeof window === 'undefined') { globalThis.__devicelabKitPure = pure; return; }

  // ---------- Layer A: WebGL ----------
  const GL_PARAMS = ['MAX_TEXTURE_SIZE', 'MAX_CUBE_MAP_TEXTURE_SIZE', 'MAX_RENDERBUFFER_SIZE', 'MAX_VIEWPORT_DIMS', 'MAX_TEXTURE_IMAGE_UNITS', 'MAX_COMBINED_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_ATTRIBS', 'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'MAX_VARYING_VECTORS', 'ALIASED_LINE_WIDTH_RANGE', 'ALIASED_POINT_SIZE_RANGE', 'SUBPIXEL_BITS', 'RED_BITS', 'GREEN_BITS', 'BLUE_BITS', 'ALPHA_BITS', 'DEPTH_BITS', 'STENCIL_BITS', 'SAMPLES', 'SAMPLE_BUFFERS', 'IMPLEMENTATION_COLOR_READ_FORMAT', 'IMPLEMENTATION_COLOR_READ_TYPE',
    'MAX_3D_TEXTURE_SIZE', 'MAX_ARRAY_TEXTURE_LAYERS', 'MAX_DRAW_BUFFERS', 'MAX_COLOR_ATTACHMENTS', 'MAX_SAMPLES', 'MAX_ELEMENT_INDEX', 'MAX_SERVER_WAIT_TIMEOUT', 'MAX_CLIENT_WAIT_TIMEOUT_WEBGL', 'MAX_TEXTURE_LOD_BIAS', 'MAX_UNIFORM_BUFFER_BINDINGS', 'MAX_UNIFORM_BLOCK_SIZE', 'MAX_VERTEX_UNIFORM_COMPONENTS', 'MAX_FRAGMENT_UNIFORM_COMPONENTS', 'MAX_VARYING_COMPONENTS', 'MAX_VERTEX_OUTPUT_COMPONENTS', 'MAX_FRAGMENT_INPUT_COMPONENTS', 'MAX_COMBINED_UNIFORM_BLOCKS', 'MAX_VERTEX_UNIFORM_BLOCKS', 'MAX_FRAGMENT_UNIFORM_BLOCKS', 'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS', 'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS', 'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS', 'MIN_PROGRAM_TEXEL_OFFSET', 'MAX_PROGRAM_TEXEL_OFFSET', 'UNIFORM_BUFFER_OFFSET_ALIGNMENT', 'MAX_ELEMENTS_VERTICES', 'MAX_ELEMENTS_INDICES'];
  const RB_FORMATS = ['RGBA8', 'SRGB8_ALPHA8', 'RGB565', 'RGBA4', 'RGB10_A2', 'R8', 'RG8', 'RGBA16F', 'RGBA32F', 'R11F_G11F_B10F', 'DEPTH_COMPONENT16', 'DEPTH_COMPONENT24', 'DEPTH_COMPONENT32F', 'DEPTH24_STENCIL8', 'DEPTH32F_STENCIL8', 'RGBA8UI'];
  function dumpGL(type) {
    const gl = document.createElement('canvas').getContext(type);
    if (!gl) return { available: false };
    const o = { available: true };
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    o.vendor = gl.getParameter(gl.VENDOR); o.renderer = gl.getParameter(gl.RENDERER);
    o.unmaskedVendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null;
    o.unmaskedRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
    o.version = gl.getParameter(gl.VERSION); o.shadingLanguageVersion = gl.getParameter(gl.SHADING_LANGUAGE_VERSION);
    o.extensions = gl.getSupportedExtensions();
    o.params = {};
    for (const n of GL_PARAMS) { if (gl[n] === undefined) continue; let v = gl.getParameter(gl[n]); if (v && v.length !== undefined) v = Array.from(v); o.params[n] = v; }
    const af = gl.getExtension('EXT_texture_filter_anisotropic'); if (af) o.params.MAX_TEXTURE_MAX_ANISOTROPY_EXT = gl.getParameter(af.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
    const db = type === 'webgl' && gl.getExtension('WEBGL_draw_buffers'); if (db) o.params.MAX_DRAW_BUFFERS_WEBGL = gl.getParameter(db.MAX_DRAW_BUFFERS_WEBGL);
    const tq = gl.getExtension(type === 'webgl2' ? 'EXT_disjoint_timer_query_webgl2' : 'EXT_disjoint_timer_query');
    if (tq) { try { o.params.QUERY_COUNTER_BITS_TIME_ELAPSED = type === 'webgl2' ? gl.getQuery(tq.TIME_ELAPSED_EXT, tq.QUERY_COUNTER_BITS_EXT) : tq.getQueryEXT(tq.TIME_ELAPSED_EXT, tq.QUERY_COUNTER_BITS_EXT); } catch (e) { /* not exposed */ } }
    o.precision = {};
    for (const s of ['VERTEX_SHADER', 'FRAGMENT_SHADER']) for (const p of ['LOW_FLOAT', 'MEDIUM_FLOAT', 'HIGH_FLOAT', 'LOW_INT', 'MEDIUM_INT', 'HIGH_INT']) { const f = gl.getShaderPrecisionFormat(gl[s], gl[p]); o.precision[`${s}.${p}`] = [f.rangeMin, f.rangeMax, f.precision]; }
    o.contextAttributes = gl.getContextAttributes();
    if (type === 'webgl2') {
      gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');
      o.renderbufferSampleCounts = {};
      for (const f of RB_FORMATS) { try { o.renderbufferSampleCounts[f] = Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl[f], gl.SAMPLES) || []); } catch (e) { o.renderbufferSampleCounts[f] = null; } }
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return o;
  }

  // ---------- Layer A: WebGL 2 per-format support table ----------
  // [name, internal format (GL constant name or number), format, type, components, kind]. Each format is allocated with
  // texStorage2D (2x1), uploaded with texel 0 = 0 and texel 1 = maximum, attached to a framebuffer (colour or depth
  // renderable), sampled with LINEAR at the midpoint (filterable: result about half; an incomplete texture reads 0),
  // and drawn into with blending enabled (blendable: no GL error).
  const GLF = [
    ['R8', 'R8', 'RED', 'UNSIGNED_BYTE', 1, 'unorm'], ['RG8', 'RG8', 'RG', 'UNSIGNED_BYTE', 2, 'unorm'], ['RGB8', 'RGB8', 'RGB', 'UNSIGNED_BYTE', 3, 'unorm'], ['RGBA8', 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', 4, 'unorm'],
    ['SRGB8', 'SRGB8', 'RGB', 'UNSIGNED_BYTE', 3, 'unorm'], ['SRGB8_ALPHA8', 'SRGB8_ALPHA8', 'RGBA', 'UNSIGNED_BYTE', 4, 'unorm'], ['RGB565', 'RGB565', 'RGB', 'UNSIGNED_BYTE', 3, 'unorm'], ['RGBA4', 'RGBA4', 'RGBA', 'UNSIGNED_BYTE', 4, 'unorm'],
    ['RGB5_A1', 'RGB5_A1', 'RGBA', 'UNSIGNED_BYTE', 4, 'unorm'], ['RGB10_A2', 'RGB10_A2', 'RGBA', 'UNSIGNED_INT_2_10_10_10_REV', 1, 'unorm'],
    ['R8_SNORM', 'R8_SNORM', 'RED', 'BYTE', 1, 'snorm'], ['RG8_SNORM', 'RG8_SNORM', 'RG', 'BYTE', 2, 'snorm'], ['RGB8_SNORM', 'RGB8_SNORM', 'RGB', 'BYTE', 3, 'snorm'], ['RGBA8_SNORM', 'RGBA8_SNORM', 'RGBA', 'BYTE', 4, 'snorm'],
    ['R16F', 'R16F', 'RED', 'HALF_FLOAT', 1, 'float'], ['RG16F', 'RG16F', 'RG', 'HALF_FLOAT', 2, 'float'], ['RGB16F', 'RGB16F', 'RGB', 'HALF_FLOAT', 3, 'float'], ['RGBA16F', 'RGBA16F', 'RGBA', 'HALF_FLOAT', 4, 'float'],
    ['R32F', 'R32F', 'RED', 'FLOAT', 1, 'float'], ['RG32F', 'RG32F', 'RG', 'FLOAT', 2, 'float'], ['RGB32F', 'RGB32F', 'RGB', 'FLOAT', 3, 'float'], ['RGBA32F', 'RGBA32F', 'RGBA', 'FLOAT', 4, 'float'],
    ['R11F_G11F_B10F', 'R11F_G11F_B10F', 'RGB', 'FLOAT', 3, 'float'], ['RGB9_E5', 'RGB9_E5', 'RGB', 'FLOAT', 3, 'float'],
    ['R8UI', 'R8UI', 'RED_INTEGER', 'UNSIGNED_BYTE', 1, 'uint'], ['R8I', 'R8I', 'RED_INTEGER', 'BYTE', 1, 'sint'], ['R16UI', 'R16UI', 'RED_INTEGER', 'UNSIGNED_SHORT', 1, 'uint'], ['R16I', 'R16I', 'RED_INTEGER', 'SHORT', 1, 'sint'],
    ['R32UI', 'R32UI', 'RED_INTEGER', 'UNSIGNED_INT', 1, 'uint'], ['R32I', 'R32I', 'RED_INTEGER', 'INT', 1, 'sint'], ['RG8UI', 'RG8UI', 'RG_INTEGER', 'UNSIGNED_BYTE', 2, 'uint'], ['RGBA8UI', 'RGBA8UI', 'RGBA_INTEGER', 'UNSIGNED_BYTE', 4, 'uint'],
    ['RGBA8I', 'RGBA8I', 'RGBA_INTEGER', 'BYTE', 4, 'sint'], ['RGBA16UI', 'RGBA16UI', 'RGBA_INTEGER', 'UNSIGNED_SHORT', 4, 'uint'], ['RGBA16I', 'RGBA16I', 'RGBA_INTEGER', 'SHORT', 4, 'sint'], ['RGBA32UI', 'RGBA32UI', 'RGBA_INTEGER', 'UNSIGNED_INT', 4, 'uint'],
    ['RGBA32I', 'RGBA32I', 'RGBA_INTEGER', 'INT', 4, 'sint'], ['RGB10_A2UI', 'RGB10_A2UI', 'RGBA_INTEGER', 'UNSIGNED_INT_2_10_10_10_REV', 1, 'uint'],
    ['DEPTH_COMPONENT16', 'DEPTH_COMPONENT16', 'DEPTH_COMPONENT', 'UNSIGNED_SHORT', 1, 'depth'], ['DEPTH_COMPONENT24', 'DEPTH_COMPONENT24', 'DEPTH_COMPONENT', 'UNSIGNED_INT', 1, 'depth'], ['DEPTH_COMPONENT32F', 'DEPTH_COMPONENT32F', 'DEPTH_COMPONENT', 'FLOAT', 1, 'depth'],
    ['DEPTH24_STENCIL8', 'DEPTH24_STENCIL8', 'DEPTH_STENCIL', 'UNSIGNED_INT_24_8', 1, 'depth-stencil'], ['DEPTH32F_STENCIL8', 'DEPTH32F_STENCIL8', 'DEPTH_STENCIL', 'FLOAT_32_UNSIGNED_INT_24_8_REV', 1, 'depth-stencil'],
    // EXT_texture_norm16 (numeric enums: the constants live on the extension object)
    ['R16_EXT', 0x822a, 'RED', 'UNSIGNED_SHORT', 1, 'unorm'], ['RG16_EXT', 0x822c, 'RG', 'UNSIGNED_SHORT', 2, 'unorm'], ['RGBA16_EXT', 0x805b, 'RGBA', 'UNSIGNED_SHORT', 4, 'unorm'],
    ['R16_SNORM_EXT', 0x8f98, 'RED', 'SHORT', 1, 'snorm'], ['RGBA16_SNORM_EXT', 0x8f9b, 'RGBA', 'SHORT', 4, 'snorm'],
  ];
  const GL_FORMAT_EXTENSIONS = ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'EXT_float_blend', 'EXT_texture_norm16', 'EXT_render_snorm'];
  const GL_COMPRESSED_EXTENSIONS = ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_compression_bptc', 'EXT_texture_compression_rgtc', 'WEBGL_compressed_texture_etc', 'WEBGL_compressed_texture_etc1', 'WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_pvrtc'];
  function glUploadData(type, comps) {
    const n = 2 * comps, max = { UNSIGNED_BYTE: 255, BYTE: 127, HALF_FLOAT: 0x3c00, FLOAT: 1, UNSIGNED_SHORT: 65535, SHORT: 32767, UNSIGNED_INT: 0xffffffff, INT: 0x7fffffff, UNSIGNED_INT_2_10_10_10_REV: 0xffffffff, UNSIGNED_INT_24_8: 0xffffffff }[type];
    const A = { UNSIGNED_BYTE: Uint8Array, BYTE: Int8Array, HALF_FLOAT: Uint16Array, FLOAT: Float32Array, UNSIGNED_SHORT: Uint16Array, SHORT: Int16Array, UNSIGNED_INT: Uint32Array, INT: Int32Array, UNSIGNED_INT_2_10_10_10_REV: Uint32Array, UNSIGNED_INT_24_8: Uint32Array }[type];
    if (!A) return null; const d = new A(n); for (let i = comps; i < n; i++) d[i] = max; return d;
  }
  function webgl2FormatSupport() {
    const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return { available: false };
    const clearErr = () => { for (let k = 0; k < 8 && gl.getError() !== gl.NO_ERROR; k++); };
    const extensionsEnabled = GL_FORMAT_EXTENSIONS.filter((e) => !!gl.getExtension(e));
    const compressedExtensions = GL_COMPRESSED_EXTENSIONS.filter((e) => !!gl.getExtension(e));
    const compressed = Array.from(gl.getParameter(gl.COMPRESSED_TEXTURE_FORMATS) || []).sort((a, b) => a - b).map((v) => '0x' + v.toString(16));
    const vs = '#version 300 es\nvoid main(){ gl_PointSize = 1.0; gl_Position = vec4(0.0, 0.0, 0.0, 1.0); }';
    const pf = glProgram(gl, vs, '#version 300 es\nprecision highp float; uniform highp sampler2D t; out vec4 o; void main(){ o = texture(t, vec2(0.5, 0.5)); }');
    const pb = glProgram(gl, vs, '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(0.5); }');
    const outTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, outTex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    const outFb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, outFb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    const fb = gl.createFramebuffer(); const px = new Uint8Array(4); const formats = {};
    for (const [name, ifmtName, fmtName, typeName, comps, kind] of GLF) {
      const r = {}; formats[name] = r;
      const ifmt = typeof ifmtName === 'number' ? ifmtName : gl[ifmtName];
      if (ifmt === undefined) { r.allocate = 'unknown-enum'; continue; }
      clearErr();
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, 2, 1); r.allocate = gl.getError() === gl.NO_ERROR;
      if (!r.allocate) { gl.deleteTexture(t); continue; }
      const depth = kind.startsWith('depth');
      if (!depth) { const d = glUploadData(typeName, comps); if (d) { gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 1, gl[fmtName], gl[typeName], d); r.upload = gl.getError() === gl.NO_ERROR; } }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      const att = kind === 'depth' ? gl.DEPTH_ATTACHMENT : kind === 'depth-stencil' ? gl.DEPTH_STENCIL_ATTACHMENT : gl.COLOR_ATTACHMENT0;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, att, gl.TEXTURE_2D, t, 0);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (depth) r.depthRenderable = complete; else r.colorRenderable = complete;
      if (!depth && complete && ['unorm', 'snorm', 'float'].includes(kind)) {
        clearErr(); gl.viewport(0, 0, 2, 1); gl.useProgram(pb); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(gl.POINTS, 0, 1); r.blendable = gl.getError() === gl.NO_ERROR; gl.disable(gl.BLEND);
      }
      gl.framebufferTexture2D(gl.FRAMEBUFFER, att, gl.TEXTURE_2D, null, 0);
      if (!depth && ['unorm', 'snorm', 'float'].includes(kind) && r.upload !== false) {
        gl.bindTexture(gl.TEXTURE_2D, t); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, outFb); gl.viewport(0, 0, 1, 1); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(pf); gl.uniform1i(gl.getUniformLocation(pf, 't'), 0); gl.drawArrays(gl.POINTS, 0, 1); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        r.linearMidpointR = px[0]; r.filterable = px[0] >= 96 && px[0] <= 160;
      }
      gl.deleteTexture(t);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { available: true, extensionsEnabled, compressedExtensions, compressedTextureFormats: compressed, method: 'texStorage2D 2x1; texSubImage2D texel0=0, texel1=max; framebuffer completeness; LINEAR sample at u=0.5 (filterable if R in [96,160]); blended point draw (blendable if no GL error)', formats };
  }

  // ---------- Layer A: WebGPU ----------
  async function dumpAdapter(opts) {
    if (!navigator.gpu) return { available: false };
    const a = await navigator.gpu.requestAdapter(opts);
    if (!a) return { available: false, requested: opts };
    const i = a.info; const limits = {}; for (const k in a.limits) limits[k] = a.limits[k];
    return { available: true, requested: opts, info: { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description, subgroupMinSize: i.subgroupMinSize, subgroupMaxSize: i.subgroupMaxSize, isFallbackAdapter: i.isFallbackAdapter }, features: [...a.features].sort(), limits, adapter: a };
  }

  // ---------- Layer A: WebGPU texture format capabilities ----------
  const WGPU_FORMATS = ['r8unorm', 'r8snorm', 'r8uint', 'r8sint', 'r16uint', 'r16sint', 'r16float', 'r16unorm', 'r16snorm', 'rg8unorm', 'rg8snorm', 'rg8uint', 'rg8sint',
    'r32uint', 'r32sint', 'r32float', 'rg16uint', 'rg16sint', 'rg16float', 'rg16unorm', 'rg16snorm', 'rgba8unorm', 'rgba8unorm-srgb', 'rgba8snorm', 'rgba8uint', 'rgba8sint', 'bgra8unorm', 'bgra8unorm-srgb',
    'rgb9e5ufloat', 'rgb10a2uint', 'rgb10a2unorm', 'rg11b10ufloat', 'rg32uint', 'rg32sint', 'rg32float', 'rgba16uint', 'rgba16sint', 'rgba16float', 'rgba16unorm', 'rgba16snorm', 'rgba32uint', 'rgba32sint', 'rgba32float',
    'stencil8', 'depth16unorm', 'depth24plus', 'depth24plus-stencil8', 'depth32float', 'depth32float-stencil8',
    'bc1-rgba-unorm', 'bc3-rgba-unorm-srgb', 'bc4-r-unorm', 'bc5-rg-snorm', 'bc6h-rgb-ufloat', 'bc7-rgba-unorm', 'etc2-rgb8unorm', 'etc2-rgba8unorm-srgb', 'eac-r11unorm', 'eac-rg11snorm', 'astc-4x4-unorm', 'astc-8x8-unorm-srgb', 'astc-12x12-unorm'];
  const WGPU_FORMAT_FEATURES = ['depth32float-stencil8', 'texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc', 'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'float32-filterable', 'float32-blendable', 'texture-formats-tier1', 'texture-formats-tier2'];
  async function webgpuFormatCaps() {
    if (!navigator.gpu) return { available: false };
    const adapter = await navigator.gpu.requestAdapter(); if (!adapter) return { available: false };
    const featuresEnabled = WGPU_FORMAT_FEATURES.filter((f) => adapter.features.has(f));
    const dev = await adapter.requestDevice({ requiredFeatures: featuresEnabled });
    const TU = GPUTextureUsage, live = [];
    const mk = (d) => { const t = dev.createTexture(d); live.push(t); return t; };
    const scoped = async (fn) => { dev.pushErrorScope('validation'); let thrown = null; try { fn(); } catch (e) { thrown = e && e.name || 'Error'; } const err = await dev.popErrorScope(); return thrown ? `exception:${thrown}` : !err; };
    const fsm = dev.createShaderModule({ code: '@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0, 0, 0, 1); } @fragment fn fs() -> @location(0) vec4f { return vec4f(1); }' });
    const blend = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const formats = {};
    for (const f of WGPU_FORMATS) {
      const r = {}; formats[f] = r;
      const astc = /^astc-(\d+)x(\d+)/.exec(f), size = astc ? [+astc[1], +astc[2]] : [4, 4];
      const depth = /depth|stencil/.test(f), compressed = /^(bc|etc2|eac|astc)/.test(f), integer = /(uint|sint)$/.test(f);
      r.sampled = await scoped(() => mk({ size, format: f, usage: TU.TEXTURE_BINDING }));
      if (typeof r.sampled === 'string') { r.createThrows = r.sampled.slice('exception:'.length); r.sampled = false; continue; }
      if (r.sampled !== true) continue;
      if (!compressed) r.renderable = await scoped(() => mk({ size, format: f, usage: TU.RENDER_ATTACHMENT }));
      if (!compressed && !depth) {
        r.storage = {};
        for (const access of ['write-only', 'read-only', 'read-write']) r.storage[access] = await scoped(() => dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, storageTexture: { access, format: f } }] }));
      }
      if (!depth) r.filterable = await scoped(() => { const t = mk({ size, format: f, usage: TU.TEXTURE_BINDING }); const l = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } }] }); dev.createBindGroup({ layout: l, entries: [{ binding: 0, resource: t.createView() }] }); });
      if (r.renderable === true && !depth && !integer) r.blendable = await scoped(() => dev.createRenderPipeline({ layout: 'auto', vertex: { module: fsm, entryPoint: 'vs' }, fragment: { module: fsm, entryPoint: 'fs', targets: [{ format: f, blend }] }, primitive: { topology: 'point-list' } }));
      if (r.renderable === true) r.multisample4 = await scoped(() => mk({ size, format: f, sampleCount: 4, usage: TU.RENDER_ATTACHMENT }));
      if (r.multisample4 === true && !depth && !integer) r.resolve = await scoped(() => { const ms = mk({ size, format: f, sampleCount: 4, usage: TU.RENDER_ATTACHMENT }); const rt = mk({ size, format: f, usage: TU.RENDER_ATTACHMENT }); const e = dev.createCommandEncoder(); const p = e.beginRenderPass({ colorAttachments: [{ view: ms.createView(), resolveTarget: rt.createView(), loadOp: 'clear', storeOp: 'discard' }] }); p.end(); e.finish(); });
      while (live.length) live.pop().destroy();
    }
    dev.destroy();
    return { available: true, featuresEnabled, sampleCountsTested: [1, 4], method: 'validation error scopes on createTexture (sampled, render attachment, sampleCount 4), storage-texture bind group layouts (write-only, read-only, read-write), a float-sampleType bind group (filterable), a blended render pipeline (blendable) and an encoded MSAA resolve pass (resolve); createThrows (a TypeError) means the browser does not know the format or its required feature is not enabled on this adapter', formats };
  }

  // ---------- Layer B: WebGPU numerics ----------
  async function webgpuNumerics(device, inputs) {
    const N = inputs.length;
    const code = `
      struct P { fn_id: u32 };
      @group(0) @binding(0) var<storage, read> xin: array<f32>;
      @group(0) @binding(1) var<storage, read_write> yout: array<u32>;
      @group(0) @binding(2) var<uniform> p: P;
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
        let i = g.x; if (i >= arrayLength(&xin)) { return; }
        let x = xin[i]; var y: f32;
        switch p.fn_id {
          case 0u: { y = sin(x); } case 1u: { y = cos(x); } case 2u: { y = tan(x); } case 3u: { y = exp(x); }
          case 4u: { y = exp2(x); } case 5u: { y = log(x); } case 6u: { y = log2(x); } case 7u: { y = sqrt(x); }
          case 8u: { y = inverseSqrt(x); } default: { y = atan(x); }
        }
        yout[i] = bitcast<u32>(y);
      }`;
    const special = `
      @group(0) @binding(0) var<storage, read> s: array<f32>;
      @group(0) @binding(1) var<storage, read_write> o: array<u32>;
      @compute @workgroup_size(1) fn main() {
        o[0] = bitcast<u32>(s[0] * s[0] + s[1]);
        o[1] = bitcast<u32>(s[2] * s[3]);
        o[2] = bitcast<u32>(s[4] * s[5]);
        o[3] = bitcast<u32>(s[6] / s[7]);
        o[4] = bitcast<u32>(s[8] / s[9]);
        o[5] = bitcast<u32>(sqrt(s[10]));
        o[6] = bitcast<u32>(s[11] * s[11]);
        o[7] = bitcast<u32>(min(s[6] / s[7], s[3]));
      }`;
    const mk = (size, usage, data) => { const b = device.createBuffer({ size, usage, mappedAtCreation: !!data }); if (data) { new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer)); b.unmap(); } return b; };
    const S = GPUBufferUsage;
    const read = async (src, size) => { const r = mk(size, S.COPY_DST | S.MAP_READ); const e = device.createCommandEncoder(); e.copyBufferToBuffer(src, 0, r, 0, size); device.queue.submit([e.finish()]); await r.mapAsync(GPUMapMode.READ); const out = new Uint32Array(r.getMappedRange().slice(0)); r.unmap(); r.destroy(); return out; };
    const xin = mk(N * 4, S.STORAGE, inputs); const yout = mk(N * 4, S.STORAGE | S.COPY_SRC); const uni = mk(16, S.UNIFORM | S.COPY_DST);
    const pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
    const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: xin } }, { binding: 1, resource: { buffer: yout } }, { binding: 2, resource: { buffer: uni } }] });
    const funcs = [];
    for (let f = 0; f < FUNCS.length; f++) {
      device.queue.writeBuffer(uni, 0, new Uint32Array([f, 0, 0, 0]));
      const e = device.createCommandEncoder(); const p = e.beginComputePass(); p.setPipeline(pipe); p.setBindGroup(0, bg); p.dispatchWorkgroups(N / 64); p.end(); device.queue.submit([e.finish()]);
      funcs.push(await summarise(inputs, await read(yout, N * 4), f));
    }
    const sIn = mk(SPECIAL_IN.byteLength, S.STORAGE, SPECIAL_IN); const sOut = mk(64, S.STORAGE | S.COPY_SRC);
    const sp = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: special }), entryPoint: 'main' } });
    const sbg = device.createBindGroup({ layout: sp.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: sIn } }, { binding: 1, resource: { buffer: sOut } }] });
    { const e = device.createCommandEncoder(); const p = e.beginComputePass(); p.setPipeline(sp); p.setBindGroup(0, sbg); p.dispatchWorkgroups(1); p.end(); device.queue.submit([e.finish()]); }
    const specialBits = await read(sOut, 32);
    [xin, yout, uni, sIn, sOut].forEach((b) => b.destroy());
    return { stage: 'compute', inputs: N, inputsSha256: await sha256(new Uint8Array(inputs.buffer.slice(0))), functions: funcs, special: interpretSpecial(specialBits) };
  }

  // Texture filtering weights: sample a 2x1 r8unorm texture (0, 255) at 257 sub-texel positions.
  async function webgpuFilterWeights(device) {
    const tex = device.createTexture({ size: [2, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: tex }, new Uint8Array([0, 255]), { bytesPerRow: 256 }, [2, 1]);
    const smp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge' });
    const out = device.createBuffer({ size: 257 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const code = `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler; @group(0) @binding(2) var<storage, read_write> o: array<f32>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3u) { let u = (0.5 + f32(g.x) / 256.0) / 2.0; o[g.x] = textureSampleLevel(t, s, vec2f(u, 0.5), 0.0).r; }`;
    const pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
    const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: smp }, { binding: 2, resource: { buffer: out } }] });
    const r = device.createBuffer({ size: 257 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = device.createCommandEncoder(); const p = e.beginComputePass(); p.setPipeline(pipe); p.setBindGroup(0, bg); p.dispatchWorkgroups(257); p.end(); e.copyBufferToBuffer(out, 0, r, 0, 257 * 4); device.queue.submit([e.finish()]);
    await r.mapAsync(GPUMapMode.READ); const w = Array.from(new Float32Array(r.getMappedRange().slice(0))); r.unmap();
    const distinct = new Set(w).size;
    return { positions: 257, distinctWeights: distinct, impliedSubtexelBits: +Math.log2(Math.max(1, distinct - 1)).toFixed(2), weights: w };
  }

  // ---------- Layer B: WebGL numerics (vertex stage, transform feedback) ----------
  function webglNumerics(inputs) {
    const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return null;
    const names = ['sin(x)', 'cos(x)', 'tan(x)', 'exp(x)', 'exp2(x)', 'log(x)', 'log2(x)', 'sqrt(x)', 'inversesqrt(x)', 'atan(x)'];
    const compile = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh)); return sh; };
    const fsrc = '#version 300 es\nprecision highp float; out vec4 c; void main(){ c = vec4(0); }';
    const prog = (body) => { const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, `#version 300 es\nprecision highp float; in float x; out float r; void main(){ ${body} gl_Position = vec4(0); }`)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsrc)); gl.bindAttribLocation(p, 0, 'x'); gl.transformFeedbackVaryings(p, ['r'], gl.SEPARATE_ATTRIBS); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
    const run = (p, data, count) => {
      const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
      const ob = gl.createBuffer(); gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, ob); gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, count * 4, gl.STREAM_READ);
      gl.useProgram(p); gl.enable(gl.RASTERIZER_DISCARD); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, ob); gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, count); gl.endTransformFeedback(); gl.disable(gl.RASTERIZER_DISCARD);
      const out = new Uint32Array(count); gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null); return out;
    };
    const results = [];
    for (let f = 0; f < names.length; f++) results.push(run(prog(`r = ${names[f]};`), inputs, inputs.length));
    // special values: inputs come from a uniform array indexed by gl_VertexID
    const sprog = (() => { const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, `#version 300 es\nprecision highp float; uniform float s[12]; out float r; void main(){ int i = gl_VertexID; float v = 0.0;
      if (i == 0) v = s[0] * s[0] + s[1]; else if (i == 1) v = s[2] * s[3]; else if (i == 2) v = s[4] * s[5]; else if (i == 3) v = s[6] / s[7]; else if (i == 4) v = s[8] / s[9]; else if (i == 5) v = sqrt(s[10]); else if (i == 6) v = s[11] * s[11]; else v = min(s[6] / s[7], s[3]);
      r = v; gl_Position = vec4(0); }`)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsrc)); gl.transformFeedbackVaryings(p, ['r'], gl.SEPARATE_ATTRIBS); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; })();
    gl.useProgram(sprog); gl.uniform1fv(gl.getUniformLocation(sprog, 's[0]'), SPECIAL_IN);
    gl.disableVertexAttribArray(0);
    const ob = gl.createBuffer(); gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, ob); gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 32, gl.STREAM_READ);
    gl.enable(gl.RASTERIZER_DISCARD); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, ob); gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, 8); gl.endTransformFeedback(); gl.disable(gl.RASTERIZER_DISCARD);
    const sbits = new Uint32Array(8); gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, sbits);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { results, special: interpretSpecial(sbits) };
  }

  // ---------- Layer B: MSAA sample positions ----------
  function glProgram(gl, vs, fs) { const c = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; }; const p = gl.createProgram(); gl.attachShader(p, c(gl.VERTEX_SHADER, vs)); gl.attachShader(p, c(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }
  // WebGL 2: coverage count per pixel from the resolved value of an N-sample RGBA8 renderbuffer (white geometry).
  function webglSamplePositions() {
    const gl = document.createElement('canvas').getContext('webgl2', { antialias: false }); if (!gl) return null;
    const counts = Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES) || []).filter((n) => n > 1).sort((a, b) => a - b);
    const geo = sampleProbeGeometry(false);
    const p = glProgram(gl, '#version 300 es\nlayout(location = 0) in vec2 p; void main(){ gl_Position = vec4(p, 0, 1); }', '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(1.0); }');
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, geo, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const rs = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rs); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, SP_W, SP_H);
    const fs = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fs); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rs);
    const results = [];
    for (const req of counts) {
      const rm = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rm); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, req, gl.RGBA8, SP_W, SP_H);
      const N = gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_SAMPLES);
      const fm = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fm); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rm);
      gl.viewport(0, 0, SP_W, SP_H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.useProgram(p); gl.drawArrays(gl.TRIANGLES, 0, geo.length / 2);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fm); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fs); gl.blitFramebuffer(0, 0, SP_W, SP_H, 0, 0, SP_W, SP_H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fs); const px = new Uint8Array(SP_W * SP_H * 4); gl.readPixels(0, 0, SP_W, SP_H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const rowCounts = SP_SWEEPS.map((_, k) => Array.from({ length: SP_STEPS }, (_, i) => Math.round((px[(2 * k * SP_W + 2 * i) * 4] * N) / 255)));
      results.push({ requestedSamples: req, ...derivePositions(rowCounts, N, false), rowCounts });
      gl.deleteFramebuffer(fm); gl.deleteRenderbuffer(rm);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { api: 'webgl2', method: 'RGBA8 multisample renderbuffer, sub-pixel half-plane sweeps (x, y, x+y, x-y, x+2y) at 1/64-pixel steps, one isolated pixel per step, resolved by blitFramebuffer; coverage count = round(R * N / 255)', sampleCounts: results };
  }
  // WebGPU: 4x multisampled texture read per sample with textureLoad, so positions come with their sample index.
  async function webgpuSamplePositions(device) {
    const geo = sampleProbeGeometry(true), fmt = 'rgba8unorm';
    const vb = device.createBuffer({ size: geo.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(vb, 0, geo);
    const m = device.createShaderModule({ code: '@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0, 1); } @fragment fn fs() -> @location(0) vec4f { return vec4f(1); }' });
    const pipe = device.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs', buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }] }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: fmt }] }, multisample: { count: 4 } });
    const ms = device.createTexture({ size: [SP_W, SP_H], format: fmt, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const cm = device.createShaderModule({ code: `@group(0) @binding(0) var t: texture_multisampled_2d<f32>; @group(0) @binding(1) var<storage, read_write> o: array<u32>;
      @compute @workgroup_size(${SP_STEPS}) fn main(@builtin(global_invocation_id) g: vec3u) { var m = 0u; for (var s = 0u; s < 4u; s++) { if (textureLoad(t, vec2u(2u * g.x, 2u * g.y), s).r > 0.5) { m = m | (1u << s); } } o[g.y * ${SP_STEPS}u + g.x] = m; }` });
    const cp = device.createComputePipeline({ layout: 'auto', compute: { module: cm, entryPoint: 'main' } });
    const OB = SP_STEPS * SP_SWEEPS.length * 4;
    const ob = device.createBuffer({ size: OB, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const rb = device.createBuffer({ size: OB, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const bg = device.createBindGroup({ layout: cp.getBindGroupLayout(0), entries: [{ binding: 0, resource: ms.createView() }, { binding: 1, resource: { buffer: ob } }] });
    const e = device.createCommandEncoder();
    const rp = e.beginRenderPass({ colorAttachments: [{ view: ms.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] }); rp.setPipeline(pipe); rp.setVertexBuffer(0, vb); rp.draw(geo.length / 2); rp.end();
    const c = e.beginComputePass(); c.setPipeline(cp); c.setBindGroup(0, bg); c.dispatchWorkgroups(1, SP_SWEEPS.length); c.end();
    e.copyBufferToBuffer(ob, 0, rb, 0, OB); device.queue.submit([e.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const masks = new Uint32Array(rb.getMappedRange().slice(0)); rb.unmap();
    [vb, ob, rb].forEach((b) => b.destroy()); ms.destroy();
    const rowCounts = SP_SWEEPS.map((_, k) => Array.from({ length: SP_STEPS }, (_, i) => { let v = masks[k * SP_STEPS + i], n = 0; while (v) { n += v & 1; v >>>= 1; } return n; }));
    const perSample = [0, 1, 2, 3].map((s) => { const bit = (k) => Array.from({ length: SP_STEPS }, (_, i) => (masks[k * SP_STEPS + i] >>> s) & 1); const x = coverageToCoords(bit(0), 1).coords[0], y = coverageToCoords(bit(1), 1).coords[0], sum = coverageToCoords(bit(2), 1, 2).coords[0], diff = coverageToCoords(bit(3), 1, 2, -1).coords[0], e = coverageToCoords(bit(4), 1, 3).coords[0]; return { index: s, x, y, sweepsConsistent: Math.abs(x + y - sum) <= 2 / SP_STEPS && Math.abs(x - y - diff) <= 2 / SP_STEPS && Math.abs(x + 2 * y - e) <= 3 / SP_STEPS }; });
    return { api: 'webgpu', method: 'rgba8unorm 4x multisampled texture, the same five sweeps, read per sample index with textureLoad in a compute pass', ...derivePositions(rowCounts, 4, true), perSample, rowCounts };
  }

  // ---------- Layer B: blend and conversion rounding (unorm8 and sRGB ramps) ----------
  // Rows 0-5: fp32 values (x + offset) / 255 written without blending (float -> unorm8 / sRGB conversion). Rows 6-17:
  // destination filled with x / 255 (RGBA8) or the sRGB-decoded value (SRGB8_ALPHA8), read back, then blended with
  // SRC_ALPHA, ONE_MINUS_SRC_ALPHA from a constant (c, c, c, a). Values are passed through an R32F texture with
  // texelFetch so the exact fp32 inputs are known.
  async function webglBlendRounding(target) {
    const gl = document.createElement('canvas').getContext('webgl2', { antialias: false }); if (!gl) return null;
    const W = 256, NC = BLEND_CONV_OFFSETS.length, rows = NC + BLEND_CASES.length, srgb = target === 'SRGB8_ALPHA8';
    const data = new Float32Array(W * (NC + 1));
    BLEND_CONV_OFFSETS.forEach((off, k) => { for (let x = 0; x < W; x++) data[k * W + x] = Math.fround((x + off) / 255); });
    for (let x = 0; x < W; x++) data[NC * W + x] = Math.fround(srgb ? srgbToLinear(x / 255) : x / 255);
    const dt = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dt); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, W, NC + 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, NC + 1, gl.RED, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const tt = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tt); gl.texStorage2D(gl.TEXTURE_2D, 1, gl[target], W, rows);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tt, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return { target, available: false };
    const vs = '#version 300 es\nlayout(location = 0) in vec2 p; void main(){ gl_Position = vec4(p, 0, 1); }';
    const p1 = glProgram(gl, vs, `#version 300 es\nprecision highp float; precision highp int; uniform highp sampler2D d; out vec4 o; void main(){ int y = int(gl_FragCoord.y); float v = texelFetch(d, ivec2(int(gl_FragCoord.x), min(y, ${NC})), 0).r; o = vec4(v, v, v, 1.0); }`);
    const p2 = glProgram(gl, vs, '#version 300 es\nprecision highp float; uniform vec4 c; out vec4 o; void main(){ o = c; }');
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, W, rows); gl.disable(gl.BLEND); gl.useProgram(p1); gl.bindTexture(gl.TEXTURE_2D, dt); gl.uniform1i(gl.getUniformLocation(p1, 'd'), 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const before = new Uint8Array(W * rows * 4); gl.readPixels(0, 0, W, rows, gl.RGBA, gl.UNSIGNED_BYTE, before);
    gl.useProgram(p2); const cl = gl.getUniformLocation(p2, 'c'); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.SCISSOR_TEST);
    BLEND_CASES.forEach(([c, a], j) => { gl.scissor(0, NC + j, W, 1); gl.uniform4f(cl, c, c, c, a); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); });
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);
    const after = new Uint8Array(W * rows * 4); gl.readPixels(0, 0, W, rows, gl.RGBA, gl.UNSIGNED_BYTE, after);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    const rowR = (buf, y) => { const r = new Uint8Array(W); for (let x = 0; x < W; x++) r[x] = buf[(y * W + x) * 4]; return r; };
    const rRows = new Uint8Array(W * rows); const conversion = [], blend = [];
    for (let k = 0; k < NC; k++) { const g = rowR(before, k); rRows.set(g, k * W); conversion.push({ offset: BLEND_CONV_OFFSETS[k], ...analyseConversion(data.subarray(k * W, (k + 1) * W), g, srgb), rowSha256: await sha256(g) }); }
    for (let j = 0; j < BLEND_CASES.length; j++) { const [c, a] = BLEND_CASES[j], dst = rowR(before, NC + j), g = rowR(after, NC + j); rRows.set(g, (NC + j) * W); blend.push({ src: c, alpha: a, ...analyseBlend(dst, g, c, a, srgb), dstSha256: await sha256(dst), rowSha256: await sha256(g) }); }
    return { target, available: true, width: W, conversion, blend, rRowsBase64: b64(rRows), rRowsSha256: await sha256(rRows) };
  }

  // ---------- Reference scenes (kit implementations of reference/scenes/manifest.json ids) ----------
  // Scenes whose implementation is unchanged from v0.1.0 keep their variant text, so their hashes stay comparable.
  async function canvasResult(canvas, pixels) { return { width: canvas.width, height: canvas.height, rgbaSha256: await sha256(pixels), png: canvas.toDataURL('image/png') }; }
  const thinTriangles = () => { const v = []; for (let k = 0; k < 48; k++) { const a = (k / 48) * Math.PI * 2, b = a + 0.035; v.push(0, 0, Math.cos(a) * 0.95, Math.sin(a) * 0.95, Math.cos(b) * 0.95, Math.sin(b) * 0.95); } return new Float32Array(v); };
  async function sceneWebglTrianglesMsaa(samples = 4) {
    const W = 256, c = document.createElement('canvas'); c.width = c.height = W; const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    const p = glProgram(gl, '#version 300 es\nin vec2 p; void main(){ gl_Position = vec4(p, 0, 1); }', '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(1.0, 0.85, 0.2, 1.0); }');
    const v = thinTriangles();
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, W, W);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
    gl.viewport(0, 0, W, W); gl.clearColor(0.05, 0.05, 0.1, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.useProgram(p); gl.drawArrays(gl.TRIANGLES, 0, v.length / 2);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); gl.blitFramebuffer(0, 0, W, W, 0, 0, W, W, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); const px = new Uint8Array(W * W * 4); gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return samples === 4
      ? { scene: 'webgl-triangles-msaa', variantId: 'webgl2-rb4x', implementation: 'kit-v0', variant: 'kit-v0: 48 thin triangles, explicit 4x MSAA renderbuffer resolved by blit', ...(await canvasResult(c, px)) }
      : { scene: 'webgl-triangles-msaa', variantId: `webgl2-rb${samples}x`, implementation: 'kit-v0.2', variant: `kit-v0.2: 48 thin triangles, explicit ${samples}x MSAA renderbuffer resolved by blit`, ...(await canvasResult(c, px)) };
  }
  // Default framebuffer with the context's own antialias choice (manifest: "WebGL 1 and 2 triangles with antialias true/false").
  async function sceneWebglTrianglesDefaultFb(type, antialias) {
    const W = 256, c = document.createElement('canvas'); c.width = c.height = W; const gl = c.getContext(type, { antialias, preserveDrawingBuffer: true }); if (!gl) return null;
    const p = glProgram(gl, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }', 'precision mediump float; void main(){ gl_FragColor = vec4(1.0, 0.85, 0.2, 1.0); }');
    const v = thinTriangles();
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW); gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, W, W); gl.clearColor(0.05, 0.05, 0.1, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.useProgram(p); gl.drawArrays(gl.TRIANGLES, 0, v.length / 2);
    const px = new Uint8Array(W * W * 4); gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const details = { contextAntialias: gl.getContextAttributes().antialias, samples: gl.getParameter(gl.SAMPLES), sampleBuffers: gl.getParameter(gl.SAMPLE_BUFFERS) };
    const res = await canvasResult(c, px); gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { scene: 'webgl-triangles-msaa', variantId: `${type}-default-fb-aa-${antialias ? 'on' : 'off'}`, implementation: 'kit-v0.2', variant: `kit-v0.2: 48 thin triangles, ${type === 'webgl' ? 'WebGL 1' : 'WebGL 2'} default framebuffer, antialias ${antialias}`, details, ...res };
  }
  async function sceneWebglPrecision() {
    const W = 256, c = document.createElement('canvas'); c.width = c.height = W; const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    const p = glProgram(gl, '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0, 1); }',
      '#version 300 es\nprecision highp float; in vec2 uv; out vec4 o; void main(){ float a = sin(uv.x * 123.456) * cos(uv.y * 78.9) + fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5453); o = vec4(fract(a), pow(uv.x, 2.2), exp(-uv.y * 3.0), 1.0); }');
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(p); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); const px = new Uint8Array(W * W * 4); gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return { scene: 'webgl-precision', variantId: 'highp-hash', implementation: 'kit-v0', variant: 'kit-v0: full-screen highp transcendental/fract hash shader', ...(await canvasResult(c, px)) };
  }
  // v0.2 fix: a real 3D plane (y = -1, x in [-8, 8], z in [-0.6, -60]) seen by a camera pitched down 20 degrees with a
  // 60-degree perspective projection. w = -z_view differs per vertex, so the hardware's perspective-correct
  // interpolation makes the plane recede consistently across both triangles (v0.1 faked depth in 2D per triangle).
  async function sceneWebglTextureFiltering(aniso = true) {
    const W = 256, c = document.createElement('canvas'); c.width = c.height = W; const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    const T = 64, tex = new Uint8Array(T * T * 4); for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const on = ((x >> 2) ^ (y >> 2)) & 1; tex.set(on ? [255, 255, 255, 255] : [20, 40, 200, 255], (y * T + x) * 4); }
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, T, T, 0, gl.RGBA, gl.UNSIGNED_BYTE, tex); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const af = aniso && gl.getExtension('EXT_texture_filter_anisotropic'); if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 16);
    const p = glProgram(gl, `#version 300 es
layout(location = 0) in vec3 p; out vec2 uv;
const float F = 1.7320508; // 1 / tan(30 deg): 60-degree vertical field of view, aspect 1
const float N = 0.1, FAR = 100.0;
const float C = 0.9396926, S = 0.3420201; // cos and sin of the 20-degree downward pitch
void main(){
  uv = vec2(p.x, -p.z) * 0.5;
  float yv = p.y * C - p.z * S, zv = p.y * S + p.z * C;
  gl_Position = vec4(p.x * F, yv * F, zv * (FAR + N) / (N - FAR) + 2.0 * FAR * N / (N - FAR), -zv);
}`, '#version 300 es\nprecision highp float; in vec2 uv; uniform sampler2D t; out vec4 o; void main(){ o = texture(t, uv); }');
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-8, -1, -0.6, 8, -1, -0.6, -8, -1, -60, 8, -1, -60]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, W, W); gl.useProgram(p); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); const px = new Uint8Array(W * W * 4); gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const res = await canvasResult(c, px); gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { scene: 'webgl-texture-filtering', variantId: af ? 'perspective-trilinear-aniso16' : 'perspective-trilinear', implementation: 'kit-v0.2', variant: `kit-v0.2: true-perspective receding checkerboard plane (per-vertex w), trilinear${af ? ' + 16x anisotropic' : ''}`, details: { anisotropyRequested: aniso, anisotropyApplied: !!af }, ...res };
  }
  async function sceneWebgpuBasic(device) {
    const W = 256, fmt = 'rgba8unorm';
    const code = `struct V { @builtin(position) p: vec4f, @location(0) c: vec3f };
      @vertex fn vs(@builtin(vertex_index) i: u32) -> V { var P = array(vec2f(0.0, 0.9), vec2f(-0.85, -0.8), vec2f(0.8, -0.6)); var C = array(vec3f(1,0,0), vec3f(0,1,0), vec3f(0,0,1)); return V(vec4f(P[i], 0, 1), C[i]); }
      @fragment fn fs(v: V) -> @location(0) vec4f { return vec4f(v.c, 1); }`;
    const m = device.createShaderModule({ code });
    const pipe = device.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: fmt }] }, multisample: { count: 4 } });
    const msaa = device.createTexture({ size: [W, W], format: fmt, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const res = device.createTexture({ size: [W, W], format: fmt, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const buf = device.createBuffer({ size: W * W * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = device.createCommandEncoder(); const pass = e.beginRenderPass({ colorAttachments: [{ view: msaa.createView(), resolveTarget: res.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0.05, 0.05, 0.1, 1] }] });
    pass.setPipeline(pipe); pass.draw(3); pass.end(); e.copyTextureToBuffer({ texture: res }, { buffer: buf, bytesPerRow: W * 4 }, [W, W]); device.queue.submit([e.finish()]);
    await buf.mapAsync(GPUMapMode.READ); const px = new Uint8Array(buf.getMappedRange().slice(0)); buf.unmap();
    const c = document.createElement('canvas'); c.width = c.height = W; const ctx = c.getContext('2d'); ctx.putImageData(new ImageData(new Uint8ClampedArray(px), W, W), 0, 0);
    [msaa, res].forEach((t) => t.destroy()); buf.destroy();
    return { scene: 'webgpu-basic', variantId: 'vertex-colour-msaa4', implementation: 'kit-v0', variant: 'kit-v0: vertex-colour triangle, 4x MSAA resolve, rgba8unorm', width: W, height: W, rgbaSha256: await sha256(px), png: c.toDataURL('image/png') };
  }
  // Manifest: "WebGPU render pass with MSAA 4x, sampler filtering and storage-texture write".
  async function sceneWebgpuStorageSampler(device) {
    const W = 256, T = 64, fmt = 'rgba8unorm', TU = GPUTextureUsage;
    const st = device.createTexture({ size: [T, T], format: fmt, usage: TU.STORAGE_BINDING | TU.TEXTURE_BINDING });
    const cm = device.createShaderModule({ code: `@group(0) @binding(0) var o: texture_storage_2d<rgba8unorm, write>;
      @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) { let k = ((g.x >> 3u) ^ (g.y >> 3u)) & 1u; textureStore(o, g.xy, vec4f(f32(g.x) / 63.0, f32(g.y) / 63.0, f32(k), 1.0)); }` });
    const cp = device.createComputePipeline({ layout: 'auto', compute: { module: cm, entryPoint: 'main' } });
    const rm = device.createShaderModule({ code: `struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f };
      @vertex fn vs(@builtin(vertex_index) i: u32) -> V { var P = array(vec2f(-0.7, -0.5), vec2f(0.5, -0.8), vec2f(-0.4, 0.8), vec2f(0.8, 0.45)); var U = array(vec2f(0, 1), vec2f(1, 1), vec2f(0, 0), vec2f(1, 0)); return V(vec4f(P[i], 0, 1), U[i] * 2.5); }
      @group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler;
      @fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(t, s, v.uv); }` });
    const rp = device.createRenderPipeline({ layout: 'auto', vertex: { module: rm, entryPoint: 'vs' }, fragment: { module: rm, entryPoint: 'fs', targets: [{ format: fmt }] }, primitive: { topology: 'triangle-strip' }, multisample: { count: 4 } });
    const smp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    const msaa = device.createTexture({ size: [W, W], format: fmt, sampleCount: 4, usage: TU.RENDER_ATTACHMENT });
    const res = device.createTexture({ size: [W, W], format: fmt, usage: TU.RENDER_ATTACHMENT | TU.COPY_SRC });
    const buf = device.createBuffer({ size: W * W * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = device.createCommandEncoder();
    const c1 = e.beginComputePass(); c1.setPipeline(cp); c1.setBindGroup(0, device.createBindGroup({ layout: cp.getBindGroupLayout(0), entries: [{ binding: 0, resource: st.createView() }] })); c1.dispatchWorkgroups(T / 8, T / 8); c1.end();
    const pass = e.beginRenderPass({ colorAttachments: [{ view: msaa.createView(), resolveTarget: res.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0.05, 0.05, 0.1, 1] }] });
    pass.setPipeline(rp); pass.setBindGroup(0, device.createBindGroup({ layout: rp.getBindGroupLayout(0), entries: [{ binding: 0, resource: st.createView() }, { binding: 1, resource: smp }] })); pass.draw(4); pass.end();
    e.copyTextureToBuffer({ texture: res }, { buffer: buf, bytesPerRow: W * 4 }, [W, W]); device.queue.submit([e.finish()]);
    await buf.mapAsync(GPUMapMode.READ); const px = new Uint8Array(buf.getMappedRange().slice(0)); buf.unmap();
    const c = document.createElement('canvas'); c.width = c.height = W; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), W, W), 0, 0);
    [st, msaa, res].forEach((t) => t.destroy()); buf.destroy();
    return { scene: 'webgpu-basic', variantId: 'storage-write-linear-sampler-msaa4', implementation: 'kit-v0.2', variant: 'kit-v0.2: compute pass writes a 64x64 rgba8unorm storage texture; a rotated quad samples it (linear, repeat x2.5) into a 4x MSAA target, resolved', width: W, height: W, rgbaSha256: await sha256(px), png: c.toDataURL('image/png') };
  }
  async function sceneCanvas2dPaths() {
    const c = document.createElement('canvas'); c.width = 300; c.height = 150; const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 300, 150); g.addColorStop(0, '#f60'); g.addColorStop(1, '#06c'); x.fillStyle = g; x.fillRect(0, 0, 300, 150);
    x.beginPath(); x.arc(200, 90, 40, 0, Math.PI * 1.7); x.lineWidth = 3.3; x.strokeStyle = 'rgba(255,255,255,0.6)'; x.stroke();
    x.beginPath(); x.moveTo(20, 20); x.bezierCurveTo(80, 140, 120, -40, 180, 60); x.lineWidth = 1.25; x.strokeStyle = '#111'; x.stroke();
    x.shadowBlur = 8; x.shadowColor = '#0f0'; x.fillStyle = 'rgba(0,0,0,0.7)'; x.fillRect(30, 80, 60, 40);
    const px = new Uint8Array(x.getImageData(0, 0, 300, 150).data.buffer);
    return { scene: 'canvas2d-paths', variantId: 'basic', implementation: 'kit-v0', variant: 'kit-v0: gradient, arc, bezier, shadowed rect (no text)', ...(await canvasResult(c, px)) };
  }
  const pixelCanvas = (n, fn) => { const s = document.createElement('canvas'); s.width = s.height = n; const x = s.getContext('2d'); const id = x.createImageData(n, n); for (let y = 0; y < n; y++) for (let i = 0; i < n; i++) id.data.set(fn(i, y), (y * n + i) * 4); x.putImageData(id, 0, 0); return s; };
  async function sceneCanvas2dImagesFilters() {
    const small = pixelCanvas(32, (i, y) => [i * 8, y * 8, (((i >> 2) ^ (y >> 2)) & 1) * 255, 255]);
    const fine = pixelCanvas(128, (i, y) => (((i ^ y) & 1) ? [255, 255, 255, 255] : [(i * 2) & 255, 0, (y * 2) & 255, 255]));
    const c = document.createElement('canvas'); c.width = 384; c.height = 256; const x = c.getContext('2d');
    x.fillStyle = '#202020'; x.fillRect(0, 0, 384, 256);
    [[false, 'low'], [true, 'low'], [true, 'medium'], [true, 'high']].forEach(([on, q], k) => { x.imageSmoothingEnabled = on; x.imageSmoothingQuality = q; x.drawImage(small, k * 96, 0, 96, 96); x.drawImage(fine, k * 96 + 16, 104, 64, 64); });
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'low';
    const filterSupported = 'filter' in x;
    ['blur(2px)', 'drop-shadow(3px 3px 2px rgba(0, 0, 0, 0.8))', 'contrast(1.4) saturate(1.6) hue-rotate(30deg)', 'grayscale(1) brightness(1.2)'].forEach((f, k) => { x.filter = f; x.drawImage(small, k * 96 + 12, 180, 64, 64); x.filter = 'none'; });
    const px = new Uint8Array(x.getImageData(0, 0, 384, 256).data.buffer);
    return { scene: 'canvas2d-images-filters', variantId: 'smoothing-and-filters', implementation: 'kit-v0.2', variant: 'kit-v0.2: 32px synthetic image upscaled x3 and 128px one-pixel checker downscaled to 64px with smoothing off/low/medium/high; ctx.filter blur, drop-shadow, contrast+saturate+hue-rotate, grayscale+brightness (no text, no external images)', details: { filterSupported }, ...(await canvasResult(c, px)) };
  }
  // Canvas 2D gradients as the in-page proxy for the manifest's CSS gradients (a CSS rendering needs a runner screenshot).
  async function sceneColorGradientsBanding() {
    const c = document.createElement('canvas'); c.width = 512; c.height = 320; const x = c.getContext('2d');
    const lin = (x0, x1, stops) => { const g = x.createLinearGradient(x0, 0, x1, 0); stops.forEach(([o, s]) => g.addColorStop(o, s)); return g; };
    x.fillStyle = lin(0, 512, [[0, 'rgb(16,16,16)'], [1, 'rgb(48,48,48)']]); x.fillRect(0, 0, 512, 64);
    x.fillStyle = lin(0, 512, [[0, '#000'], [1, '#fff']]); x.fillRect(0, 64, 512, 64);
    const rad = x.createRadialGradient(128, 192, 0, 128, 192, 120); rad.addColorStop(0, 'rgb(30,10,60)'); rad.addColorStop(1, 'rgb(60,30,90)'); x.fillStyle = rad; x.fillRect(0, 128, 256, 128);
    const conic = typeof x.createConicGradient === 'function';
    if (conic) { const g = x.createConicGradient(0.3, 384, 192); [[0, '#f00'], [1 / 3, '#0f0'], [2 / 3, '#00f'], [1, '#f00']].forEach(([o, s]) => g.addColorStop(o, s)); x.fillStyle = g; x.fillRect(256, 128, 256, 128); }
    for (let yy = 256; yy < 320; yy += 8) for (let xx = 0; xx < 512; xx += 8) { x.fillStyle = ((xx ^ yy) & 8) ? '#ccc' : '#888'; x.fillRect(xx, yy, 8, 8); }
    x.fillStyle = lin(0, 512, [[0, 'rgba(255,0,0,0)'], [1, 'rgba(0,0,255,1)']]); x.fillRect(0, 256, 512, 64);
    const px = new Uint8Array(x.getImageData(0, 0, 512, 320).data.buffer);
    return { scene: 'color-gradients-banding', variantId: 'canvas2d-gradients', implementation: 'kit-v0.2', variant: 'kit-v0.2 proxy: Canvas 2D long linear gradients (16->48 grey over 512px; black->white), radial, conic, and a transparent-to-opaque gradient over a checker', details: { conicGradientSupported: conic }, ...(await canvasResult(c, px)) };
  }
  const BLEND_MODES = ['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
  // Canvas 2D globalCompositeOperation blend modes and an opacity group as the proxy for CSS mix-blend-mode/isolation.
  async function sceneCompositingBlendModes() {
    const T = 64, c = document.createElement('canvas'); c.width = 4 * T; c.height = 5 * T; const x = c.getContext('2d');
    const supported = [];
    BLEND_MODES.forEach((m, k) => {
      const ox = (k % 4) * T, oy = (k >> 2) * T;
      x.save(); x.beginPath(); x.rect(ox, oy, T, T); x.clip(); x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
      let g = x.createLinearGradient(ox, 0, ox + T, 0); g.addColorStop(0, 'rgb(255,64,0)'); g.addColorStop(1, 'rgb(0,128,255)'); x.fillStyle = g; x.fillRect(ox, oy, T, T);
      x.globalCompositeOperation = m; if (x.globalCompositeOperation === m) supported.push(m);
      g = x.createLinearGradient(0, oy, 0, oy + T); g.addColorStop(0, 'rgba(0,255,128,0.15)'); g.addColorStop(1, 'rgba(200,0,255,1)'); x.fillStyle = g;
      x.beginPath(); x.arc(ox + T / 2, oy + T / 2, T * 0.4, 0, Math.PI * 2); x.fill(); x.restore();
    });
    const oy = 4 * T, squares = (ctx, ox, oy2) => { ctx.fillStyle = 'rgb(255,200,0)'; ctx.fillRect(ox + 16, oy2 + 8, 64, 40); ctx.fillStyle = 'rgb(0,90,255)'; ctx.fillRect(ox + 48, oy2 + 20, 64, 40); };
    x.fillStyle = '#fff'; x.fillRect(0, oy, 4 * T, T);
    x.globalAlpha = 0.5; squares(x, 0, oy); x.globalAlpha = 1;
    const grp = document.createElement('canvas'); grp.width = 128; grp.height = T; squares(grp.getContext('2d'), 0, 0);
    x.globalAlpha = 0.5; x.drawImage(grp, 128, oy); x.globalAlpha = 1;
    const px = new Uint8Array(x.getImageData(0, 0, c.width, c.height).data.buffer);
    return { scene: 'compositing-blend-modes', variantId: 'canvas2d-composite-ops', implementation: 'kit-v0.2', variant: 'kit-v0.2 proxy: 16 Canvas 2D globalCompositeOperation blend modes (gradient circle over gradient tile) and per-shape alpha vs an opacity group', details: { modesSupported: supported.length, modesTested: BLEND_MODES.length }, ...(await canvasResult(c, px)) };
  }
  async function sceneCanvas2dP3() {
    const c = document.createElement('canvas'); c.width = 128; c.height = 64; const x = c.getContext('2d', { colorSpace: 'display-p3' });
    const cs = x.getContextAttributes ? x.getContextAttributes().colorSpace : null;
    x.fillStyle = 'color(display-p3 1 0 0)'; x.fillRect(0, 0, 32, 64); x.fillStyle = 'color(display-p3 0 1 0)'; x.fillRect(32, 0, 32, 64); x.fillStyle = 'rgb(255,0,0)'; x.fillRect(64, 0, 32, 64);
    const g = x.createLinearGradient(96, 0, 128, 0); g.addColorStop(0, 'color(display-p3 0 0 1)'); g.addColorStop(1, 'rgb(255,255,0)'); x.fillStyle = g; x.fillRect(96, 0, 32, 64);
    const p3 = x.getImageData(0, 0, 128, 64, { colorSpace: 'display-p3' }), s = x.getImageData(0, 0, 128, 64, { colorSpace: 'srgb' });
    return { scene: 'canvas2d-p3', variantId: 'p3-swatches', implementation: 'kit-v0.2', variant: 'kit-v0.2: display-p3 canvas with p3 red/green, sRGB red and a p3-blue to sRGB-yellow gradient; rgbaSha256 is the display-p3 readback', details: { contextColorSpace: cs, p3ReadbackColorSpace: p3.colorSpace ?? null, srgbReadbackSha256: await sha256(new Uint8Array(s.data.buffer)) }, ...(await canvasResult(c, new Uint8Array(p3.data.buffer))) };
  }

  // canvas2d-text (kit 0.2.4): generic font families only (no named fonts, no web fonts, no font probing). Pixels and
  // metrics follow the platform fonts the generics resolve to and the OS/Skia text rasteriser, as well as the GPU path.
  const TEXT_FAMILIES = ['sans-serif', 'serif', 'monospace'];
  const TEXT_SIZES = [10, 12.5, 16, 21.75, 30];
  const TEXT_SAMPLES = ['Hamburgefonstiv', 'AVAWAYTo', 'Wj0|gq', 'ffi fl ff', '0123456789', 'H'];
  const TEXT_METRIC_SIZES = [16, 21.75];
  const TEXT_METRIC_KEYS = ['width', 'actualBoundingBoxLeft', 'actualBoundingBoxRight', 'actualBoundingBoxAscent', 'actualBoundingBoxDescent', 'fontBoundingBoxAscent', 'fontBoundingBoxDescent', 'emHeightAscent', 'emHeightDescent', 'alphabeticBaseline', 'hangingBaseline', 'ideographicBaseline'];
  async function sceneCanvas2dText() {
    const W = 800, H = 480, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    const guide = (x0, y0, x1, y1) => { x.save(); x.strokeStyle = 'rgba(255,0,0,0.5)'; x.lineWidth = 1; x.beginPath(); x.moveTo(x0, y0); x.lineTo(x1, y1); x.stroke(); x.restore(); };
    x.textAlign = 'left'; x.textBaseline = 'alphabetic';
    const fonts = {};
    // 1. fillText: three families x five sizes (fractional sizes and fractional x positions included).
    let y = 4;
    TEXT_FAMILIES.forEach((fam, fi) => {
      TEXT_SIZES.forEach((sz, si) => {
        x.font = `${sz}px ${fam}`; fonts[`${sz}px ${fam}`] = x.font;
        y += sz * 1.15; x.fillStyle = '#111'; x.fillText(`${sz}px ${fam} Hamburgefonstiv 0123`, 6 + si * 0.25 + fi * 0.1, y);
      });
    });
    // 2. strokeText and fill+stroke, colour text on a colour background.
    x.fillStyle = '#ddeeff'; x.fillRect(560, 0, 240, 120);
    TEXT_FAMILIES.forEach((fam, fi) => {
      x.font = `bold 26px ${fam}`; fonts[`bold 26px ${fam}`] = x.font;
      x.lineWidth = 1.25; x.strokeStyle = '#a00'; x.strokeText('Stroke Ag', 568, 32 + fi * 36);
      x.fillStyle = 'rgba(0,80,200,0.8)'; x.fillText('Ag', 720, 32 + fi * 36); x.lineWidth = 0.6; x.strokeStyle = '#000'; x.strokeText('Ag', 720.5, 32.5 + fi * 36);
    });
    // 3. textAlign variants against a vertical guide.
    const ax = 680.5; guide(ax, 130, ax, 290);
    x.font = '15px sans-serif'; x.fillStyle = '#111';
    ['start', 'end', 'left', 'right', 'center'].forEach((a, k) => { x.textAlign = a; x.fillText(`align ${a}`, ax, 150 + k * 30); });
    x.textAlign = 'left';
    // 4. textBaseline variants against a horizontal guide, one row per family.
    const BASELINES = ['top', 'hanging', 'middle', 'alphabetic', 'ideographic', 'bottom'];
    TEXT_FAMILIES.forEach((fam, fi) => {
      const by = 340.5 + fi * 46; guide(0, by, W, by);
      x.font = `18px ${fam}`;
      BASELINES.forEach((b, k) => { x.textBaseline = b; x.fillStyle = k % 2 ? '#063' : '#306'; x.fillText(`${b.slice(0, 5)}Hg`, 6 + k * 104, by); });
    });
    x.textBaseline = 'alphabetic';
    // 5. Small text with rotation (sub-pixel glyph placement).
    x.save(); x.translate(400, 470); x.rotate(-0.05); x.font = '11px serif'; x.fillStyle = '#222'; x.fillText('rotated 11px serif -0.05 rad', 0, 0); x.restore();
    const px = new Uint8Array(x.getImageData(0, 0, W, H).data.buffer);
    // measureText table, recorded as data.
    const m = document.createElement('canvas').getContext('2d');
    const measureText = [];
    for (const fam of TEXT_FAMILIES) for (const sz of TEXT_METRIC_SIZES) {
      m.font = `${sz}px ${fam}`;
      for (const text of TEXT_SAMPLES) {
        const r = m.measureText(text), row = { family: fam, sizePx: sz, font: m.font, text };
        for (const k of TEXT_METRIC_KEYS) row[k] = typeof r[k] === 'number' ? r[k] : null;
        measureText.push(row);
      }
    }
    const details = {
      families: TEXT_FAMILIES, sizesPx: TEXT_SIZES, textAlign: ['start', 'end', 'left', 'right', 'center'], textBaseline: BASELINES,
      contextFonts: fonts,
      measureText, measureTextSha256: await sha256(new TextEncoder().encode(JSON.stringify(measureText))),
      platformFonts: null,
      platformFontsNote: 'A page cannot read which platform font a generic family resolved to (document.fonts lists only web fonts and the kit does not probe named fonts). The runner\'s DOM scenes (run-cdp.mjs --scenes) record the resolved platform fonts via CSS.getPlatformFontsForNode.',
      fontFaceSetSize: document.fonts ? document.fonts.size : null,
      textRenderingSupported: 'textRendering' in x, fontKerningSupported: 'fontKerning' in x, letterSpacingSupported: 'letterSpacing' in x,
    };
    return { scene: 'canvas2d-text', variantId: 'generic-families', implementation: 'kit-v0.2', variant: 'kit-v0.2.4: fillText/strokeText in sans-serif, serif and monospace at 10/12.5/16/21.75/30 px (fractional sizes and x offsets), bold stroke+fill, textAlign start/end/left/right/center, textBaseline top/hanging/middle/alphabetic/ideographic/bottom, rotated small text; details.measureText holds the metrics table. Depends on the platform fonts and text rasteriser', details, ...(await canvasResult(c, px)) };
  }

  // ---------- Layer D: microbenchmarks ----------
  // Protocol: calibrate a work size so one sample lasts about targetMs, warm up, then reps samples; report the median,
  // quartiles, MAD and a distribution-free 95% interval for the median. Under cross-origin isolation performance.now()
  // is fine-grained (Chromium: 5 us instead of 100 us), so samples can be shorter and more of them fit the same time.
  async function benchWebgpu(device, hasTimestamp, proto) {
    const out = {};
    // FMA chain: 4,194,304 invocations x n iterations x 4 dependent FMAs (2 FLOP each); n is calibrated.
    const inv = 1 << 22;
    const code = `struct K { m: f32, k: f32, n: u32, pad: u32 };
      @group(0) @binding(0) var<storage, read_write> o: array<f32>;
      @group(0) @binding(1) var<uniform> q: K;
      @compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) {
        var a = f32(g.x) * 1e-7; var b = a + 0.5; var c = a + 0.25; var d = a + 0.125;
        for (var i = 0u; i < q.n; i++) { a = fma(a, q.m, q.k); b = fma(b, q.m, q.k); c = fma(c, q.m, q.k); d = fma(d, q.m, q.k); }
        o[g.x] = a + b + c + d; }`;
    const buf = device.createBuffer({ size: inv * 4, usage: GPUBufferUsage.STORAGE });
    const pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
    const kb = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }, { binding: 1, resource: { buffer: kb } }] });
    const qs = hasTimestamp ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const qb = hasTimestamp ? device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
    const qr = hasTimestamp ? device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) : null;
    const fmaOnce = async (iters) => {
      const kd = new DataView(new ArrayBuffer(16)); kd.setFloat32(0, 0.9999, true); kd.setFloat32(4, 0.0001, true); kd.setUint32(8, iters, true); device.queue.writeBuffer(kb, 0, kd.buffer);
      const e = device.createCommandEncoder();
      const p = e.beginComputePass(qs ? { timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
      p.setPipeline(pipe); p.setBindGroup(0, bg); p.dispatchWorkgroups(inv / 256); p.end();
      if (qs) { e.resolveQuerySet(qs, 0, 2, qb, 0); e.copyBufferToBuffer(qb, 0, qr, 0, 16); }
      const t0 = now(); device.queue.submit([e.finish()]); await device.queue.onSubmittedWorkDone(); const ms = now() - t0;
      if (!qs) return { ms };
      await qr.mapAsync(GPUMapMode.READ); const ts = new BigUint64Array(qr.getMappedRange().slice(0)); qr.unmap();
      const rawNs = ts[1] - ts[0]; return { ms, gpuMs: Number(rawNs) / 1e6, rawNs };
    };
    const f = await timed(fmaOnce, { init: 64, min: 16, max: 8192 }, proto);
    const flop = inv * f.scale * 4 * 2;
    const gpu = f.extra.map((x) => x.gpuMs).filter((x) => typeof x === 'number'), gst = gpu.length ? statsOf(gpu) : null;
    const raws = f.extra.map((x) => x.rawNs).filter((x) => typeof x === 'bigint' && x > 0n);
    out.fmaThroughput = {
      unit: 'GFLOP/s', invocations: inv, iterations: f.scale, flopPerSample: flop,
      wallMs: f.stats.median, gflopsWall: rateOf(flop, f.stats, 1e9).median, gflopsWallCi95: rateOf(flop, f.stats, 1e9).ci95, samplesMs: f.samples.map(r4), stats: f.stats,
      timestampMs: gst ? gst.median : null, gflopsTimestamp: gst && gst.median > 0 ? rateOf(flop, gst, 1e9).median : null, gflopsTimestampCi95: gst && gst.median > 0 ? rateOf(flop, gst, 1e9).ci95 : null, timestampSamplesMs: gpu.map(r4), timestampStats: gst,
      timestampDurationGcdNs: raws.length ? Number(raws.reduce(gcdBig)) : null, repeats: f.samples.length, warmup: proto.warmup,
    };
    buf.destroy(); kb.destroy(); if (qs) { qs.destroy(); qb.destroy(); qr.destroy(); }
    // Buffer copy bandwidth: k x 64 MiB copyBufferToBuffer per submit (read + write); k is calibrated.
    const SZ = 64 * 1024 * 1024; const a = device.createBuffer({ size: SZ, usage: GPUBufferUsage.COPY_SRC }); const b = device.createBuffer({ size: SZ, usage: GPUBufferUsage.COPY_DST });
    const copyOnce = async (k) => { const e = device.createCommandEncoder(); for (let i = 0; i < k; i++) e.copyBufferToBuffer(a, 0, b, 0, SZ); const t0 = now(); device.queue.submit([e.finish()]); await device.queue.onSubmittedWorkDone(); return now() - t0; };
    const cpy = await timed(copyOnce, { init: 1, min: 1, max: 512 }, proto);
    const bytes = SZ * cpy.scale * 2;
    out.copyBandwidth = { unit: 'GB/s (bytes read + written)', bufferBytes: SZ, copiesPerSample: cpy.scale, overheadMs: cpy.overheadMs, gbpsNet: cpy.overheadMs !== null && cpy.stats.median > cpy.overheadMs ? r4(bytes / ((cpy.stats.median - cpy.overheadMs) / 1e3) / 1e9) : null, wallMs: cpy.stats.median, gbps: rateOf(bytes, cpy.stats, 1e9).median, gbpsCi95: rateOf(bytes, cpy.stats, 1e9).ci95, samplesMs: cpy.samples.map(r4), stats: cpy.stats, repeats: cpy.samples.length, warmup: proto.warmup };
    a.destroy(); b.destroy();
    return out;
  }
  async function benchWebgl(proto) {
    const out = {}; const c = document.createElement('canvas'); c.width = c.height = 16; const gl = c.getContext('webgl2', { antialias: false });
    // Fill rate: q full-screen blended quads into a 2048x2048 RGBA8 framebuffer; q is calibrated.
    const S = 2048; const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, S, S);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.viewport(0, 0, S, S);
    const p = glProgram(gl, '#version 300 es\nin vec2 p; void main(){ gl_Position = vec4(p, 0, 1); }', '#version 300 es\nprecision mediump float; uniform vec4 col; out vec4 o; void main(){ o = col; }');
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(p); const loc = gl.getUniformLocation(p, 'col'); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const px = new Uint8Array(4);
    const fillOnce = (q) => { const t0 = now(); for (let k = 0; k < q; k++) { gl.uniform4f(loc, (k % 512) / 512, 0.5, 0.2, 0.1); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); } gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return now() - t0; };
    const fill = await timed(fillOnce, { init: 16, min: 4, max: 4096 }, proto);
    const pix = S * S * fill.scale;
    out.blendFillRate = { unit: 'Gpixel/s', quadsPerSample: fill.scale, wallMs: fill.stats.median, gpixps: rateOf(pix, fill.stats, 1e9).median, gpixpsCi95: rateOf(pix, fill.stats, 1e9).ci95, samplesMs: fill.samples.map(r4), stats: fill.stats, repeats: fill.samples.length, warmup: proto.warmup };
    // Draw-call overhead: d one-pixel draws with a uniform change each; d is calibrated.
    gl.disable(gl.BLEND); gl.viewport(0, 0, 1, 1);
    const drawOnce = (d) => { const t0 = now(); for (let k = 0; k < d; k++) { gl.uniform4f(loc, k & 1, 0, 0, 1); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); } gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return now() - t0; };
    const dc = await timed(drawOnce, { init: 1000, min: 200, max: 200000 }, proto);
    out.drawCallOverhead = { unit: 'microseconds per draw', drawsPerSample: dc.scale, wallMs: dc.stats.median, usPerDraw: r4((dc.stats.median * 1e3) / dc.scale), usPerDrawCi95: dc.stats.ci95Median ? dc.stats.ci95Median.map((v) => r4((v * 1e3) / dc.scale)) : null, samplesMs: dc.samples.map(r4), stats: dc.stats, repeats: dc.samples.length, warmup: proto.warmup };
    // Shader compile + link + first draw: distinct programs (constants differ, so no cache hit within the run).
    const ct = []; const n = proto.warmup + proto.reps;
    for (let k = 0; k < n; k++) { const t0 = now(); const q = glProgram(gl, '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p; gl_Position = vec4(p, 0, 1); }', `#version 300 es\nprecision highp float; in vec2 uv; out vec4 o; void main(){ vec3 a = vec3(0); for (int i = 0; i < 32; i++) { float f = float(i) * ${(k + 1) * 0.0137}; a += vec3(sin(uv.x * f), cos(uv.y * f), fract(f * 3.1)); } o = vec4(a / 32.0, 1.0); }`); gl.useProgram(q); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); ct.push(now() - t0); gl.deleteProgram(q); }
    const measured = ct.slice(proto.warmup), cst = statsOf(measured);
    out.shaderCompileLink = { unit: 'ms per program (compile, link, first draw)', medianMs: cst.median, firstMs: r4(ct[0]), programs: measured.length, warmup: proto.warmup, samplesMs: measured.map(r4), stats: cst };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return out;
  }

  // ---------- Layer E: media capability answers ----------
  async function media() {
    const dec = [['h264-high', 'video/mp4; codecs="avc1.640028"'], ['hevc-main', 'video/mp4; codecs="hvc1.1.6.L120.90"'], ['hevc-main10', 'video/mp4; codecs="hvc1.2.4.L150.90"'], ['vp9-p0', 'video/webm; codecs="vp09.00.40.08"'], ['vp9-p2-10bit', 'video/webm; codecs="vp09.02.50.10"'], ['av1-main-8bit', 'video/mp4; codecs="av01.0.08M.08"'], ['av1-main-10bit', 'video/mp4; codecs="av01.0.13M.10"']];
    const sizes = [[1920, 1080, 30, 8e6], [3840, 2160, 60, 40e6]];
    const o = { decodingInfo: {}, encodingInfo: {}, videoDecoderConfig: {}, videoEncoderConfig: {} };
    for (const [k, ct] of dec) for (const [w, h, fr, br] of sizes) { const i = await navigator.mediaCapabilities.decodingInfo({ type: 'media-source', video: { contentType: ct, width: w, height: h, bitrate: br, framerate: fr } }); o.decodingInfo[`${k}@${h}p${fr}`] = { supported: i.supported, smooth: i.smooth, powerEfficient: i.powerEfficient }; }
    const enc = [['webrtc', 'h264', 'video/H264'], ['webrtc', 'vp8', 'video/VP8'], ['webrtc', 'vp9', 'video/VP9'], ['webrtc', 'av1', 'video/AV1'], ['webrtc', 'hevc', 'video/H265'], ['record', 'vp9', 'video/webm;codecs=vp9'], ['record', 'h264', 'video/mp4;codecs=avc1.42E01F'], ['record', 'av1', 'video/mp4;codecs=av01.0.08M.08']];
    for (const [type, k, ct] of enc) { const key = `${type}:${k}@1080p30`; try { const i = await navigator.mediaCapabilities.encodingInfo({ type, video: { contentType: ct, width: 1920, height: 1080, bitrate: 8000000, framerate: 30 } }); o.encodingInfo[key] = { supported: i.supported, smooth: i.smooth, powerEfficient: i.powerEfficient }; } catch (e) { o.encodingInfo[key] = { error: `${e.name}: ${e.message}`.slice(0, 160) }; } }
    const wc = [['h264', 'avc1.640028'], ['hevc', 'hvc1.1.6.L120.90'], ['vp9', 'vp09.00.40.08'], ['av1', 'av01.0.08M.08']];
    for (const [k, codec] of wc) {
      for (const hw of ['prefer-hardware', 'prefer-software']) {
        try { o.videoDecoderConfig[`${k}:${hw}`] = (await VideoDecoder.isConfigSupported({ codec, codedWidth: 1920, codedHeight: 1080, hardwareAcceleration: hw })).supported; } catch (e) { o.videoDecoderConfig[`${k}:${hw}`] = String(e.name || e); }
        try { o.videoEncoderConfig[`${k}:${hw}`] = (await VideoEncoder.isConfigSupported({ codec, width: 1920, height: 1080, bitrate: 8e6, framerate: 30, hardwareAcceleration: hw })).supported; } catch (e) { o.videoEncoderConfig[`${k}:${hw}`] = String(e.name || e); }
      }
    }
    return o;
  }

  // ---------- main ----------
  // ---------- enforcement probes (kit 0.2.3; runs only with ?enforcement=1, run-cdp.mjs --enforcement) ----------
  // Each probe goes one step past a limit and expects the documented refusal; a positive control at the limit must
  // succeed. Probe ids, outcome kinds and expectations: tools/collectors/gpu-dataset/COMPARE.md "Enforcement probes"
  // (compare.mjs planEnforcement). The limit values come from window.__devicelabEnforcementProfile.fields (profile
  // field values, injected by the runner when it has a profile) and otherwise from the values this page reported in
  // layer A. Nothing here hides or alters what the browser reports; it only checks that requests above a reported
  // limit fail as on a real card.
  const WEBGL_EXTENSION_NAMES = ['ANGLE_instanced_arrays', 'EXT_blend_func_extended', 'EXT_blend_minmax', 'EXT_clip_control', 'EXT_clip_cull_distance', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float',
    'EXT_conservative_depth', 'EXT_depth_clamp', 'EXT_disjoint_timer_query', 'EXT_disjoint_timer_query_webgl2', 'EXT_float_blend', 'EXT_frag_depth', 'EXT_polygon_offset_clamp', 'EXT_render_snorm', 'EXT_shader_texture_lod',
    'EXT_sRGB', 'EXT_texture_compression_bptc', 'EXT_texture_compression_rgtc', 'EXT_texture_filter_anisotropic', 'EXT_texture_mirror_clamp_to_edge', 'EXT_texture_norm16', 'KHR_parallel_shader_compile',
    'NV_shader_noperspective_interpolation', 'OES_draw_buffers_indexed', 'OES_element_index_uint', 'OES_fbo_render_mipmap', 'OES_sample_variables', 'OES_shader_multisample_interpolation', 'OES_standard_derivatives',
    'OES_texture_float', 'OES_texture_float_linear', 'OES_texture_half_float', 'OES_texture_half_float_linear', 'OES_vertex_array_object', 'WEBGL_blend_equation_advanced_coherent', 'WEBGL_clip_cull_distance',
    'WEBGL_color_buffer_float', 'WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_etc', 'WEBGL_compressed_texture_etc1', 'WEBGL_compressed_texture_pvrtc', 'WEBKIT_WEBGL_compressed_texture_pvrtc',
    'WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'WEBGL_debug_renderer_info', 'WEBGL_debug_shaders', 'WEBGL_depth_texture', 'WEBGL_draw_buffers', 'WEBGL_draw_instanced_base_vertex_base_instance',
    'WEBGL_lose_context', 'WEBGL_multi_draw', 'WEBGL_multi_draw_instanced_base_vertex_base_instance', 'WEBGL_polygon_mode', 'WEBGL_provoking_vertex', 'WEBGL_render_shared_exponent', 'WEBGL_shader_pixel_local_storage',
    'WEBGL_stencil_texturing', 'WEBGL_video_texture', 'WEBGL_webcodecs_video_frame'];
  const GPU_FEATURE_NAMES = ['atomic-vec2u-min-max', 'bgra8unorm-storage', 'clip-distances', 'core-features-and-limits', 'depth-clip-control', 'depth32float-stencil8', 'dual-source-blending', 'float32-blendable',
    'float32-filterable', 'indirect-first-instance', 'primitive-index', 'rg11b10ufloat-renderable', 'shader-f16', 'subgroups', 'texture-compression-astc', 'texture-compression-astc-sliced-3d', 'texture-compression-bc',
    'texture-compression-bc-sliced-3d', 'texture-compression-etc2', 'texture-formats-tier1', 'texture-formats-tier2', 'timestamp-query', 'chromium-experimental-timestamp-query-inside-passes',
    'chromium-experimental-multi-draw-indirect', 'chromium-experimental-subgroup-matrix', 'chromium-experimental-unorm16-texture-formats', 'chromium-experimental-snorm16-texture-formats'];
  const GL_ERROR_NAMES = { 0: 'NO_ERROR', 0x500: 'INVALID_ENUM', 0x501: 'INVALID_VALUE', 0x502: 'INVALID_OPERATION', 0x505: 'OUT_OF_MEMORY', 0x506: 'INVALID_FRAMEBUFFER_OPERATION', 0x9242: 'CONTEXT_LOST_WEBGL' };
  function reportedFields(A) {
    const f = {};
    for (const t of ['webgl1', 'webgl2']) { const d = A?.[t]; if (!d?.available) continue; f[`${t}.extensions`] = d.extensions; for (const [k, v] of Object.entries(d.params || {})) f[`${t}.params.${k}`] = v; if (d.renderbufferSampleCounts) f[`${t}.renderbufferSampleCounts`] = d.renderbufferSampleCounts; }
    const g = A?.webgpu?.default; if (g?.available) { f['webgpu.features'] = g.features; for (const [k, v] of Object.entries(g.limits || {})) f[`webgpu.limits.${k}`] = v; }
    return f;
  }
  // first factorisation x*y*z = m with x <= X, y <= Y, z <= Z, for the smallest m >= target
  function workgroupDims(target, X, Y, Z) {
    for (let m = target; m < target + 64; m++) for (let z = 1; z <= Math.min(Z, m); z++) { if (m % z) continue; for (let y = 1; y <= Math.min(Y, m / z); y++) { if ((m / z) % y) continue; const x = m / z / y; if (x <= X) return [x, y, z]; } }
    return null;
  }
  function glEnforcement(val, probes) {
    const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return 'webgl2 not available';
    gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');
    const clear = () => { for (let k = 0; k < 16 && gl.getError() !== gl.NO_ERROR; k++); };
    const run = (fn) => { clear(); try { fn(); } catch (e) { return { kind: 'exception', value: e.name }; } const e = gl.getError(); return { kind: 'gl-error', value: GL_ERROR_NAMES[e] ?? '0x' + e.toString(16) }; };
    const P = (n) => `webgl2.params.${n}`;
    const probe = (id, name, over, ctl) => {
      const [n, src] = val(P(name)); if (typeof n !== 'number') return;
      const r = { id, valueSource: src, value: n, outcome: run(() => over(n)) }; if (ctl) r.control = run(() => ctl(n)); probes.push(r);
    };
    const tex = (target) => { const t = gl.createTexture(); gl.bindTexture(target, t); return t; };
    probe('webgl2.tex2d-over-max', 'MAX_TEXTURE_SIZE', (n) => { tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n + 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); }, (n) => { tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); });
    probe('webgl2.cubemap-over-max', 'MAX_CUBE_MAP_TEXTURE_SIZE', (n) => { tex(gl.TEXTURE_CUBE_MAP); gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X, 0, gl.RGBA8, n + 1, n + 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); });
    probe('webgl2.tex3d-over-max', 'MAX_3D_TEXTURE_SIZE', (n) => { tex(gl.TEXTURE_3D); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n + 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); }, (n) => { tex(gl.TEXTURE_3D); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); });
    probe('webgl2.array-layers-over-max', 'MAX_ARRAY_TEXTURE_LAYERS', (n) => { tex(gl.TEXTURE_2D_ARRAY); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, n + 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); }, (n) => { tex(gl.TEXTURE_2D_ARRAY); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); });
    const rb = () => { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); return r; };
    probe('webgl2.renderbuffer-over-max', 'MAX_RENDERBUFFER_SIZE', (n) => { rb(); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, n + 1, 1); }, (n) => { rb(); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, n, 1); });
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    // over: the n valid attachments plus one NONE, so only the count can be wrong (COLOR_ATTACHMENT0 + n would be an INVALID_ENUM first)
    const bufs = (c) => Array.from({ length: c }, (_, i) => gl.COLOR_ATTACHMENT0 + i);
    probe('webgl2.draw-buffers-over-max', 'MAX_DRAW_BUFFERS', (n) => gl.drawBuffers([...bufs(n), gl.NONE]), (n) => gl.drawBuffers(bufs(n)));
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const crb = rb(); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1);
    probe('webgl2.color-attachment-over-max', 'MAX_COLOR_ATTACHMENTS', (n) => gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + n, gl.RENDERBUFFER, crb), (n) => gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + n - 1, gl.RENDERBUFFER, crb));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, 64, gl.STATIC_DRAW);
    probe('webgl2.vertex-attrib-over-max', 'MAX_VERTEX_ATTRIBS', (n) => gl.vertexAttribPointer(n, 4, gl.FLOAT, false, 0, 0), (n) => gl.vertexAttribPointer(n - 1, 4, gl.FLOAT, false, 0, 0));
    // shader limits: compile and link; the log of a failure is kept (first 200 characters)
    const link = (vs, fs) => {
      const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
      const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs), p = gl.createProgram();
      gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
      const ok = !!gl.getProgramParameter(p, gl.LINK_STATUS);
      const log = ok ? null : ((gl.getShaderParameter(v, gl.COMPILE_STATUS) ? '' : gl.getShaderInfoLog(v)) || (gl.getShaderParameter(f, gl.COMPILE_STATUS) ? '' : gl.getShaderInfoLog(f)) || gl.getProgramInfoLog(p) || '').trim().slice(0, 200);
      gl.deleteProgram(p); gl.deleteShader(v); gl.deleteShader(f);
      return { outcome: ok ? { kind: 'links' } : { kind: 'compile-or-link-fails' }, log };
    };
    const H = '#version 300 es\nprecision highp float;\n';
    const VS0 = `${H}void main(){ gl_Position = vec4(0.0); }`, FS0 = `${H}out vec4 o; void main(){ o = vec4(1.0); }`;
    const unroll = (c, f) => Array.from({ length: c }, (_, k) => f(k)).join(' ');
    const shaderProbe = (id, name, overCount, ctlCount, src) => {
      const [n, src0] = val(P(name)); if (typeof n !== 'number') return;
      const a = link(...src(overCount(n))), b = link(...src(ctlCount(n)));
      probes.push({ id, valueSource: src0, value: n, params: { count: overCount(n), controlCount: ctlCount(n) }, outcome: a.outcome, control: b.outcome, ...(a.log ? { outcomeLog: a.log } : {}), ...(b.log ? { controlLog: b.log } : {}) });
    };
    shaderProbe('webgl2.vertex-uniform-vectors-over-max', 'MAX_VERTEX_UNIFORM_VECTORS', (n) => n + 1, (n) => Math.floor(n / 2), (c) => [`${H}uniform vec4 u[${c}]; uniform int i; void main(){ gl_Position = u[i]; }`, FS0]);
    shaderProbe('webgl2.fragment-uniform-vectors-over-max', 'MAX_FRAGMENT_UNIFORM_VECTORS', (n) => n + 1, (n) => Math.floor(n / 2), (c) => [VS0, `${H}uniform vec4 u[${c}]; uniform int i; out vec4 o; void main(){ o = u[i]; }`]);
    shaderProbe('webgl2.varying-vectors-over-max', 'MAX_VARYING_VECTORS', (n) => n + 1, (n) => Math.floor(n / 2), (c) => [`${H}out vec4 v[${c}]; void main(){ ${unroll(c, (k) => `v[${k}] = vec4(${k}.0);`)} gl_Position = vec4(0.0); }`, `${H}in vec4 v[${c}]; out vec4 o; void main(){ vec4 s = vec4(0.0); ${unroll(c, (k) => `s += v[${k}];`)} o = s; }`]);
    shaderProbe('webgl2.texture-units-over-max', 'MAX_TEXTURE_IMAGE_UNITS', (n) => n + 1, (n) => n, (c) => [VS0, `${H}uniform sampler2D s[${c}]; out vec4 o; void main(){ vec4 a = vec4(0.0); ${unroll(c, (k) => `a += texture(s[${k}], vec2(0.5));`)} o = a; }`]);
    shaderProbe('webgl2.uniform-block-size-over-max', 'MAX_UNIFORM_BLOCK_SIZE', (n) => Math.floor(n / 16) + 1, (n) => Math.floor(n / 16), (c) => [`${H}layout(std140) uniform B { vec4 v[${c}]; }; uniform int i; void main(){ gl_Position = v[i]; }`, FS0]);
    const [vp, vpSrc] = val(P('MAX_VIEWPORT_DIMS'));
    if (Array.isArray(vp)) { clear(); gl.viewport(0, 0, vp[0] + 1024, vp[1] + 1024); const got = Array.from(gl.getParameter(gl.VIEWPORT)).slice(2); probes.push({ id: 'webgl2.viewport-clamped', valueSource: vpSrc, value: vp, params: { width: vp[0] + 1024, height: vp[1] + 1024 }, outcome: { kind: 'value', value: got } }); }
    const [sc, scSrc] = val('webgl2.renderbufferSampleCounts');
    if (sc && typeof sc === 'object') for (const f of Object.keys(sc).sort()) {
      const max = Math.max(0, ...(sc[f] ?? [])); const e = gl[f];
      const ms = (s) => run(() => { if (e === undefined) throw new TypeError(`unknown format ${f}`); rb(); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s, e, 1, 1); });
      probes.push({ id: `webgl2.renderbuffer-samples-over-max:${f}`, valueSource: scSrc, value: max, outcome: ms(max + 1), ...(max > 0 ? { control: ms(max) } : {}) });
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }
  function extensionsHidden(val, probes) {
    for (const [t, type] of [['webgl1', 'webgl'], ['webgl2', 'webgl2']]) {
      const [list, src] = val(`${t}.extensions`); if (!Array.isArray(list)) continue;
      const gl = document.createElement('canvas').getContext(type); if (!gl) { probes.push({ id: `${t}.extensions-hidden`, valueSource: src, outcome: { kind: 'unavailable' } }); continue; }
      const hidden = WEBGL_EXTENSION_NAMES.filter((n) => !list.includes(n)); const supported = gl.getSupportedExtensions() || [];
      const exposed = hidden.filter((n) => supported.includes(n) || gl.getExtension(n) !== null);
      probes.push({ id: `${t}.extensions-hidden`, valueSource: src, params: { checked: hidden.length, nameTable: 'kit table of WebGL extension names Blink knows, minus the expected list' }, outcome: { kind: 'exposed', value: exposed } });
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }
  async function webgpuEnforcement(val, keys, probes) {
    if (!navigator.gpu) return 'navigator.gpu not available';
    // a fresh adapter per request: an adapter that granted a device is consumed
    const request = async (desc) => {
      const a = await navigator.gpu.requestAdapter(); if (!a) return { outcome: { kind: 'no-adapter' } };
      try { const d = await a.requestDevice(desc); d.destroy(); return { outcome: { kind: 'resolve' }, adapter: a }; } catch (e) { return { outcome: { kind: 'reject', value: e?.name ?? String(e) }, adapter: a }; }
    };
    for (const k of keys.filter((x) => x.startsWith('webgpu.limits.')).sort()) {
      const [n, src] = val(k); const name = k.slice('webgpu.limits.'.length); if (typeof n !== 'number') continue;
      const align = name.startsWith('min'); if (align && n < 2) continue;
      const over = align ? n / 2 : n + 1;
      const o = await request({ requiredLimits: { [name]: over } }), c = await request({ requiredLimits: { [name]: n } });
      probes.push({ id: `webgpu.request-device-over-limit:${name}`, valueSource: src, value: n, params: { limit: name, value: over }, outcome: o.outcome, control: c.outcome });
    }
    const [feats, fsrc] = val('webgpu.features');
    if (Array.isArray(feats)) {
      const hidden = GPU_FEATURE_NAMES.filter((n) => !feats.includes(n)); const exposed = []; const rejections = {};
      for (const n of hidden) {
        const r = await request({ requiredFeatures: [n] });
        const has = !!r.adapter?.features?.has(n);
        if (has || r.outcome.kind === 'resolve') exposed.push(n);
        if (r.outcome.kind === 'reject') rejections[r.outcome.value] = (rejections[r.outcome.value] || 0) + 1;
      }
      probes.push({ id: 'webgpu.features-hidden', valueSource: fsrc, params: { checked: hidden.length, nameTable: 'kit table of GPUFeatureName values (and Chromium experimental names), minus the expected list', rejections }, outcome: { kind: 'exposed', value: exposed } });
    }
    // validation probes: a device created with requiredLimits = the expected value, then one call past it
    const device = async (limits) => { const a = await navigator.gpu.requestAdapter(); if (!a) return null; try { return await a.requestDevice({ requiredLimits: limits }); } catch (e) { return { failed: e?.name ?? String(e) }; } };
    const scoped = async (d, fn) => { d.pushErrorScope('validation'); try { fn(); } catch (e) { await d.popErrorScope(); return { kind: 'exception', value: e.name }; } return (await d.popErrorScope()) ? { kind: 'validation-error' } : { kind: 'no-error' }; };
    const vprobe = async (id, key, extra, over, ctl, params) => {
      const [n, src] = val(key); if (typeof n !== 'number') return;
      const limits = { [key.slice('webgpu.limits.'.length)]: n, ...extra };
      const d = await device(limits);
      if (!d || d.failed) { probes.push({ id, valueSource: src, value: n, outcome: { kind: 'device-request-failed', value: d?.failed ?? 'no adapter' } }); return; }
      const r = { id, valueSource: src, value: n, ...(params ? { params: params(n) } : {}), outcome: await scoped(d, () => over(d, n)) };
      if (ctl) r.control = await scoped(d, () => ctl(d, n));
      d.destroy(); probes.push(r);
    };
    const TB = 0x04; // GPUTextureUsage.TEXTURE_BINDING
    await vprobe('webgpu.texture-2d-over-max', 'webgpu.limits.maxTextureDimension2D', {}, (d, n) => d.createTexture({ size: [n + 1, 1], format: 'rgba8unorm', usage: TB }).destroy(), (d, n) => d.createTexture({ size: [n, 1], format: 'rgba8unorm', usage: TB }).destroy());
    await vprobe('webgpu.texture-3d-over-max', 'webgpu.limits.maxTextureDimension3D', {}, (d, n) => d.createTexture({ size: [n + 1, 1, 1], dimension: '3d', format: 'rgba8unorm', usage: TB }).destroy(), (d, n) => d.createTexture({ size: [n, 1, 1], dimension: '3d', format: 'rgba8unorm', usage: TB }).destroy());
    await vprobe('webgpu.buffer-over-max', 'webgpu.limits.maxBufferSize', {}, (d, n) => d.createBuffer({ size: n + 4, usage: 0x08 }).destroy(), null);
    await vprobe('webgpu.bind-groups-over-max', 'webgpu.limits.maxBindGroups', {}, (d, n) => d.createPipelineLayout({ bindGroupLayouts: Array.from({ length: n + 1 }, () => d.createBindGroupLayout({ entries: [] })) }), (d, n) => d.createPipelineLayout({ bindGroupLayouts: Array.from({ length: n }, () => d.createBindGroupLayout({ entries: [] })) }));
    const pipe = (d, [x, y, z]) => d.createComputePipeline({ layout: 'auto', compute: { module: d.createShaderModule({ code: `@compute @workgroup_size(${x}, ${y}, ${z}) fn main() {}` }), entryPoint: 'main' } });
    const [inv] = val('webgpu.limits.maxComputeInvocationsPerWorkgroup'); const [X] = val('webgpu.limits.maxComputeWorkgroupSizeX'); const [Y] = val('webgpu.limits.maxComputeWorkgroupSizeY'); const [Z] = val('webgpu.limits.maxComputeWorkgroupSizeZ');
    const num = (v) => typeof v === 'number';
    await vprobe('webgpu.workgroup-size-x-over-max', 'webgpu.limits.maxComputeWorkgroupSizeX', num(inv) ? { maxComputeInvocationsPerWorkgroup: inv } : {}, (d, n) => pipe(d, [n + 1, 1, 1]), (d, n) => pipe(d, [Math.min(n, num(inv) ? inv : n), 1, 1]), (n) => ({ x: n + 1, controlX: Math.min(n, num(inv) ? inv : n) }));
    if (num(inv) && num(X) && num(Y) && num(Z)) {
      const over = workgroupDims(inv + 1, X, Y, Z), at = workgroupDims(inv, X, Y, Z);
      if (over && at) await vprobe('webgpu.workgroup-invocations-over-max', 'webgpu.limits.maxComputeInvocationsPerWorkgroup', { maxComputeWorkgroupSizeX: X, maxComputeWorkgroupSizeY: Y, maxComputeWorkgroupSizeZ: Z }, (d) => pipe(d, over), (d) => pipe(d, at), () => ({ workgroupSize: over, invocations: over[0] * over[1] * over[2], controlWorkgroupSize: at }));
    }
    return null;
  }
  async function enforcement(A) {
    const t0 = now(); const given = window.__devicelabEnforcementProfile; const pf = given?.fields && typeof given.fields === 'object' ? given.fields : null;
    const rep = reportedFields(A);
    const val = (k) => (pf && pf[k] !== undefined ? [pf[k], 'profile'] : rep[k] !== undefined ? [rep[k], 'reported'] : [undefined, null]);
    const probes = []; const errs = {};
    const glErr = await guard('enforcement-webgl', () => glEnforcement(val, probes)); if (glErr) errs.webgl = glErr;
    await guard('enforcement-extensions', () => extensionsHidden(val, probes));
    const limitKeys = [...new Set([...Object.keys(pf ?? {}), ...(pf && Object.keys(pf).some((k) => k.startsWith('webgpu.limits.')) ? [] : Object.keys(rep))])];
    const gpuErr = await guard('enforcement-webgpu', () => webgpuEnforcement(val, limitKeys, probes)); if (gpuErr) errs.webgpu = gpuErr;
    const sources = [...new Set(probes.map((p) => p.valueSource).filter(Boolean))].sort();
    return {
      kitVersion: KIT_VERSION,
      valuesFrom: sources.length === 1 ? sources[0] : sources.length ? 'mixed' : 'none',
      profileRecord: typeof given?.record === 'string' ? given.record : null,
      method: 'COMPARE.md "Enforcement probes": one request one step past each limit (expected refusal) and, where specified, a positive control at the limit. Limit values from the injected profile fields where present, else from this page\'s layer A report. WebGL errors read with getError after clearing; shader limits by compile+link; WebGPU requests on a fresh adapter each; validation errors from pushErrorScope("validation"). Media probes not run (profiles carry no media.hwDecode).',
      probes: probes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      ...(Object.keys(errs).length ? { unavailable: errs } : {}),
      totalMs: +(now() - t0).toFixed(1),
    };
  }
  function timerResolutionMs() { let m = Infinity, a = now(); for (let i = 0; i < 200000; i++) { const b = now(); if (b > a) { m = Math.min(m, b - a); a = b; } } return +m.toFixed(4); }
  async function capture() {
    const t0 = now(); const timings = {}; const step = async (name, fn) => { const s = now(); const r = await guard(name, fn); timings[name] = +(now() - s).toFixed(1); return r; };
    const mode = new URLSearchParams(location.search).get('mode') === 'perf' ? 'perf' : 'quick';
    const coi = self.crossOriginIsolated === true;
    const enforce = /^(1|true|yes)$/.test(new URLSearchParams(location.search).get('enforcement') ?? '');
    const out = { kitVersion: KIT_VERSION, mode, crossOriginIsolated: coi, pageProtocol: location.protocol.replace(':', ''), layers: {} };
    const A = out.layers.A = {};
    A.webgl2 = await step('webgl2', () => dumpGL('webgl2'));
    A.webgl1 = await step('webgl1', () => dumpGL('webgl'));
    const def = await step('webgpu-adapter', () => dumpAdapter({}));
    const lp = await step('webgpu-adapter-low-power', () => dumpAdapter({ powerPreference: 'low-power' }));
    const hp = await step('webgpu-adapter-high-performance', () => dumpAdapter({ powerPreference: 'high-performance' }));
    const compat = await step('webgpu-adapter-compat', () => dumpAdapter({ featureLevel: 'compatibility' }));
    const strip = (a) => { if (!a) return a; const { adapter, ...rest } = a; return rest; };
    A.webgpu = { default: strip(def), lowPower: strip(lp), highPerformance: strip(hp), compatibility: strip(compat),
      wgslLanguageFeatures: navigator.gpu ? [...navigator.gpu.wgslLanguageFeatures].sort() : null,
      preferredCanvasFormat: navigator.gpu ? navigator.gpu.getPreferredCanvasFormat() : null };
    A.webgl2FormatSupport = await step('formats-webgl2', () => webgl2FormatSupport());
    A.webgpuFormatCaps = await step('formats-webgpu', () => webgpuFormatCaps());
    let device = null; const hasTs = !!def?.features?.includes('timestamp-query');
    if (def?.adapter) device = await step('webgpu-device', () => def.adapter.requestDevice({ requiredFeatures: hasTs ? ['timestamp-query'] : [] }));
    const inputs = makeInputs();
    const B = out.layers.B = {};
    if (device) { B.webgpu = await step('numerics-webgpu', () => webgpuNumerics(device, inputs)); B.webgpuFilterWeights = await step('filter-weights-webgpu', () => webgpuFilterWeights(device)); }
    const glN = await step('numerics-webgl', () => webglNumerics(inputs));
    if (glN) B.webgl = { stage: 'vertex (transform feedback)', inputs: inputs.length, inputsSha256: await sha256(new Uint8Array(inputs.buffer.slice(0))), functions: await Promise.all(glN.results.map((r, f) => summarise(inputs, r, f))), special: glN.special };
    B.msaaSamplePositions = { webgl: await step('sample-positions-webgl', () => webglSamplePositions()), webgpu: device ? await step('sample-positions-webgpu', () => webgpuSamplePositions(device)) : null };
    B.blendRounding = { webgl: [await step('blend-rounding-rgba8', () => webglBlendRounding('RGBA8')), await step('blend-rounding-srgb8a8', () => webglBlendRounding('SRGB8_ALPHA8'))].filter(Boolean) };
    const P = out.layers.pixels = { scenes: [] };
    const maxSamples = A.webgl2?.params?.MAX_SAMPLES ?? 0;
    const scenes = [
      ['scene-webgl-triangles-msaa', () => sceneWebglTrianglesMsaa(4)],
      ['scene-webgl-triangles-msaa-rb8x', () => (maxSamples >= 8 ? sceneWebglTrianglesMsaa(8) : null)],
      ['scene-webgl-triangles-msaa-webgl1-aa-on', () => sceneWebglTrianglesDefaultFb('webgl', true)],
      ['scene-webgl-triangles-msaa-webgl1-aa-off', () => sceneWebglTrianglesDefaultFb('webgl', false)],
      ['scene-webgl-triangles-msaa-webgl2-aa-on', () => sceneWebglTrianglesDefaultFb('webgl2', true)],
      ['scene-webgl-triangles-msaa-webgl2-aa-off', () => sceneWebglTrianglesDefaultFb('webgl2', false)],
      ['scene-webgl-precision', sceneWebglPrecision],
      ['scene-webgl-texture-filtering', () => sceneWebglTextureFiltering(true)],
      ['scene-webgl-texture-filtering-trilinear', () => sceneWebglTextureFiltering(false)],
      ['scene-webgpu-basic', () => device && sceneWebgpuBasic(device)],
      ['scene-webgpu-basic-storage-sampler', () => device && sceneWebgpuStorageSampler(device)],
      ['scene-canvas2d-paths', sceneCanvas2dPaths],
      ['scene-canvas2d-images-filters', sceneCanvas2dImagesFilters],
      ['scene-canvas2d-p3', sceneCanvas2dP3],
      ['scene-canvas2d-text', sceneCanvas2dText],
      ['scene-color-gradients-banding', sceneColorGradientsBanding],
      ['scene-compositing-blend-modes', sceneCompositingBlendModes],
    ];
    for (const [n, fn] of scenes) { const r = await step(n, fn); if (r) P.scenes.push(r); }
    const D = out.layers.D = {};
    D.crossOriginIsolated = coi;
    D.timerResolutionMs = timerResolutionMs();
    D.timestampQueryAvailable = hasTs;
    const proto = mode === 'perf'
      ? { mode, warmup: 5, reps: coi ? 40 : 30, targetMs: Math.max(coi ? 10 : 25, 200 * D.timerResolutionMs), timerResolutionMs: D.timerResolutionMs, crossOriginIsolated: coi }
      : { mode, warmup: 2, reps: coi ? 15 : 10, targetMs: Math.max(coi ? 4 : 10, 100 * D.timerResolutionMs), timerResolutionMs: D.timerResolutionMs, crossOriginIsolated: coi };
    D.protocol = { ...proto, statistic: 'median; p25/p75; MAD; distribution-free 95% interval for the median (binomial order statistics)', calibration: 'work size scaled so one sample lasts about targetMs' };
    if (device) D.webgpu = await step('bench-webgpu', () => benchWebgpu(device, hasTs, proto));
    D.webgl = await step('bench-webgl', () => benchWebgl(proto));
    out.layers.E = await step('media', () => media());
    if (enforce) out.layers.enforcement = await step('enforcement', () => enforcement(A));
    out.timingsMs = timings; out.totalMs = +(now() - t0).toFixed(1); out.errors = errors;
    return out;
  }
  window.__devicelabCapture = capture();
  window.__devicelabCapture.then((r) => { const el = document.getElementById('status'); if (el) el.textContent = `done in ${r.totalMs} ms (${r.mode} mode, crossOriginIsolated ${r.crossOriginIsolated}); ${Object.keys(r.errors).length} errors`; });
})();
