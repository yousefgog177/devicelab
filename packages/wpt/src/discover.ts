/**
 * Test discovery in a web-platform-tests checkout without the WPT manifest (plans/08 "Conformance suites"). The rules
 * are a subset of the manifest's (tools/manifest/sourcefile.py at the pinned revision):
 *
 * - `X.any.js` gives one test per `// META: global=` scope; the window scope is `X.any.html`, worker scopes
 *   (`X.any.worker.html`, `X.any.sharedworker.html`, `X.any.serviceworker.html`) are listed as skipped;
 * - `X.window.js` gives `X.window.html`; `X.worker.js` gives `X.worker.html` (skipped: worker scope);
 * - an `.html`, `.htm`, `.xhtml`, `.xht`, `.svg` or `.xml` file that loads `/resources/testharness.js` is a testharness
 *   test; one with `<link rel=match|mismatch>` is a reftest, one under `crashtests/` or named `-crash` a crashtest,
 *   one named `-manual` a manual test (all three skipped: this runner runs testharness tests only);
 * - support paths are never tests: `resources/`, `support/`, `tools/`, `common/` and `interfaces/` directories, and
 *   names starting with `.` or `_`;
 * - variants come from `// META: variant=` and `<meta name="variant" content>`; `long` timeouts from
 *   `// META: timeout=long` and `<meta name="timeout" content="long">`.
 *
 * A test is skipped, with the reason, when it needs a part of `wpt serve` this runner does not have: HTTPS (`.https.`),
 * HTTP/2 (`.h2.`), substitution (`.sub.`), Python handlers (`.py`, referenced by markup or as a string in the test's
 * code), testdriver.js automation, or a file outside the checked-out subset. Each test also lists the platform features it needs (`fetch`, workers, iframes, ...) so an
 * engine without one marks the test "not run" instead of failing it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export type TestKind = 'testharness' | 'reftest' | 'crashtest' | 'manual';

/** A platform feature a test needs; engines report which ones they have (`EngineDriver.features`). */
export type Feature = 'fetch' | 'worker' | 'iframe' | 'window-open';

export interface WptTest {
  /** The test URL path with variant, as wpt.fyi names it, e.g. `/dom/nodes/Node-cloneNode.html` or `/x.any.html?a`. */
  id: string;
  /** The source file, relative to the checkout root, with forward slashes. */
  source: string;
  kind: TestKind;
  /** `long` (60 s harness timeout) or `normal` (10 s). */
  timeout: 'normal' | 'long';
  /** Why the runner does not run this test at all, in any engine; undefined when it runs. */
  skip?: string;
  /** Platform features the test uses (found in its source and its scripts), for per-engine "not run". */
  needs: Feature[];
}

export interface DiscoverOptions {
  /** Directories or files under the checkout to include, e.g. `['dom', 'webidl']`. */
  include: readonly string[];
}

const DOCUMENT_EXTENSIONS = new Set(['.html', '.htm', '.xhtml', '.xht', '.svg', '.xml']);
const SUPPORT_DIRS = new Set(['resources', 'support', 'tools', 'common', 'interfaces']);
const WORKER_SCOPES: Record<string, string> = {
  dedicatedworker: 'worker',
  sharedworker: 'sharedworker',
  serviceworker: 'serviceworker',
  'dedicatedworker-module': 'worker-module',
  'sharedworker-module': 'sharedworker-module',
  'serviceworker-module': 'serviceworker-module',
  shadowrealm: 'shadowrealm',
};

const toPosix = (p: string) => p.split(path.sep).join('/');

/** `// META: key=value` lines at the top of a `.js` test. */
export function parseMeta(source: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const line of source.split(/\r?\n/)) {
    const m = /^\/\/\s*META:\s*([a-z-]+)=(.*)$/.exec(line.trim());
    if (m) out.push({ key: m[1] as string, value: (m[2] as string).trim() });
    else if (line.trim() !== '' && !line.trim().startsWith('//')) break;
  }
  return out;
}

