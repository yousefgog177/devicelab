/**
 * GPU capture of a running full-mode session (PLAN.md M2 "the harvest probe"; plans/12 §1): the capture kit
 * (research/gpu-dataset/capture-kit) runs in a page of the session, the capture is compared with the session's profile
 * through @devicelab/validate (the comparison `devicelab compare` runs), and the comparison becomes evidence in the
 * applied report (ADR 0010, kind `probe`).
 *
 *   1. serve the kit page on loopback with the cross-origin isolation headers (the kit's own serve.mjs);
 *   2. open a page in the session (the profile is applied before it runs) and load probe.html there; with `scenes`,
 *      render the DOM reference scenes in the same page (the kit's scenes.mjs);
 *   3. assemble the capture document with the kit's assemble.mjs, the code run-cdp.mjs uses, so the capture has the
 *      kit's format (research/schemas/gpu-dataset-capture.schema.json) and its redaction: the session switches
 *      (user-data-dir, the debugging transport) are dropped, the profile switch value is replaced by its record id and
 *      SHA-256, path-like switch values are redacted, and no machine or user names, LUIDs or serials are read;
 *   4. compare it with the profile (`gpuProfileFromResolved` + `compareCaptures`);
 *   5. {@link applyCaptureEvidence}: one evidence record per report entry the compared fields belong to. An entry
 *      becomes `exact` only when it was planned `exact`, nothing else verified it (`approximate` / `no-evidence`), and
 *      every profile field of the entry was compared and matched. A mismatch lowers a planned-exact entry to
 *      `approximate` (`readback-mismatch`, or `host-limited` when every difference is a host limit the comparison
 *      confirmed); entries planned `reported` or `unsupported` keep their status and only cite the evidence.
 *
 * The kit is plain JavaScript outside the packages; it is loaded from `kitDir` (default: the repository's
 * research/gpu-dataset/capture-kit, found relative to this module).
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FullSession, LaunchPlan, ReportEntry } from '@devicelab/full';
import { setStatus } from '@devicelab/full';
import type { Resolution } from '@devicelab/profiles';
import { countStatuses, type EvidenceRecord, type ReportStatus } from '@devicelab/schema';
import {
  type CaptureDoc,
  compareCaptures,
  type FieldResult,
  type GpuCompareReport,
  type GpuId,
  gpuProfileFromResolved,
  type Precondition,
  type StatusCounts,
  type Verdict,
} from '@devicelab/validate';
import { devicelabError } from './errors.js';
import type { AppliedReportDocument } from './report.js';

/** The repository's capture kit, relative to this module (src/ or dist/ of packages/devicelab). */
export const DEFAULT_KIT_DIR = fileURLToPath(new URL('../../../research/gpu-dataset/capture-kit/', import.meta.url));

export interface CaptureOptions {
  /** Kit protocol: `quick` (default, well under 30 s) or `perf` (more warm-up and repetitions for layer D). */
  mode?: 'quick' | 'perf';
  /**
   * Also render the DOM reference scenes (kit 0.3.0; the capture becomes schemaVersion 0.3.0 with a `renders`
   * section): `true` for every DOM scene of the manifest, or a list of scene ids. Needs `out` or `assetsDir` for the
   * PNGs.
   */
  scenes?: boolean | string[];
  /** DPR list for the scenes instead of the manifest's. */
  dpr?: number[];
  /** Scene manifest (default: the repository's reference/scenes/manifest.json). */
  manifest?: string;
  /**
   * Write the capture JSON to this file; the scene PNGs go next to it (`<dir>/<captureId>/`) and the capture refers
   * to them by relative path. Without `out` or `assetsDir` the in-page scene images are not kept (their hashes are).
   */
  out?: string;
  /** Folder for the scene PNGs when the capture is not written to a file (default: the folder of `out`). */
  assetsDir?: string;
  /**
   * The kit's native part (nvidia-smi, vulkaninfo, the Windows registry and DXGI) for the real host GPU: `'auto'`
   * (default) runs it when the session has a profile switch, whose SystemInfo shows the profile GPU; otherwise the
   * session's own SystemInfo is the host's.
   */
  native?: boolean | 'auto';
  /** `metadata.host.label` (default `devicelab-session`). */
  hostLabel?: string;
  /** The capture kit folder (default {@link DEFAULT_KIT_DIR}). */
  kitDir?: string;
  /** Time the kit page may take, in ms (default 240000, as run-cdp.mjs). */
  timeoutMs?: number;
}

