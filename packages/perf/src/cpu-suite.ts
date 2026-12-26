/**
 * The devicelab CPU calibration suite (plans/07-performance.md A2): small, deterministic workloads written for
 * devicelab, run in a real browser page. Nothing is downloaded. The suite stands in for the three public benchmarks
 * of plans/07 A2 one category each, so its scores feed the same category rates and the same combined rate:
 *
 * | category   | public benchmark the plan names | what the devicelab workloads exercise                               |
 * |------------|---------------------------------|---------------------------------------------------------------------|
 * | `dom`      | Speedometer 3                   | DOM building, HTML parsing, style recalculation and layout, events  |
 * | `js`       | JetStream                       | float and integer compute, typed-array memory traffic, JSON, regex, |
 * |            |                                 | object allocation and GC pressure                                  |
 * | `graphics` | MotionMark                      | CPU-side canvas 2D raster (software canvas), canvas text, SVG       |
 * |            |                                 | geometry, CSS transform style and layout                            |
 *
 * The plans/07 "devicelab micro-suite" components (style recalculation, layout, HTML parsing, `JSON.parse`, regular
 * expressions, GC pressure) are all covered; Web Crypto is not, because its cost is native code outside the page's
 * CPU shaping and it is asynchronous. Scores are not Speedometer, JetStream or MotionMark scores and are never
 * compared with them: a suite score is compared only with the same suite version (see `calibrated-rate.ts`).
 *
 * Scoring: every workload does a fixed amount of work for a given `scale` and returns a checksum (so the work cannot
 * be optimised away and runs can be checked for determinism). A workload's throughput is `units / ms`; a category's
 * score for one run is the geometric mean of its workloads' throughputs (higher is better, like the public
 * benchmarks). The combined score uses the ADR 0005 A6 weights (equal thirds), as the combined rate does.
 *
 * The page source is a plain JavaScript string, so it runs unchanged in any browser page and (for the `js` category,
 * which needs no DOM) in Node for the determinism tests.
 */
import type { CpuCategory } from './calibration.js';

export const CPU_SUITE_ID = 'devicelab-cpu-suite';
/** Bump on any workload change: scores of different versions are not comparable. */
export const CPU_SUITE_VERSION = 1;

export interface CpuSuiteWorkload {
  id: string;
  category: CpuCategory;
  /** What the work unit is (per `scale` = 1, `unitsPerScale` units are done). */
  unit: string;
  unitsPerScale: number;
  /** Whether the workload needs a DOM document (false: runs in Node too). */
  needsDom: boolean;
  description: string;
}