/** The scopes of an `.any.js` test (`// META: global=`), expanded as the manifest does. */
export function anyScopes(meta: readonly { key: string; value: string }[]): string[] {
  const globals = meta.filter((m) => m.key === 'global').flatMap((m) => m.value.split(','));
  const requested = globals.length ? globals.map((g) => g.trim()).filter(Boolean) : ['window', 'dedicatedworker'];
  const out = new Set<string>();
  for (const g of requested) {
    if (g === 'worker') for (const w of ['dedicatedworker', 'sharedworker', 'serviceworker']) out.add(w);
    else if (g === 'default') for (const w of ['window', 'dedicatedworker']) out.add(w);
    else out.add(g);
  }
  return [...out];
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** Scripts and other files a document test refers to by `src`, `href` or `xlink:href`. */
export function documentReferences(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<(script|link|img|iframe|object|embed|image)\b[^>]*>/gi)) {
    const tag = m[0];
    const kind = (m[1] as string).toLowerCase();
    if (kind === 'link') {
      const rel = (attr(tag, 'rel') ?? '').toLowerCase();
      if (rel === 'match' || rel === 'mismatch' || rel === 'help' || rel === 'author') continue;
    }
    // Markup quoted in script code (`"<script src=\"data:...\">"`) leaves escaped quotes around the value: drop them.
    const v = (attr(tag, 'src') ?? attr(tag, 'xlink:href') ?? attr(tag, 'href') ?? attr(tag, 'data'))
      ?.replace(/^[\\"']+/, '')
      .replace(/\\?["']+$/, '');
    if (v && !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(v) && !/\$\{|\{\{/.test(v)) out.push(v);
  }
  return out;
}

function metaContent(html: string, name: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    if ((attr(m[0], 'name') ?? '').toLowerCase() === name) {
      const c = attr(m[0], 'content');
      if (c !== undefined) out.push(c);
    }
  }
  return out;
}

/** Features used by a test's own source or scripts (a plain text scan: it can over-report, never runs code). */
export function featuresIn(text: string): Feature[] {
  const out = new Set<Feature>();
  if (/\bfetch\s*\(|\bfetch_spec\b|\bidl_test\s*\(/.test(text)) out.add('fetch');
  if (/\bnew\s+(?:Shared)?Worker\s*\(|fetch_tests_from_worker|\bserviceWorker\b/.test(text)) out.add('worker');
  if (/<iframe\b|createElement\(\s*["'`]iframe["'`]\s*\)|\bframes\[|contentWindow|contentDocument/i.test(text))
    out.add('iframe');
  if (/\bwindow\.open\s*\(|\bopen\(\s*["'`]/.test(text)) out.add('window-open');
  return [...out].sort();
}

/** The checkout file a reference resolves to (absolute from the root, or relative to the test), or null. */
function resolveRef(testDir: string, ref: string): string {
  const clean = ref.split(/[?#]/)[0] as string;
  return clean.startsWith('/') ? clean.slice(1) : toPosix(path.posix.normalize(path.posix.join(testDir, clean)));
}

/** Files the runner generates or replaces, so they count as present even when absent from the checkout. */
function generated(rel: string, root: string): boolean {
  if (rel === 'resources/testharnessreport.js') return true;
  if (rel === 'resources/WebIDLParser.js') return existsSync(path.join(root, 'resources/webidl2/lib/webidl2.js'));
  const m = /^(.*)\.(any|window)\.html$/.exec(rel);
  return m ? existsSync(path.join(root, `${m[1]}.${m[2]}.js`)) : false;
}

/** A Python handler the test's code loads by URL (`iframe.src = "encoding.py?label=" + x`), or null. */
export function pythonHandlerIn(code: string): string | null {
  const m = /["'`]([^"'`\s]*\.py)(?:\?[^"'`]*)?["'`]/.exec(code);
  return m ? (m[1] as string) : null;
}

function skipReason(root: string, testDir: string, name: string, refs: readonly string[]): string | undefined {
  if (/\.https\./.test(name) || /\.https$/.test(path.basename(name, path.extname(name))))
    return 'needs HTTPS (wpt serve TLS hosts)';
  if (/\.h2\./.test(name)) return 'needs HTTP/2 (wpt serve)';
  if (/\.sub\./.test(name)) return 'needs wpt serve substitution (.sub.)';
  for (const ref of refs) {
    const rel = resolveRef(testDir, ref);
    if (/testdriver(?:-actions|-vendor)?\.js$/.test(rel)) return 'needs testdriver.js automation (wptrunner executor)';
    if (rel.endsWith('.py')) return `needs a wpt serve Python handler (/${rel})`;
    if (/\.sub\.[a-z]+$/.test(rel)) return `needs wpt serve substitution (/${rel})`;
    if (rel === '' || rel.startsWith('..')) continue;
    if (!generated(rel, root) && !existsSync(path.join(root, rel)))
      return `needs /${rel}, outside the checked-out subset`;
  }
  return undefined;
}

function scriptText(root: string, testDir: string, refs: readonly string[]): string {
  let text = '';
  for (const ref of refs) {
    const rel = resolveRef(testDir, ref);
    // Shared harness files are not the test's own code: idlharness.js is the exception (it fetches IDL files).
    if (rel.startsWith('resources/') && rel !== 'resources/idlharness.js') continue;
    if (!rel.endsWith('.js')) continue;
    try {
      text += `\n${readFileSync(path.join(root, rel), 'utf8')}`;
    } catch {
      // missing: reported by skipReason
    }
  }
  return text;
}

function isSupportPath(rel: string): boolean {
  const parts = rel.split('/');
  if (parts.slice(0, -1).some((p) => SUPPORT_DIRS.has(p))) return true;
  const base = parts[parts.length - 1] as string;
  return base.startsWith('.') || base.startsWith('_');
}

function walk(root: string, rel: string, out: string[]): void {
  const abs = path.join(root, rel);
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(abs);
  } catch {
    return;
  }
  if (st.isFile()) {
    out.push(toPosix(rel));
    return;
  }
  for (const name of readdirSync(abs).sort()) {
    if (name === '.git') continue;
    walk(root, rel ? path.join(rel, name) : name, out);
  }
}

function jsTests(root: string, rel: string, text: string): WptTest[] {
  const m = /^(.*)\.(any|window|worker)\.js$/.exec(rel);
  if (!m) return [];
  const base = m[1] as string;
  const flavour = m[2] as string;
  const meta = parseMeta(text);
  const timeout = meta.some((x) => x.key === 'timeout' && x.value === 'long') ? 'long' : 'normal';
  const variants = meta.filter((x) => x.key === 'variant').map((x) => x.value);
  const scripts = meta.filter((x) => x.key === 'script').map((x) => x.value);
  const testDir = path.posix.dirname(rel);
  const code = text + scriptText(root, testDir, scripts);
  const handler = pythonHandlerIn(code);
  const skip =
    skipReason(root, testDir, rel, scripts) ??
    (handler ? `needs a wpt serve Python handler (${handler}, loaded by the test's script)` : undefined);
  const needs = featuresIn(code);
  const scopes: { url: string; skip?: string }[] = [];
  if (flavour === 'window') scopes.push({ url: `${base}.window.html` });
  else if (flavour === 'worker')
    scopes.push({ url: `${base}.worker.html`, skip: 'worker scope: this runner runs window tests only' });
  else {
    for (const scope of anyScopes(meta)) {
      if (scope === 'window') scopes.push({ url: `${base}.any.html` });
      else {
        const suffix = WORKER_SCOPES[scope] ?? scope;
        scopes.push({ url: `${base}.any.${suffix}.html`, skip: `${scope} scope: this runner runs window tests only` });
      }
    }
  }
  const out: WptTest[] = [];
  for (const scope of scopes) {
    for (const v of variants.length ? variants : ['']) {
      const reason = scope.skip ?? skip;
      out.push({
        id: `/${scope.url}${v}`,
        source: rel,
        kind: 'testharness',
        timeout,
        ...(reason ? { skip: reason } : {}),
        needs,
      });
    }
  }
  return out;
}

function documentTests(root: string, rel: string, text: string): WptTest[] {
  if (!/\/resources\/testharness\.js/.test(text)) return [];
  const name = path.posix.basename(rel);
  const testDir = path.posix.dirname(rel);
  // Markup only: references inside inline scripts are strings the test builds (`innerHTML = '<img src=x>'`).
  const refs = documentReferences(text.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1</script>'));
  let kind: TestKind = 'testharness';
  if (/<link\b[^>]*\brel\s*=\s*["']?(?:match|mismatch)\b/i.test(text)) kind = 'reftest';
  else if (rel.split('/').includes('crashtests') || /-crash\.[a-z]+$/.test(name)) kind = 'crashtest';
  else if (/-manual\.[a-z]+$/.test(name)) kind = 'manual';
  const timeout = metaContent(text, 'timeout').includes('long') ? 'long' : 'normal';
  const variants = metaContent(text, 'variant');
  const inline = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  const code = `${inline}\n${scriptText(root, testDir, refs)}`;
  const handler = pythonHandlerIn(code);
  const skip =
    kind !== 'testharness'
      ? `${kind}: this runner runs testharness tests only`
      : (skipReason(root, testDir, name, refs) ??
        (handler ? `needs a wpt serve Python handler (${handler}, loaded by the test's script)` : undefined));
  const needs = featuresIn(`${code}\n${text.match(/<iframe\b/i) ? '<iframe' : ''}`);
  return (variants.length ? variants : ['']).map((v) => ({
    id: `/${rel}${v}`,
    source: rel,
    kind,
    timeout,
    ...(skip ? { skip } : {}),
    needs,
  }));
}

/** Every test under the included paths, sorted by id. */
export function discoverTests(root: string, options: DiscoverOptions): WptTest[] {
  const files: string[] = [];
  for (const inc of options.include) walk(root, inc.replace(/^\/+|\/+$/g, ''), files);
  const tests: WptTest[] = [];
  for (const rel of [...new Set(files)]) {
    if (isSupportPath(rel)) continue;
    const ext = path.posix.extname(rel).toLowerCase();
    if (ext === '.js') {
      if (!/\.(any|window|worker)\.js$/.test(rel)) continue;
      tests.push(...jsTests(root, rel, readFileSync(path.join(root, rel), 'utf8')));
    } else if (DOCUMENT_EXTENSIONS.has(ext)) {
      tests.push(...documentTests(root, rel, readFileSync(path.join(root, rel), 'utf8')));
    }
  }
  return tests.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The checked-out revision: the commit `HEAD` points to (detached or on a branch), or null. */
export function checkoutRevision(root: string): string | null {
  try {
    const head = readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (!ref) return null;
    const file = path.join(root, '.git', ...ref.split('/'));
    if (existsSync(file)) return readFileSync(file, 'utf8').trim();
    const packed = readFileSync(path.join(root, '.git', 'packed-refs'), 'utf8');
    return (
      packed
        .split('\n')
        .find((l) => l.endsWith(` ${ref}`))
        ?.split(' ')[0] ?? null
    );
  } catch {
    return null;
  }
}

/**
 * The directories of a cone-mode sparse checkout (`.git/info/sparse-checkout`), leaves only (`dom/nodes`, not `dom`);
 * null when the checkout is not sparse.
 */
export function sparsePaths(root: string): string[] | null {
  let text: string;
  try {
    text = readFileSync(path.join(root, '.git', 'info', 'sparse-checkout'), 'utf8');
  } catch {
    return null;
  }
  const dirs = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('/') && l.endsWith('/') && l !== '/' && !l.includes('*'))
    .map((l) => l.slice(1, -1));
  return dirs.filter((d) => !dirs.some((o) => o !== d && o.startsWith(`${d}/`))).sort();
}