/** The capture document (gpu-dataset-capture.schema.json). */
export type CaptureDocument = CaptureDoc & Record<string, unknown>;

/** What a capture did to one report entry. */
export interface CaptureEntryEffect {
  field: string;
  /** Profile fields of the comparison that belong to the entry, and how many matched. */
  fields: number;
  matched: number;
  /** Fields the capture had no comparable value for (missing or not comparable). */
  unverified: number;
  evidence?: string;
  from: ReportStatus;
  to: ReportStatus;
}

/** The comparison summary the report carries (`AppliedReportDocument.captures`). */
export interface CaptureSummary {
  captureId: string;
  schemaVersion: string;
  kitVersion: string | null;
  capturedAt: string | null;
  /** The file the capture was written to, when `out` was given. */
  file?: string;
  compare?: {
    tool: string;
    toolVersion: string;
    verdict: Verdict;
    counts: StatusCounts;
    fields: number;
    preconditions: Precondition[];
    hostGpu: GpuId;
    sameModel: boolean | null;
    failingFields: string[];
    hostLimitedFields: string[];
  };
  /** Why the capture was not compared (no GPU section in the profile, no page capture). */
  compareError?: string;
  /** Evidence records written for this capture (ids `ev_capture_<n>`). */
  evidence: string[];
  entries: CaptureEntryEffect[];
}

export interface SessionCaptureResult {
  capture: CaptureDocument;
  /** The @devicelab/validate comparison with the session's profile (undefined when it could not run). */
  compare: GpuCompareReport | undefined;
  /** Path of the written capture, when `out` was given. */
  file?: string;
  /** What the report shows for this capture (summary and entry effects as of the latest `report()`). */
  summary: CaptureSummary;
}

// ---------------------------------------------------------------------------------------------------------------
// The kit's modules (plain JavaScript)
// ---------------------------------------------------------------------------------------------------------------