/** The suite's workloads, in run order. Must match `CPU_SUITE_SOURCE`. */
export const CPU_SUITE_WORKLOADS: readonly CpuSuiteWorkload[] = Object.freeze([
  {
    id: 'dom.todo-list',
    category: 'dom',
    unit: 'item',
    unitsPerScale: 2400,
    needsDom: true,
    description: 'TodoMVC-style list: create items, toggle, filter, remove, forced layout',
  },
  {
    id: 'dom.html-parse',
    category: 'dom',
    unit: 'row',
    unitsPerScale: 12000,
    needsDom: true,
    description: 'innerHTML parse of 400-row tables, querySelectorAll and text reads',
  },
  {
    id: 'dom.style-layout',
    category: 'dom',
    unit: 'pass',
    unitsPerScale: 20,
    needsDom: true,
    description: 'class and width changes on a 600-node tree with a stylesheet, forced style recalc and layout',
  },
  {
    id: 'dom.events',
    category: 'dom',
    unit: 'dispatch',
    unitsPerScale: 14000,
    needsDom: true,
    description: 'bubbling CustomEvent dispatch through listeners on a nested tree',
  },
  {
    id: 'js.numeric',
    category: 'js',
    unit: 'step',
    unitsPerScale: 400000,
    needsDom: false,
    description: 'five-body float simulation',
  },
  {
    id: 'js.integer',
    category: 'js',
    unit: 'block',
    unitsPerScale: 30000,
    needsDom: false,
    description: 'ChaCha-style 32-bit add-rotate-xor rounds (integer bit operations)',
  },
  {
    id: 'js.typed-array',
    category: 'js',
    unit: 'pass',
    unitsPerScale: 8,
    needsDom: false,
    description: 'memory-bound Float64Array strided passes and prefix sums over 8 MiB, Int32Array sort',
  },
  {
    id: 'js.json',
    category: 'js',
    unit: 'round-trip',
    unitsPerScale: 48,
    needsDom: false,
    description: 'JSON.stringify and JSON.parse of a 1500-record document',
  },
  {
    id: 'js.regex',
    category: 'js',
    unit: 'pass',
    unitsPerScale: 120,
    needsDom: false,
    description: 'global matches, captures and replaces over 600 synthetic log lines',
  },
  {
    id: 'js.objects-gc',
    category: 'js',
    unit: 'batch',
    unitsPerScale: 400,
    needsDom: false,
    description: 'short-lived objects, arrays, Map and Set churn, string building (GC pressure)',
  },
  {
    id: 'graphics.canvas-paths',
    category: 'graphics',
    unit: 'shape',
    unitsPerScale: 7000,
    needsDom: true,
    description: 'software canvas 2D: paths, arcs, bezier curves, fills and strokes, pixel read-back',
  },
  {
    id: 'graphics.canvas-text',
    category: 'graphics',
    unit: 'string',
    unitsPerScale: 2000,
    needsDom: true,
    description: 'software canvas 2D text shaping and raster, measureText, pixel read-back',
  },
  {
    id: 'graphics.svg',
    category: 'graphics',
    unit: 'element',
    unitsPerScale: 12000,
    needsDom: true,
    description: 'SVG element creation in 600-element batches, transforms, getBBox and getComputedStyle',
  },
  {
    id: 'graphics.css-transforms',
    category: 'graphics',
    unit: 'frame',
    unitsPerScale: 80,
    needsDom: true,
    description: '300 positioned boxes: transform and opacity updates per frame, forced style and layout',
  },
]);

/**
 * The suite as page JavaScript. Evaluating it defines `globalThis.__devicelabCpuSuite` with
 * `run({ scale, only? }) -> Array<{ id, ms, units, checksum }>` (synchronous; one pass over every workload in
 * `CPU_SUITE_WORKLOADS` order, or over the ids in `only`). Data comes from a seeded PRNG, so every pass does the same
 * work. Avoid backticks and dollar-brace in this source (it is a template literal).
 */