type Send = (method: string, params: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;

interface KitAssemble {
  KIT_FILES: string[];
  SCENE_WARMUP_MS: number;
  recordableSwitches(args: readonly string[]): string[];
  profileOfSwitches(switches: readonly string[]): Record<string, unknown> | null;
  native(): Record<string, unknown> & { hostGpu?: { pciDevice?: string | null } | null };
  assembleCapture(o: Record<string, unknown>): { doc: CaptureDocument; captureId: string };
}
interface KitServe {
  startServer(o?: { port?: number; host?: string }): Promise<{ origin: string; close(): Promise<void> }>;
}
interface KitScenes {
  SCENES_DIR: string;
  loadManifest(file: string): { manifest: unknown; sha256: string };
  planScenes(
    manifest: unknown,
    o: { filter: string[] | null; dprOverride: number[] | null; gpuPath: string },
  ): { plan: { page: string }[]; skipped: unknown[] };
  renderScenes(o: Record<string, unknown>): Promise<unknown>;
}

async function loadKit(dir: string): Promise<{ assemble: KitAssemble; serve: KitServe; dir: string }> {
  const files = ['assemble.mjs', 'serve.mjs', 'kit.js', 'probe.html'];
  const missing = files.filter((f) => !existsSync(path.join(dir, f)));
  if (missing.length) {
    throw devicelabError(
      'EB_COMPONENT_MISSING',
      `the GPU capture kit is not in ${dir} (missing ${missing.join(', ')})`,
      {
        details: { kitDir: dir },
        fix: 'pass kitDir (the research/gpu-dataset/capture-kit folder of a devicelab checkout)',
      },
    );
  }
  const load = <T>(f: string) => import(pathToFileURL(path.join(dir, f)).href) as Promise<T>;
  return { assemble: await load<KitAssemble>('assemble.mjs'), serve: await load<KitServe>('serve.mjs'), dir };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls the page until window.__devicelabCapture settled (the session's CDP commands time out sooner than the kit). */
const STATE_EXPRESSION = `/*devicelab:capture-state*/(() => {
  const p = window.__devicelabCapture;
  if (!p || typeof p.then !== 'function') return 'missing';
  if (!window.__devicelabCaptureState) {
    window.__devicelabCaptureState = 'running';
    p.then(() => { window.__devicelabCaptureState = 'done'; }, (e) => { window.__devicelabCaptureState = 'error: ' + String(e && e.message || e); });
  }
  return window.__devicelabCaptureState;
})()`;

async function runKitPage(
  send: Send,
  sessionId: string,
  timeoutMs: number,
): Promise<{ page: Record<string, unknown> | null; pageError: string | null }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = (await send('Runtime.evaluate', { expression: STATE_EXPRESSION, returnByValue: true }, sessionId).catch(
      (e: Error) => ({ error: e.message }),
    )) as { result?: { value?: string } };
    const state = r.result?.value;
    if (state === 'done') break;
    if (state?.startsWith('error')) return { page: null, pageError: state.slice(0, 2000) };
    if (Date.now() > deadline) return { page: null, pageError: `timeout after ${Math.round(timeoutMs / 1000)} s` };
    await sleep(250);
  }
  const ev = (await send(
    'Runtime.evaluate',
    { expression: 'window.__devicelabCapture', awaitPromise: true, returnByValue: true },
    sessionId,
  )) as { result?: { value?: Record<string, unknown> }; exceptionDetails?: unknown };
  return {
    page: ev.result?.value ?? null,
    pageError: ev.exceptionDetails ? JSON.stringify(ev.exceptionDetails).slice(0, 2000) : null,
  };
}

const CAPTURE_BROWSERS = new Set(['chrome', 'edge', 'brave', 'chromium', 'firefox', 'safari']);

/** The capture's browser name: the running build (`chromium` for devicelab's build), else the profile's browser. */
export function captureBrowserName(plan: LaunchPlan): string {
  const name = plan.browser.build === 'devicelab-chromium' ? 'chromium' : plan.browser.name;
  return CAPTURE_BROWSERS.has(name) ? name : 'other';
}

/**
 * Runs the capture kit in a new page of `session` and returns the capture document (not compared). The page is closed
 * afterwards; the session stays open.
 */
export async function captureSessionGpu(
  session: FullSession,
  plan: LaunchPlan,
  options: CaptureOptions & { profileId?: string } = {},
): Promise<{ capture: CaptureDocument; file?: string }> {
  const kit = await loadKit(path.resolve(options.kitDir ?? DEFAULT_KIT_DIR));
  const repoRoot = path.resolve(kit.dir, '..', '..', '..');
  const mode = options.mode === 'perf' ? 'perf' : 'quick';
  const out = options.out === undefined ? undefined : path.resolve(options.out);
  const assetsDir = options.assetsDir ?? (out ? path.dirname(out) : undefined);
  const sceneFilter = Array.isArray(options.scenes) ? options.scenes : null;
  const sceneMode = options.scenes === true || (sceneFilter !== null && sceneFilter.length > 0);
  if (sceneMode && !assetsDir) {
    throw devicelabError('EB_CONFIG_INVALID', 'capture scenes need a folder for their PNGs', {
      fix: 'pass out (the capture file) or assetsDir',
    });
  }
  const cdp = session.cdp;
  const send: Send = (method, params, sessionId) => cdp.send(method, params, sessionId);
  // run-cdp.mjs reads raw CDP messages ({ result } or { error }); scenes.mjs takes that shape.
  const rawSend = (method: string, params: Record<string, unknown>, sessionId?: string) =>
    cdp.send(method, params, sessionId).then(
      (result) => ({ result }),
      (e: Error) => ({ error: { message: e.message } }),
    );

  const bv = (await send('Browser.getVersion', {})) as { product: string };
  const si = ((await send('SystemInfo.getInfo', {})) as { gpu?: unknown }).gpu ?? null;
  const switches = kit.assemble.recordableSwitches(plan.args);
  const profile = kit.assemble.profileOfSwitches(switches);
  const nativeWanted = options.native === true || ((options.native ?? 'auto') === 'auto' && profile !== null);
  const nat = nativeWanted ? kit.assemble.native() : null;
  const headless = plan.args.some((a) => a === '--headless' || a.startsWith('--headless='));

  let scenes: Record<string, unknown> | null = null;
  let sc: KitScenes | undefined;
  let kitFiles = kit.assemble.KIT_FILES;
  if (sceneMode) {
    sc = (await import(pathToFileURL(path.join(kit.dir, 'scenes.mjs')).href)) as KitScenes;
    const manifestFile = path.resolve(options.manifest ?? path.join(repoRoot, 'reference', 'scenes', 'manifest.json'));
    const manifestInfo = sc.loadManifest(manifestFile);
    const scenePlan = sc.planScenes(manifestInfo.manifest, {
      filter: sceneFilter,
      dprOverride: options.dpr ?? null,
      gpuPath: 'hardware',
    });
    kitFiles = [
      ...kitFiles,
      'scenes.mjs',
      ...[...new Set(scenePlan.plan.map((p) => p.page))].sort().map((p) => `scenes/${p}`),
    ];
    scenes = { sc, plan: scenePlan, manifestInfo, manifestFile, filter: sceneFilter, dprOverride: options.dpr ?? null };
  }

  const srv = await kit.serve.startServer();
  let page: Record<string, unknown> | null = null;
  let pageError: string | null = null;
  let rendered: unknown = null;
  let renderDir: string | null = null;
  let targetId: string | undefined;
  try {
    const target = await session.newPage();
    targetId = target.targetId;
    await send('Page.navigate', { url: `${srv.origin}/probe.html?mode=${mode}` }, target.sessionId);
    ({ page, pageError } = await runKitPage(send, target.sessionId, options.timeoutMs ?? 240_000));
    if (sc && scenes) {
      // the kit's warm-up: the first scene at least SCENE_WARMUP_MS after the browser started
      const started = Date.parse(session.report().session.startedAt);
      const since = Date.now() - (Number.isNaN(started) ? Date.now() : started);
      if (since < kit.assemble.SCENE_WARMUP_MS) await sleep(kit.assemble.SCENE_WARMUP_MS - since);
      const { mkdtemp } = await import('node:fs/promises');
      const os = await import('node:os');
      renderDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-render-'));
      rendered = await sc.renderScenes({
        send: rawSend,
        sid: target.sessionId,
        plan: (scenes.plan as { plan: unknown }).plan,
        pageUrl: (p: string) => `${srv.origin}/scenes/${p}`,
        sceneDir: renderDir,
        pngPrefix: 'render',
        gpuPath: 'hardware',
      });
    }
  } finally {
    if (targetId) await send('Target.closeTarget', { targetId }).catch(() => undefined);
    await srv.close();
  }

  const runName = out ? path.basename(out) : undefined;
  const { doc } = kit.assemble.assembleCapture({
    bv,
    si,
    page,
    pageError,
    rendered,
    renderDir,
    scenes,
    nat,
    preflight: null,
    profile,
    switches,
    headless,
    hostLabel: options.hostLabel ?? 'devicelab-session',
    browserName: captureBrowserName(plan),
    mode,
    gpuPath: 'hardware',
    gpuPathSwitches: [],
    enforcement: null,
    pageOrigin: 'http-loopback-coop-coep',
    context: `devicelab full-mode session capture (launch() of profile ${options.profileId ?? plan.profileId}, the profile applied to the page)`,
    launchProfile:
      'devicelab full-mode session: fresh temporary user-data-dir in the session root, removed when the session closes',
    assetsDir: assetsDir ?? null,
    run: (id: string) => runName ?? `devicelab-session/${id}.json`,
    kitFiles,
    repoRoot,
  });
  if (out) {
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(doc, null, 2)}\n`);
    return { capture: doc, file: out };
  }
  return { capture: doc };
}

/** Compares a capture with the session's profile, as `devicelab compare <capture> --profile <id>` does. */
export function compareSessionCapture(
  capture: CaptureDocument,
  resolution: Resolution,
  plan: LaunchPlan,
  file?: string,
): GpuCompareReport {
  const profile = gpuProfileFromResolved(resolution.resolved);
  const hostSource = capture.metadata?.host?.gpu?.source;
  const hostGpu =
    (hostSource === undefined || hostSource === 'unavailable') && plan.host.gpu
      ? `${plan.host.gpu.vendorId}:${plan.host.gpu.deviceId}`
      : undefined;
  return compareCaptures({
    captures: [{ doc: capture, ...(file === undefined ? {} : { file }) }],
    profile,
    ...(hostGpu === undefined ? {} : { hostGpu }),
    // expected and actual values for matching fields too: they become the evidence records' expected/observed
    options: { verbose: true },
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Report evidence
// ---------------------------------------------------------------------------------------------------------------

/**
 * Report entries a dataset field path belongs to, most specific first: `webgl2.params.MAX_SAMPLES` ->
 * `gpu.webgl2.params.MAX_SAMPLES`, else `gpu.webgl2.params`, else `gpu.webgl2`. The masked vendor/renderer pair goes
 * to `gpu.webgl.vendor` and `gpu.webgl.renderer` (element 0 and 1). Per-browser media fields count only for the capture's
 * browser. `decisions.featureStatus` also goes to each `gpu.decisions.featureStatus.<feature>` entry (`key`: that
 * feature's status alone).
 */
export function reportFieldsFor(
  datasetPath: string,
  entries: Readonly<Record<string, unknown>>,
  browser: string,
): { field: string; index?: number; key?: string }[] {
  const first = (...candidates: string[]) => {
    const f = candidates.find((c) => c in entries);
    return f === undefined ? [] : [{ field: f }];
  };
  const walkUp = (base: string, rest: string[]) => {
    const out: string[] = [];
    for (let i = rest.length; i >= 0; i--) out.push([base, ...rest.slice(0, i)].join('.'));
    return first(...out);
  };
  const [head, ...rest] = datasetPath.split('.');
  if (datasetPath === 'identity.pci') return first('gpu.pci', 'gpu.gpuInfo');
  if (datasetPath === 'identity.webgl.maskedVendorRenderer') {
    if ('gpu.webgl.vendor' in entries && 'gpu.webgl.renderer' in entries)
      return [
        { field: 'gpu.webgl.vendor', index: 0 },
        { field: 'gpu.webgl.renderer', index: 1 },
      ];
    return first('gpu.webgl');
  }
  if (head === 'identity' && rest[0] === 'webgl') return walkUp('gpu.webgl', rest.slice(1));
  if (head === 'webgl1') return walkUp('gpu.webgl', rest);
  if (head === 'webgl2') return walkUp('gpu.webgl2', rest);
  if (head === 'webgpu') return walkUp('gpu.webgpu', rest);
  if (datasetPath === 'decisions.featureStatus') {
    const prefix = 'gpu.decisions.featureStatus.';
    const perFeature = Object.keys(entries)
      .filter((f) => f.startsWith(prefix))
      .sort()
      .map((field) => ({ field, key: field.slice(prefix.length) }));
    return [...walkUp('gpu.decisions', rest), ...perFeature];
  }
  if (head === 'decisions') return walkUp('gpu.decisions', rest);
  if (head === 'media') {
    // `media.<name>@<browser>[+<browser>]` is one browser's value; without `@` it is every browser's. Each video API
    // has its own entry (`gpu.video.decodingInfo`); `gpu.video.capabilities` is the older single entry.
    const [path, scope] = datasetPath.split('@');
    const name = (path ?? '').split('.')[1];
    return scope === undefined || scope.split('+').includes(browser)
      ? first(...(name ? [`gpu.video.${name}`] : []), 'gpu.video.capabilities')
      : [];
  }
  return [];
}

interface Part {
  path: string;
  status: FieldResult['status'];
  expected: unknown;
  actual: unknown;
  hostLimit?: FieldResult['hostLimit'];
}

const COMPARED = new Set<FieldResult['status']>(['match', 'mismatch', 'lower']);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const short = (v: unknown) => {
  const s = JSON.stringify(v) ?? 'undefined';
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
};

/**
 * Adds the evidence of a compared capture to a report document (in place; `doc` is a freshly built document). Returns
 * the summary written to `doc.captures`. `firstId` numbers the evidence records (`ev_capture_<n>`).
 */
export function applyCaptureEvidence(
  doc: AppliedReportDocument,
  result: { capture: CaptureDocument; compare: GpuCompareReport | undefined; file?: string; compareError?: string },
  firstId = 1,
): CaptureSummary {
  const { capture, compare } = result;
  const c = compare?.captures[0];
  const summary: CaptureSummary = {
    captureId: capture.captureId,
    schemaVersion: String(capture.schemaVersion ?? ''),
    kitVersion: capture.kit?.version ?? null,
    capturedAt: capture.metadata?.capturedAt ?? null,
    ...(result.file === undefined ? {} : { file: result.file }),
    evidence: [],
    entries: [],
  };
  if (!compare || !c) {
    summary.compareError = result.compareError ?? 'not compared';
    return summary;
  }
  summary.compare = {
    tool: compare.tool,
    toolVersion: compare.toolVersion,
    verdict: c.verdict,
    counts: c.counts,
    fields: c.fields.length,
    preconditions: c.preconditions,
    hostGpu: c.hostGpu,
    sameModel: c.sameModel,
    failingFields: compare.aggregate.failingFields,
    hostLimitedFields: compare.aggregate.hostLimitedFields,
  };

  const browser = capture.metadata?.browser?.name ?? '';
  const groups = new Map<string, Part[]>();
  for (const r of c.fields) {
    if (r.scope !== 'profile') continue;
    for (const { field, index, key } of reportFieldsFor(r.path, doc.entries, browser)) {
      let part: Part = {
        path: r.path,
        status: r.status,
        expected: r.expected,
        actual: r.actual,
        ...(r.hostLimit ? { hostLimit: r.hostLimit } : {}),
      };
      if (index !== undefined) {
        // one element of a [vendor, renderer] pair: compared on its own
        const e = Array.isArray(r.expected) ? r.expected[index] : undefined;
        const a = Array.isArray(r.actual) ? r.actual[index] : undefined;
        const status = COMPARED.has(r.status) ? (same(e, a) ? 'match' : 'mismatch') : r.status;
        part = { path: `${r.path}[${index}]`, status, expected: e, actual: a };
      }
      if (key !== undefined) {
        // one feature of the status map: compared on its own, when the entry asks for the status the record has (the
        // identity tier's per-feature entries request list outcomes such as `blocklisted`, not reported statuses)
        const of = (v: unknown) =>
          v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined;
        const e = of(r.expected);
        if (e === undefined || !same(e, (doc.entries[field] as ReportEntry | undefined)?.requested)) continue;
        const a = of(r.actual);
        const status = COMPARED.has(r.status) ? (same(e, a) ? 'match' : 'mismatch') : r.status;
        part = { path: `${r.path}.${key}`, status, expected: e, actual: a ?? null };
      }
      groups.set(field, [...(groups.get(field) ?? []), part]);
    }
  }

  const sessionRecord = doc.evidence.find((r) => r.id.startsWith('ev_session_'));
  const engineConfig = sessionRecord?.engineConfig ?? {
    browser: doc.engine.browser.name,
    version: doc.engine.browser.version,
    ...(doc.engine.browser.product === undefined ? {} : { product: doc.engine.browser.product }),
  };
  let n = firstId;
  for (const field of [...groups.keys()].sort()) {
    const parts = groups.get(field) as Part[];
    const e = doc.entries[field] as ReportEntry;
    const compared = parts.filter((p) => COMPARED.has(p.status));
    const hard = compared.filter((p) => p.status !== 'match');
    const unverified = parts.filter((p) => !COMPARED.has(p.status));
    const effect: CaptureEntryEffect = {
      field,
      fields: parts.length,
      matched: compared.length - hard.length,
      unverified: unverified.length,
      from: e.status,
      to: e.status,
    };
    summary.entries.push(effect);
    if (compared.length === 0) {
      // nothing observed for this entry: no evidence, the status stays
      continue;
    }
    const single = parts.length === 1 ? compared[0] : undefined;
    const record: EvidenceRecord = {
      id: `ev_capture_${n++}`,
      kind: 'probe',
      subject: field,
      profile: doc.profile.id,
      profileHash: doc.profile.hash,
      engineConfig,
      realms: ['window'],
      expected: single ? single.expected : Object.fromEntries(compared.map((p) => [p.path, p.expected])),
      observed: single ? single.actual : Object.fromEntries(compared.map((p) => [p.path, p.actual])),
      match: hard.length === 0,
      ...(summary.capturedAt ? { at: summary.capturedAt } : {}),
    };
    doc.evidence.push(record);
    summary.evidence.push(record.id);
    effect.evidence = record.id;
    e.verifiedBy = [...new Set([...(e.verifiedBy ?? []), 'probe' as const])];
    e.evidence = [...(e.evidence ?? []), record.id];
    e.realms = [...new Set([...(e.realms ?? []), 'window'])];
    if (single) e.observed = single.actual;

    const unverifiedOnly = e.status === 'approximate' && e.reason?.code === 'no-evidence';
    const lowerable = e.status === 'exact' || unverifiedOnly;
    if (hard.length) {
      e.deviation = `GPU capture ${capture.captureId}: ${hard.length} of ${parts.length} field(s) differ (${hard
        .slice(0, 4)
        .map((p) => `${p.path} ${p.status}: expected ${short(p.expected)}, observed ${short(p.actual)}`)
        .join('; ')}${hard.length > 4 ? '; ...' : ''})`;
      if (lowerable) {
        const hostLimited = hard.every((p) => p.status === 'lower' && p.hostLimit?.confirmed === true);
        setStatus(e, 'approximate', {
          code: hostLimited ? 'host-limited' : 'readback-mismatch',
          detail: `@devicelab/validate GPU compare of capture ${capture.captureId}: ${effect.matched} of ${parts.length} field(s) match`,
        });
      }
    } else if (unverified.length === 0) {
      if (e.expected === 'exact' && unverifiedOnly) setStatus(e, 'exact');
    } else if (unverifiedOnly) {
      setStatus(e, 'approximate', {
        code: 'no-evidence',
        detail: `GPU capture ${capture.captureId} matched ${compared.length} of ${parts.length} field(s); not captured or not comparable: ${unverified
          .slice(0, 6)
          .map((p) => p.path)
          .join(', ')}${unverified.length > 6 ? ', ...' : ''}`,
      });
    }
    effect.to = e.status;
  }
  doc.summary = countStatuses(doc.entries);
  doc.captures = [...(doc.captures ?? []), summary];
  doc.notes.push(
    `GPU capture ${capture.captureId}: @devicelab/validate verdict ${c.verdict}; ${summary.evidence.length} evidence record(s) (kind probe) cite the compared fields; an entry is exact only when every profile field it covers matched`,
  );
  return summary;
}