export const CPU_SUITE_SOURCE = String.raw`(function () {
  'use strict';
  var VERSION = ${CPU_SUITE_VERSION};
  function prng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function mix(h, v) { return (Math.imul(h ^ (v | 0), 16777619) >>> 0); }
  function n(scale, per) { return Math.max(1, Math.round(scale * per)); }
  function sandbox() {
    var root = document.createElement('div');
    root.style.cssText = 'position:absolute;left:0;top:0;width:1000px;contain:layout style;';
    document.body.appendChild(root);
    return root;
  }
  var W = {};

  // ---- dom ------------------------------------------------------------------------------------------------
  W['dom.todo-list'] = function (units) {
    var rnd = prng(11), root = sandbox(), ul = document.createElement('ul'), h = 2166136261;
    root.appendChild(ul);
    for (var i = 0; i < units; i++) {
      var li = document.createElement('li');
      li.className = 'todo';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      var label = document.createElement('label');
      label.textContent = 'Task ' + i + ' ' + Math.floor(rnd() * 1e6).toString(36);
      var btn = document.createElement('button');
      btn.className = 'destroy';
      btn.textContent = 'x';
      li.appendChild(cb); li.appendChild(label); li.appendChild(btn);
      ul.appendChild(li);
      if (i % 50 === 49) h = mix(h, ul.offsetHeight);
    }
    var items = ul.querySelectorAll('li');
    for (var j = 0; j < items.length; j++) if (rnd() < 0.5) { items[j].classList.add('completed'); items[j].firstChild.checked = true; }
    var done = ul.querySelectorAll('li.completed');
    h = mix(h, done.length);
    for (var k = 0; k < done.length; k += 2) done[k].remove();
    h = mix(h, ul.children.length);
    h = mix(h, ul.offsetHeight);
    root.remove();
    return h;
  };
  W['dom.html-parse'] = function (units) {
    var rnd = prng(12), root = sandbox(), h = 2166136261;
    for (var done = 0; done < units; done += 400) {
      var rows = Math.min(400, units - done), parts = ['<table><tbody>'];
      for (var i = 0; i < rows; i++) {
        parts.push('<tr class="r' + (i % 7) + '"><td>' + (done + i) + '</td><td><a href="#' + i + '">item ' + Math.floor(rnd() * 1e5) +
          '</a></td><td><span class="b">' + (rnd() * 100).toFixed(2) + '</span></td><td><em>x</em> &amp; <strong>y</strong></td></tr>');
      }
      parts.push('</tbody></table>');
      root.innerHTML = parts.join('');
      var cells = root.querySelectorAll('tr.r3 span.b');
      for (var j = 0; j < cells.length; j++) h = mix(h, cells[j].textContent.length);
      h = mix(h, root.querySelectorAll('a').length);
      h = mix(h, root.firstChild.rows.length);
    }
    root.remove();
    return h;
  };
  W['dom.style-layout'] = function (units) {
    var root = sandbox(), h = 2166136261;
    var style = document.createElement('style');
    style.textContent = '.sl .n{display:inline-block;padding:2px;margin:1px;border:1px solid #888;font:12px sans-serif}' +
      '.sl.wide .n{padding:4px}.sl .n:nth-child(3n){width:37px}.sl.alt .n:nth-child(2n+1){margin:3px}' +
      '.sl .g .n{float:left}.sl.alt .g{display:flex;flex-wrap:wrap}';
    root.appendChild(style);
    var box = document.createElement('div');
    box.className = 'sl';
    root.appendChild(box);
    for (var g = 0; g < 30; g++) {
      var grp = document.createElement('div');
      grp.className = 'g';
      for (var i = 0; i < 20; i++) { var d = document.createElement('div'); d.className = 'n'; d.textContent = 'n' + (g * 20 + i); grp.appendChild(d); }
      box.appendChild(grp);
    }
    for (var p = 0; p < units; p++) {
      box.classList.toggle('wide', p % 2 === 0);
      box.classList.toggle('alt', p % 3 === 0);
      box.style.width = (600 + (p % 9) * 40) + 'px';
      h = mix(h, box.offsetHeight);
      h = mix(h, Math.round(box.lastChild.lastChild.getBoundingClientRect().top));
    }
    root.remove();
    return h;
  };
  W['dom.events'] = function (units) {
    var root = sandbox(), h = 2166136261, count = 0, node = root, leaves = [];
    for (var d = 0; d < 12; d++) {
      var c = document.createElement('div');
      c.addEventListener('dl-ev', function (e) { count += e.detail; });
      node.appendChild(c);
      node = c;
    }
    for (var i = 0; i < 8; i++) { var l = document.createElement('span'); node.appendChild(l); leaves.push(l); }
    for (var k = 0; k < units; k++) {
      leaves[k % 8].dispatchEvent(new CustomEvent('dl-ev', { bubbles: true, detail: (k % 5) + 1 }));
    }
    h = mix(h, count);
    root.remove();
    return h;
  };

  // ---- js -------------------------------------------------------------------------------------------------
  W['js.numeric'] = function (units) {
    var PI = Math.PI, SM = 4 * PI * PI, DPY = 365.24;
    var b = [
      [0, 0, 0, 0, 0, 0, SM],
      [4.84143144246472090e+00, -1.16032004402742839e+00, -1.03622044471123109e-01, 1.66007664274403694e-03 * DPY, 7.69901118419740425e-03 * DPY, -6.90460016972063023e-05 * DPY, 9.54791938424326609e-04 * SM],
      [8.34336671824457987e+00, 4.12479856412430479e+00, -4.03523417114321381e-01, -2.76742510726862411e-03 * DPY, 4.99852801234917238e-03 * DPY, 2.30417297573763929e-05 * DPY, 2.85885980666130812e-04 * SM],
      [1.28943695621391310e+01, -1.51111514016986312e+01, -2.23307578892655734e-01, 2.96460137564761618e-03 * DPY, 2.37847173959480950e-03 * DPY, -2.96589568540237556e-05 * DPY, 4.36624404335156298e-05 * SM],
      [1.53796971148509165e+01, -2.59193146099879641e+01, 1.79258772950371181e-01, 2.68067772490389322e-03 * DPY, 1.62824170038242295e-03 * DPY, -9.51592254519715870e-05 * DPY, 5.15138902046611451e-05 * SM]
    ];
    var dt = 0.01, nb = b.length;
    for (var s = 0; s < units; s++) {
      for (var i = 0; i < nb; i++) {
        var bi = b[i];
        for (var j = i + 1; j < nb; j++) {
          var bj = b[j], dx = bi[0] - bj[0], dy = bi[1] - bj[1], dz = bi[2] - bj[2];
          var d2 = dx * dx + dy * dy + dz * dz, mag = dt / (d2 * Math.sqrt(d2));
          bi[3] -= dx * bj[6] * mag; bi[4] -= dy * bj[6] * mag; bi[5] -= dz * bj[6] * mag;
          bj[3] += dx * bi[6] * mag; bj[4] += dy * bi[6] * mag; bj[5] += dz * bi[6] * mag;
        }
      }
      for (var k = 0; k < nb; k++) { var bk = b[k]; bk[0] += dt * bk[3]; bk[1] += dt * bk[4]; bk[2] += dt * bk[5]; }
    }
    var e = 0;
    for (var m = 0; m < nb; m++) e += b[m][0] * 1e3 + b[m][1];
    return Math.round(e * 1e6) >>> 0;
  };
  W['js.integer'] = function (units) {
    var st = new Uint32Array(16), x = new Uint32Array(16), h = 2166136261;
    for (var i = 0; i < 16; i++) st[i] = Math.imul(i + 1, 2654435761) >>> 0;
    function qr(a, b, c, d) {
      x[a] = (x[a] + x[b]) >>> 0; x[d] ^= x[a]; x[d] = (x[d] << 16) | (x[d] >>> 16);
      x[c] = (x[c] + x[d]) >>> 0; x[b] ^= x[c]; x[b] = (x[b] << 12) | (x[b] >>> 20);
      x[a] = (x[a] + x[b]) >>> 0; x[d] ^= x[a]; x[d] = (x[d] << 8) | (x[d] >>> 24);
      x[c] = (x[c] + x[d]) >>> 0; x[b] ^= x[c]; x[b] = (x[b] << 7) | (x[b] >>> 25);
    }
    for (var blk = 0; blk < units; blk++) {
      st[12] = blk;
      x.set(st);
      for (var r = 0; r < 10; r++) {
        qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
        qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
      }
      for (var k = 0; k < 16; k++) h = mix(h, (x[k] + st[k]) >>> 0);
    }
    return h;
  };
  W['js.typed-array'] = function (units) {
    var N = 1 << 20, a = new Float64Array(N), rnd = prng(13), h = 2166136261;
    for (var i = 0; i < N; i++) a[i] = rnd();
    var ints = new Int32Array(1 << 16);
    for (var p = 0; p < units; p++) {
      var stride = 1 + (p % 7) * 16, sum = 0;
      for (var s = 0; s < stride; s++) for (var j = s; j < N; j += stride) sum += a[j];
      for (var q = 1; q < N; q++) a[q] = a[q] * 0.5 + a[q - 1] * 0.5;
      h = mix(h, Math.round(sum * 1000));
      if (p % 4 === 0) {
        for (var t = 0; t < ints.length; t++) ints[t] = (rnd() * 2147483647) | 0;
        ints.sort();
        h = mix(h, ints[ints.length >> 1]);
      }
    }
    return h;
  };
  W['js.json'] = function (units) {
    var rnd = prng(14), recs = [], h = 2166136261;
    for (var i = 0; i < 1500; i++) {
      recs.push({ id: i, name: 'user' + Math.floor(rnd() * 1e6), score: Math.round(rnd() * 1e4) / 100, active: rnd() < 0.5,
        tags: ['a' + (i % 13), 'b' + (i % 7), 'c' + (i % 3)], address: { city: 'c' + (i % 97), zip: 10000 + i, geo: [rnd(), rnd()] } });
    }
    var doc = { version: 1, records: recs };
    for (var k = 0; k < units; k++) {
      var text = JSON.stringify(doc);
      var back = JSON.parse(text);
      h = mix(h, text.length);
      h = mix(h, back.records[k % 1500].address.zip);
      doc.version = back.version + 1;
    }
    return h;
  };
  W['js.regex'] = function (units) {
    var rnd = prng(15), lines = [], h = 2166136261;
    var verbs = ['GET', 'POST', 'PUT', 'DELETE'], words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
    for (var i = 0; i < 600; i++) {
      lines.push('2026-12-' + (10 + (i % 18)) + 'T' + (10 + (i % 13)) + ':' + (10 + (i % 49)) + ':00Z ' + verbs[i % 4] +
        ' /api/' + words[i % 5] + '/' + Math.floor(rnd() * 1e5) + '?q=' + words[(i * 3) % 5] + ' status=' + (200 + (i % 4) * 100) +
        ' ms=' + Math.floor(rnd() * 900) + ' ua="Mozilla/5.0 (X11) Test/' + (i % 9) + '"');
    }
    var text = lines.join('\n');
    var reLine = /^(\S+) (GET|POST|PUT|DELETE) (\/api\/(\w+)\/(\d+))\?q=(\w+) status=(\d{3}) ms=(\d+)/gm;
    var reNum = /\d+/g, reWord = /\b[a-z]{4,}\b/g;
    for (var p = 0; p < units; p++) {
      var m, c = 0, total = 0;
      reLine.lastIndex = 0;
      while ((m = reLine.exec(text)) !== null) { c++; total += +m[8]; if (m[7] === '500') total += m[4].length; }
      h = mix(h, c); h = mix(h, total);
      h = mix(h, (text.match(reWord) || []).length);
      h = mix(h, text.replace(reNum, '#').length);
      h = mix(h, text.split(/\s+/).length);
    }
    return h;
  };
  W['js.objects-gc'] = function (units) {
    var rnd = prng(16), h = 2166136261, keep = [];
    for (var b = 0; b < units; b++) {
      var map = new Map(), set = new Set(), arr = [];
      for (var i = 0; i < 400; i++) {
        var o = { k: 'k' + ((i * 7) % 211), v: rnd(), list: [i, i + 1, i + 2], next: null };
        if (arr.length) o.next = arr[arr.length - 1];
        arr.push(o);
        map.set(o.k, o);
        set.add(o.k + ':' + (i % 17));
      }
      var s = '';
      for (var j = 0; j < 100; j++) s += arr[j].k;
      arr.sort(function (x, y) { return x.v - y.v; });
      h = mix(h, map.size); h = mix(h, set.size); h = mix(h, s.length); h = mix(h, arr[0].list[0]);
      keep.push(arr[b % 400]);
      if (keep.length > 32) keep.shift();
    }
    return h;
  };

  // ---- graphics -------------------------------------------------------------------------------------------
  function canvas(w, hgt) {
    var c = document.createElement('canvas');
    c.width = w; c.height = hgt;
    // willReadFrequently keeps the canvas in software (CPU raster), so the work is the page's CPU work.
    return c.getContext('2d', { willReadFrequently: true, alpha: false });
  }
  function pixels(ctx, w, hgt) {
    var d = ctx.getImageData(0, 0, w, hgt).data, s = 2166136261;
    for (var i = 0; i < d.length; i += 97) s = mix(s, d[i]);
    return s;
  }
  W['graphics.canvas-paths'] = function (units) {
    var rnd = prng(17), ctx = canvas(512, 512), h = 2166136261;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 512, 512);
    for (var i = 0; i < units; i++) {
      var x = rnd() * 512, y = rnd() * 512, r = 4 + rnd() * 40;
      ctx.fillStyle = 'rgba(' + ((i * 37) % 256) + ',' + ((i * 91) % 256) + ',' + ((i * 53) % 256) + ',0.6)';
      ctx.strokeStyle = 'rgb(' + ((i * 13) % 256) + ',40,90)';
      ctx.lineWidth = 1 + (i % 4);
      ctx.beginPath();
      switch (i % 4) {
        case 0: ctx.arc(x, y, r, 0, Math.PI * 2); break;
        case 1: ctx.moveTo(x, y); ctx.bezierCurveTo(x + r, y - r, x - r, y + 2 * r, x + 2 * r, y + r); break;
        case 2: ctx.rect(x, y, r * 1.5, r); break;
        default: ctx.moveTo(x, y); ctx.lineTo(x + r, y + r * 0.3); ctx.lineTo(x - r * 0.4, y + r); ctx.closePath();
      }
      if (i % 2 === 0) ctx.fill(); else ctx.stroke();
      if (i % 500 === 499) h = mix(h, pixels(ctx, 16, 16));
    }
    return mix(h, pixels(ctx, 512, 512));
  };
  W['graphics.canvas-text'] = function (units) {
    var ctx = canvas(512, 256), h = 2166136261, words = ['devicelab', 'calibration', 'throttle', 'Speedometer', 'layout', 'glyph', 'kerning'];
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 512, 256);
    ctx.textBaseline = 'top';
    for (var i = 0; i < units; i++) {
      ctx.font = (10 + (i % 9) * 2) + 'px ' + (i % 2 ? 'serif' : 'sans-serif');
      ctx.fillStyle = 'rgb(' + ((i * 29) % 200) + ',' + ((i * 7) % 200) + ',120)';
      var t = words[i % 7] + ' ' + i;
      ctx.fillText(t, (i * 37) % 440, (i * 23) % 236);
      if (i % 10 === 0) h = mix(h, Math.round(ctx.measureText(t).width * 100));
      if (i % 300 === 299) h = mix(h, pixels(ctx, 8, 8));
    }
    return mix(h, pixels(ctx, 512, 256));
  };
  W['graphics.svg'] = function (units) {
    var NS = 'http://www.w3.org/2000/svg', root = sandbox(), h = 2166136261, rnd = prng(18);
    for (var done = 0; done < units; done += 600) {
      var count = Math.min(600, units - done);
      var svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('width', '800'); svg.setAttribute('height', '600');
      root.appendChild(svg);
      var els = [];
      for (var i = 0; i < count; i++) {
        var kind = i % 3, el;
        if (kind === 0) { el = document.createElementNS(NS, 'rect'); el.setAttribute('width', String(5 + (i % 40))); el.setAttribute('height', String(5 + (i % 23))); }
        else if (kind === 1) { el = document.createElementNS(NS, 'circle'); el.setAttribute('r', String(3 + (i % 17))); }
        else { el = document.createElementNS(NS, 'path'); el.setAttribute('d', 'M0 0 Q ' + (i % 50) + ' ' + (i % 31) + ' ' + (i % 70) + ' 10 T 90 ' + (i % 40)); }
        el.setAttribute('transform', 'translate(' + Math.floor(rnd() * 700) + ',' + Math.floor(rnd() * 500) + ') rotate(' + (i % 360) + ')');
        el.setAttribute('fill', 'hsl(' + (i % 360) + ',60%,50%)');
        svg.appendChild(el);
        els.push(el);
      }
      for (var k = 0; k < els.length; k += 3) { var bb = els[k].getBBox(); h = mix(h, Math.round((bb.width + bb.height) * 10)); }
      for (var m = 0; m < els.length; m += 30) h = mix(h, getComputedStyle(els[m]).fill.length);
      h = mix(h, Math.round(svg.getBoundingClientRect().width));
      svg.remove();
    }
    root.remove();
    return h;
  };
  W['graphics.css-transforms'] = function (units) {
    var root = sandbox(), h = 2166136261, boxes = [];
    root.style.height = '600px';
    for (var i = 0; i < 300; i++) {
      var b = document.createElement('div');
      b.style.cssText = 'position:absolute;width:20px;height:20px;background:hsl(' + i + ',70%,50%);border-radius:4px;left:' + ((i * 37) % 960) + 'px;top:' + ((i * 53) % 580) + 'px';
      root.appendChild(b);
      boxes.push(b);
    }
    for (var f = 0; f < units; f++) {
      for (var k = 0; k < boxes.length; k++) {
        var a = (f * 3 + k) % 360;
        boxes[k].style.transform = 'translate(' + ((a * 7) % 40) + 'px,' + ((a * 3) % 30) + 'px) rotate(' + a + 'deg) scale(' + (0.5 + (a % 10) / 10) + ')';
        boxes[k].style.opacity = String(0.3 + (a % 7) / 10);
      }
      h = mix(h, Math.round(boxes[f % 300].getBoundingClientRect().left * 10));
    }
    root.remove();
    return h;
  };

  var ORDER = ${JSON.stringify(CPU_SUITE_WORKLOADS.map((w) => [w.id, w.unitsPerScale]))};
  function run(opts) {
    var scale = (opts && opts.scale) || 1, only = opts && opts.only, out = [];
    for (var i = 0; i < ORDER.length; i++) {
      var id = ORDER[i][0];
      if (only && only.indexOf(id) < 0) continue;
      var units = n(scale, ORDER[i][1]);
      var t0 = performance.now();
      var checksum = W[id](units);
      var ms = performance.now() - t0;
      out.push({ id: id, ms: ms, units: units, checksum: checksum >>> 0 });
    }
    return out;
  }
  globalThis.__devicelabCpuSuite = { version: VERSION, ids: ORDER.map(function (o) { return o[0]; }), run: run };
  return VERSION;
})()`;

/** One workload timing from one pass of the suite. */
export interface WorkloadSample {
  id: string;
  ms: number;
  units: number;
  checksum: number;
}

const BY_ID = new Map(CPU_SUITE_WORKLOADS.map((w) => [w.id, w]));

export function workloadById(id: string): CpuSuiteWorkload | undefined {
  return BY_ID.get(id);
}

/** A workload's throughput, work units per millisecond (higher is better). */
export function throughput(sample: Pick<WorkloadSample, 'ms' | 'units'>): number {
  if (!(sample.ms > 0) || !Number.isFinite(sample.ms))
    throw new RangeError(`workload time must be > 0 ms, got ${sample.ms}`);
  if (!(sample.units > 0)) throw new RangeError(`workload units must be > 0, got ${sample.units}`);
  return sample.units / sample.ms;
}

/** Geometric mean of positive values. */
export function geometricMean(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('geometric mean of an empty sample');
  let s = 0;
  for (const v of values) {
    if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`geometric mean needs positive values, got ${v}`);
    s += Math.log(v);
  }
  return Math.exp(s / values.length);
}

/**
 * Category scores of one suite pass: for each category, the geometric mean of its workloads' throughputs. Every
 * workload of the category must be present (a partial pass would change the score's meaning).
 */
export function passScores(samples: readonly WorkloadSample[]): Record<CpuCategory, number> {
  const per: Record<CpuCategory, number[]> = { dom: [], js: [], graphics: [] };
  const seen = new Set<string>();
  for (const s of samples) {
    const w = BY_ID.get(s.id);
    if (!w) throw new RangeError(`unknown workload ${s.id}`);
    if (seen.has(s.id)) throw new RangeError(`workload ${s.id} appears twice in one pass`);
    seen.add(s.id);
    per[w.category].push(throughput(s));
  }
  for (const w of CPU_SUITE_WORKLOADS) if (!seen.has(w.id)) throw new RangeError(`pass is missing workload ${w.id}`);
  return { dom: geometricMean(per.dom), js: geometricMean(per.js), graphics: geometricMean(per.graphics) };
}
