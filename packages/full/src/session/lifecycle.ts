/**
 * Session lifecycle skeleton (plans/04 §13):
 *   1. resolve and validate (the caller passes a plan from planLaunch);
 *   2. acquire (the caller passes the verified executable from the cache manager or detection);
 *   3. write launch-time configuration (preferences, Local State, policies);
 *   4. launch, attach over CDP, apply protocol-level overrides to every page target;
 *   5. read values back (self-check subset);
 *   6. hand control to the test;
 *   7. tear down: close the browser, kill it if it does not exit, remove the session root, finish the report.
 *
 * Process spawning, the CDP transport, the policy writer and delegated packages are injected. The protocol layer is
 * @devicelab/instrumentation: `CdpConnection` (flat sessions), `CdpTargetManager` (recursive auto-attach, apply before
 * `Runtime.runIfWaitingForDebugger`), `planInit` + `InitApplier` (the plan's launch commands for every page, iframe
 * and worker, one result per command and target) and `CdpProbeWorld` (read-back in the `__devicelab` world).
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CdpProbeWorld,
  CdpTargetManager,
  InitApplier,
  type InitCommandResult,
  CdpConnection as InstrumentedConnection,
  planInit,
  realmKind,
  type TrackedTarget,
} from '@devicelab/instrumentation';
import type { Basis, EvidenceRecord } from '@devicelab/schema';
import {
  type CdpClient,
  type CdpTransport,
  PipeTransport,
  parseDevToolsUrl,
  WebSocketTransport,
} from '../cdp/connection.js';
import { DeviceLabError } from '../errors.js';
import { createKeyboard, findKeyboardLayout, type SessionKeyboard } from '../input/keyboard.js';
import { BRAVE_NOTES, BRAVE_TOKEN_SOURCES, readsBackOnSiteOrigin } from '../plan/brave.js';
import { USER_DATA_DIR_PLACEHOLDER } from '../plan/index.js';
import { type AppliedReport, entriesFromPlan, type ReportEntry, setStatus, summarise } from '../report.js';
import type { LaunchPlan } from '../types.js';
import { type PolicyWriter, sessionFilePolicyWriter, type WrittenConfig, writeLaunchConfig } from './config-writer.js';
import { applyGpuReadback, type GpuReadback, readGpuValues } from './gpu-readback.js';
import { applyKeyboardReadback, type KeyboardReadback, readKeyboardLayout } from './keyboard-readback.js';
import {
  applyNetworkChecks,
  type NetworkCheckOptions,
  type NetworkCheckResult,
  type NetworkCheckTarget,
  type NetworkFieldCheck,
  networkChecks,
  networkConfigFromPlan,
  observeNavigation,
} from './network-check.js';
import {
  compareDeviceProbe,
  compareProbe,
  compareSiteProbe,
  type DeviceProbeSpec,
  type DeviceProbeValues,
  deviceProbeSpec,
  devicesExpression,
  PROBE_EXPRESSION,
  PROBE_ORIGIN,
  PROBE_PAGE,
  type ProbeCheck,
  type ProbeValues,
  permissionsExpression,
  readBackInWorld,
} from './probe.js';
import { type BrowserLauncher, type BrowserProcess, nodeLauncher, type ResourceContainer } from './process.js';
import { adaptTransport, mapped, SessionCdpClient } from './protocol.js';

export interface SessionOptions {
  executablePath: string;
  launcher?: BrowserLauncher;
  /** Parent directory for the session root; defaults to the OS temp directory. */
  sessionsDir?: string;
  policyWriter?: PolicyWriter;
  container?: ResourceContainer;
  /** Packages present in this session that apply delegated entries (`@devicelab/perf`, `@devicelab/grid`, ...). */
  delegates?: string[];
  /** Overrides how the CDP transport is obtained from the process. */
  connect?: (proc: BrowserProcess, transport: 'pipe' | 'websocket') => Promise<CdpTransport>;
  /** Read values back after applying (default true). */
  probe?: boolean;
  /** Basis of a profile field (ADR 0010 section 5), e.g. @devicelab/profiles `basisAt` on the resolved profile. */
  basisOf?: (field: string) => Basis | undefined;
  keepSessionRoot?: boolean;
  timeoutMs?: number;
  now?: () => Date;
}

/** The @devicelab/instrumentation objects behind a session. */
export interface SessionInstrumentation {
  readonly connection: InstrumentedConnection;
  readonly targets: CdpTargetManager;
  readonly init: InitApplier;
}

export interface FullSession {
  readonly id: string;
  readonly plan: LaunchPlan;
  readonly sessionRoot: string;
  /** Flat-session CDP client over the instrumentation connection (same call shape as full's `CdpConnection`). */
  readonly cdp: CdpClient;
  readonly instrumentation: SessionInstrumentation;
  readonly config: WrittenConfig;
  /** Page target sessions the overrides were applied to. */
  readonly pageSessions: ReadonlySet<string>;
  /** Init results so far: one per launch command and target (pages, iframes, workers opened later included). */
  readonly initResults: readonly InitCommandResult[];
  readonly probe: ProbeCheck[];
  report(): AppliedReport;
  /** Opens a page; overrides are applied before it runs (auto-attach with waitForDebuggerOnStart). */
  newPage(url?: string): Promise<{ targetId: string; sessionId: string }>;
  /**
   * Network read-back (network-check.ts): navigates a new page of the session to each target (servers whose TLS and
   * ALPN configuration the caller knows, such as network lab servers), compares what the browser reports with what
   * the profile's network settings predict, and records the discriminating checks as `netlab` evidence in the report.
   */
  verifyNetwork(targets: readonly NetworkCheckTarget[], options?: NetworkCheckOptions): Promise<NetworkCheckResult>;
  /**
   * Keyboard input to a page (`sessionId` from `newPage`), as a keyboard of the profile's layout produces it
   * (input/keyboard.ts): `Input.dispatchKeyEvent` with the layout's `key`, `code` and `keyCode`. Throws when the
   * plan has no layout tables (`plan.keyboard`).
   */
  keyboard(sessionId: string): SessionKeyboard;
  close(): Promise<AppliedReport>;
}

async function defaultConnect(
  proc: BrowserProcess,
  transport: 'pipe' | 'websocket',
  timeoutMs: number,
): Promise<CdpTransport> {
  if (transport === 'pipe') {
    if (!proc.pipe) throw new DeviceLabError('EB_BROWSER_LAUNCH', 'browser process has no debugging pipe');
    return new PipeTransport(proc.pipe.toBrowser, proc.pipe.fromBrowser);
  }
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new DeviceLabError('EB_TIMEOUT', `no DevTools URL on stderr within ${timeoutMs} ms`)),
      timeoutMs,
    );
    proc.onStderrLine((line) => {
      const u = parseDevToolsUrl(line);
      if (u) {
        clearTimeout(timer);
        resolve(u);
      }
    });
  });
  return WebSocketTransport.connect(url, timeoutMs);
}

export async function startSession(plan: LaunchPlan, opts: SessionOptions): Promise<FullSession> {
  if (plan.browser.family !== 'chromium') {
    throw new DeviceLabError(
      'EB_ENGINE_UNAVAILABLE',
      `sessions for ${plan.browser.name} are not implemented yet; planLaunch plans them (user.js, policies.json, BiDi)`,
    );
  }
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const transport = plan.args.includes('--remote-debugging-pipe') ? 'pipe' : 'websocket';
  // A container that starts the browser inside itself (a Windows job) does so unless a launcher was given.
  const launcher = opts.launcher ?? opts.container?.launcher ?? nodeLauncher;
  const delegates = new Set(opts.delegates ?? []);

  // 3. Launch-time files
  const parent = opts.sessionsDir ?? os.tmpdir();
  await mkdir(parent, { recursive: true });
  const sessionRoot = await mkdtemp(path.join(parent, 'devicelab-session-'));
  const id = path.basename(sessionRoot).replace('devicelab-session-', '');
  const policyWriter = opts.policyWriter ?? sessionFilePolicyWriter;
  let proc: BrowserProcess | undefined;
  let cdp: InstrumentedConnection | undefined;

  const cleanupOnError = async () => {
    cdp?.close();
    proc?.kill();
    await opts.container?.dispose().catch(() => undefined);
    await policyWriter.cleanup?.().catch(() => undefined);
    if (!opts.keepSessionRoot) await rm(sessionRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    const config = await writeLaunchConfig(plan, sessionRoot, policyWriter);
    const args = plan.args.map((a) =>
      a === `--user-data-dir=${USER_DATA_DIR_PLACEHOLDER}` ? `--user-data-dir=${config.userDataDir}` : a,
    );

    // 4. Launch and attach
    proc = await launcher.launch({ executable: opts.executablePath, args, transport });
    if (opts.container && proc.pid !== undefined) await opts.container.assign(proc.pid);
    const t = await (opts.connect ? opts.connect(proc, transport) : defaultConnect(proc, transport, timeoutMs));
    const client = new SessionCdpClient(timeoutMs);
    const conn = await InstrumentedConnection.connect(async () => adaptTransport(t, client.tap), {
      commandTimeoutMs: timeoutMs,
      navigationTimeoutMs: Math.max(timeoutMs, 60_000),
    });
    client.attach(conn);
    cdp = conn;

    const version = await mapped(conn.send('Browser.getVersion'));

    // Launch commands: browser-target ones once, per-target ones in the target manager's apply hook, so every page,
    // iframe and worker gets them while paused, before its first script.
    const init = new InitApplier(planInit(plan.cdp));
    await init.applyBrowser(conn.root);
    const targets = new CdpTargetManager(conn, { apply: init.apply });
    const pageSessions = new Set<string>();
    const ready = new Map<string, TrackedTarget>();
    targets.on('target-ready', (target) => {
      ready.set(target.id, target);
      if (realmKind(target.type) === 'page' && target.sessionId) pageSessions.add(target.sessionId);
    });
    targets.on('target-closed', (target) => ready.delete(target.id));
    await mapped(targets.start());

    const whenReady = (targetId: string) =>
      new Promise<TrackedTarget>((resolve, reject) => {
        const known = ready.get(targetId);
        if (known) return resolve(known);
        const timer = setTimeout(() => {
          off();
          reject(new DeviceLabError('EB_TIMEOUT', `target ${targetId} was not attached within ${timeoutMs} ms`));
        }, timeoutMs);
        const off = targets.on('target-ready', (target) => {
          if (target.id !== targetId) return;
          clearTimeout(timer);
          off();
          resolve(target);
        });
      });

    const newPage = async (url = 'about:blank') => {
      const { targetId } = await mapped(conn.send('Target.createTarget', { url: 'about:blank' }));
      const target = await whenReady(targetId);
      const session = targets.sessionFor(target);
      if (!session?.sessionId) throw new DeviceLabError('EB_PROTOCOL', `target ${targetId} has no session`);
      if (url !== 'about:blank') await mapped(session.send('Page.navigate', { url }));
      return { targetId, sessionId: session.sessionId };
    };

    // 5. Self-check on a fresh page
    let probe: ProbeCheck[] = [];
    let siteProbe: ProbeCheck[] = [];
    let deviceProbeWarning: string | undefined;
    let siteProbeWarning: string | undefined;
    let gpuReadback: GpuReadback | undefined;
    let keyboardReadback: KeyboardReadback | undefined;
    if (opts.probe ?? true) {
      const page = await newPage();
      const session = conn.session(page.sessionId);
      if (!session) throw new DeviceLabError('EB_PROTOCOL', `probe page ${page.targetId} detached`);
      // A page target's main frame id is its target id.
      const world = new CdpProbeWorld(session);
      probe = compareProbe(plan, await readBackInWorld(world, page.targetId));
      // Brave changes some values for http(s) pages only (farbling): read them again where sites read them.
      if (readsBackOnSiteOrigin(plan)) {
        try {
          const values = await readOnProbeOrigin(session, world, page.targetId, timeoutMs);
          siteProbe = compareSiteProbe(plan, values);
        } catch (e) {
          siteProbeWarning = `read-back on the https probe origin failed: ${(e as Error).message}`;
        } finally {
          await session.send('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
        }
      }
      // Devices, permissions and settings need a secure origin: the same page on devicelab's probe origin.
      const spec = deviceProbeSpec(plan);
      if (spec) {
        try {
          const values = await readDevices(conn, session, world, page.targetId, spec, timeoutMs);
          probe.push(...compareDeviceProbe(plan, values));
        } catch (e) {
          deviceProbeWarning = `device read-back on the probe origin failed: ${(e as Error).message}`;
        }
      }
      // The GPU values script (identity tier; native tier: video answers only): what the page reads, against the
      // browser's own values (gpu-readback.ts).
      // Read on devicelab's https probe origin: a new document (the script runs before any page script there) in a
      // secure context, so WebGPU is exposed as on a site.
      if (plan.gpu.overlay && plan.gpu.overlay.readback.length > 0) {
        try {
          await openProbeOrigin(session);
          await probeOriginEvaluator(
            world,
            page.targetId,
            timeoutMs,
          )('/*devicelab:origin*/({ origin: location.origin })');
          gpuReadback = await readGpuValues(session, world, page.targetId, plan.gpu.overlay);
        } catch (e) {
          gpuReadback = { warnings: [`GPU read-back on the probe origin failed: ${(e as Error).message}`] };
        } finally {
          await session.send('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
        }
      }
      // The keyboard layout map script: what the page reads, against the browser's own map (keyboard-readback.ts).
      if (plan.keyboard) {
        try {
          await openProbeOrigin(session);
          await probeOriginEvaluator(
            world,
            page.targetId,
            timeoutMs,
          )('/*devicelab:origin*/({ origin: location.origin })');
          keyboardReadback = await readKeyboardLayout(session, world, page.targetId);
        } catch (e) {
          keyboardReadback = { warnings: [`keyboard read-back on the probe origin failed: ${(e as Error).message}`] };
        } finally {
          await session.send('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
        }
      }
    }

    // Report (ADR 0010): every read-back becomes a session evidence record; `exact` only with a matching one.
    const entries = entriesFromPlan(plan, opts.basisOf ? { basisOf: opts.basisOf } : {});
    const evidence: EvidenceRecord[] = [];
    const engineConfig = {
      browser: plan.browser.name,
      version: plan.browser.version,
      product: version.product,
      executable: opts.executablePath,
    };
    const record = (
      subject: string,
      realm: string,
      expected: unknown,
      observed: unknown,
      match: boolean,
      kind: EvidenceRecord['kind'] = 'probe',
    ) => {
      const r: EvidenceRecord = {
        id: `ev_session_${evidence.length + 1}`,
        kind,
        subject,
        engineConfig,
        realms: [realm],
        expected,
        observed,
        match,
        at: now().toISOString(),
      };
      evidence.push(r);
      return r;
    };
    const cite = (e: ReportEntry, r: EvidenceRecord) => {
      e.verifiedBy = ['probe'];
      e.evidence = [...(e.evidence ?? []), r.id];
      e.realms = [...new Set([...(e.realms ?? []), ...r.realms])];
    };
    const verify = (
      e: ReportEntry,
      r: EvidenceRecord,
      deviation: () => string,
      mismatch: 'readback-mismatch' | 'version-mismatch',
    ) => {
      e.observed = r.observed;
      cite(e, r);
      if (!r.match) {
        e.deviation = deviation();
        setStatus(e, 'approximate', { code: mismatch });
      } else if (e.expected === 'exact') setStatus(e, 'exact');
      // A matching read-back of a `reported` entry is evidence that the overlay works; the status stays (ADR 0010).
    };
    const versionEntry = entries['browser.version'];
    if (versionEntry && plan.browser.name === 'brave') {
      // Brave's product token carries its Chromium version (`Chrome/159.0.8154.113`), not Brave's own version: the
      // Chromium major is checked; Brave's version is the executable's, which the plan may know (`runningVersion`).
      const observedMajor = Number(/\/(\d+)\./.exec(version.product)?.[1]);
      const r = record(
        'browser.version',
        'browser',
        `Chromium ${plan.browser.chromiumMajor}`,
        version.product,
        observedMajor === plan.browser.chromiumMajor,
      );
      cite(versionEntry, r);
      versionEntry.observed = version.product;
      const running = plan.browser.runningVersion;
      if (!r.match) {
        versionEntry.deviation = `running ${version.product}, plan pinned Brave ${plan.browser.version} on Chromium ${plan.browser.chromiumMajor}`;
        setStatus(versionEntry, 'approximate', { code: 'version-mismatch' });
      } else if (running !== undefined && running !== plan.browser.version) {
        setStatus(versionEntry, 'approximate', {
          code: 'version-mismatch',
          detail: `the executable is Brave ${running}, plan pinned ${plan.browser.version}; Browser.getVersion reports the Chromium build ${version.product} (major ${plan.browser.chromiumMajor} as planned)`,
        });
      } else {
        setStatus(versionEntry, 'approximate', {
          code: 'no-evidence',
          detail: `Browser.getVersion reports the Chromium build ${version.product} (major ${plan.browser.chromiumMajor} as planned), not Brave's own version${running === undefined ? ', and the executable version was not read' : ''}`,
        });
      }
    } else if (versionEntry) {
      // Brave's product token carries its Chromium version, not the Brave version: nothing to compare.
      const observedVersion = version.product.split('/')[1];
      const r = record(
        'browser.version',
        'browser',
        plan.browser.version,
        version.product,
        observedVersion === plan.browser.version,
      );
      verify(
        versionEntry,
        r,
        () => `running ${version.product}, plan pinned ${plan.browser.version}`,
        'version-mismatch',
      );
    }
    for (const c of probe) {
      const e = entries[c.field];
      if (!e) continue;
      const r = record(c.field, c.realm, c.expected, c.observed, c.match);
      verify(
        e,
        r,
        () => `read back ${JSON.stringify(c.observed)}, expected ${JSON.stringify(c.expected)}`,
        'readback-mismatch',
      );
    }
    // What sites see (Brave): a value that matched on about:blank but differs on the https origin was changed by the
    // browser, not by devicelab (ADR 0010 `browser-modified`); a planned browser-modified entry keeps its reason.
    const blankMatch = new Map(probe.map((c) => [c.field, c.match]));
    for (const c of siteProbe) {
      const e = entries[c.field];
      if (!e) continue;
      const r = record(c.field, c.realm, c.expected, c.observed, c.match);
      if (!blankMatch.has(c.field)) {
        verify(
          e,
          r,
          () => `read back ${JSON.stringify(c.observed)} on ${PROBE_ORIGIN}, expected ${JSON.stringify(c.expected)}`,
          'readback-mismatch',
        );
        continue;
      }
      cite(e, r);
      if (c.match || blankMatch.get(c.field) === false) continue;
      e.observed = c.observed;
      e.deviation = `on http(s) pages the browser reports ${JSON.stringify(c.observed)} (read back on ${PROBE_ORIGIN}); devicelab's value ${JSON.stringify(c.expected)} reads back unchanged on about:blank, where Brave does not farble`;
      const known = e.reason?.code === 'browser-modified' ? e.reason.detail : undefined;
      setStatus(e, 'approximate', {
        code: 'browser-modified',
        detail:
          known ??
          `Brave changes this value for http(s) pages (Shields fingerprinting protection standard; research does not record this path, it was observed by read-back: ${BRAVE_NOTES} "Gaps")`,
      });
      e.sources = [...new Set([...(e.sources ?? []), BRAVE_NOTES, ...BRAVE_TOKEN_SOURCES])];
    }
    if (plan.gpu.overlay && gpuReadback) applyGpuReadback(entries, plan.gpu.overlay, gpuReadback, record, cite);
    if (plan.keyboard && keyboardReadback)
      applyKeyboardReadback(entries, plan.keyboard, keyboardReadback, record, cite);
    applyInitResults(entries, init.results);
    if (config.policies && !config.policies.applied) {
      for (const p of plan.policies) {
        for (const f of p.fields) {
          const e = entries[f];
          if (e?.mechanismDetail.startsWith('policy:')) {
            setStatus(e, 'unsupported', {
              code: 'not-applied',
              detail: `policy not applied: ${config.policies.detail}`,
            });
          }
        }
      }
    }
    for (const e of Object.values(entries)) {
      if (e.delegatedTo && !delegates.has(e.delegatedTo) && e.status !== 'unsupported') {
        const planned = e.reason?.detail ?? e.note;
        setStatus(e, 'unsupported', {
          code: 'delegate-missing',
          detail: `${e.delegatedTo} is not part of this session${planned ? `; planned: ${planned}` : ''}`,
        });
      }
    }

    const report: AppliedReport = {
      schemaVersion: '1',
      session: { id, startedAt, host: plan.host },
      profile: { id: plan.profileId },
      engine: {
        kind: 'full',
        browser: {
          name: plan.browser.name,
          version: plan.browser.version,
          build: plan.browser.build ?? 'stock',
          product: version.product,
          source: plan.browser.source,
        },
        gpu: { tier: plan.gpu.tier },
      },
      entries,
      evidence,
      automation: {
        protocol: 'cdp',
        transport,
        launchSwitches: plan.switches.map((s) => ({ switch: `--${s.name}`, fields: s.fields })),
      },
      init: init.results,
      summary: summarise(entries),
      warnings: [
        ...plan.warnings,
        ...(siteProbeWarning ? [siteProbeWarning] : []),
        ...(deviceProbeWarning ? [deviceProbeWarning] : []),
        ...(gpuReadback?.warnings ?? []),
        ...(keyboardReadback?.warnings ?? []),
      ],
    };

    const verifyNetwork = async (
      targets: readonly NetworkCheckTarget[],
      options: NetworkCheckOptions = {},
    ): Promise<NetworkCheckResult> => {
      if (closed) throw new DeviceLabError('EB_BROWSER_LAUNCH', 'the session is closed');
      const networkConfig = networkConfigFromPlan(plan);
      const planned = new Set(plan.entries.map((e) => e.field));
      const navTimeout = options.timeoutMs ?? 15_000;
      const observations: NetworkCheckResult['observations'][number][] = [];
      const checks: NetworkFieldCheck[] = [];
      if (options.ignoreCertificateErrors) {
        await mapped(conn.send('Security.setIgnoreCertificateErrors', { ignore: true }));
      }
      try {
        for (const target of targets) {
          const page = await newPage();
          try {
            const observed = await observeNavigation(client, page.sessionId, target.url, navTimeout);
            observations.push({ target: target.label ?? target.url, observed });
            checks.push(...networkChecks(networkConfig, planned, target, observed));
          } finally {
            await conn.send('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined);
          }
        }
      } finally {
        if (options.ignoreCertificateErrors) {
          await conn.send('Security.setIgnoreCertificateErrors', { ignore: false }).catch(() => undefined);
        }
      }
      applyNetworkChecks(entries, checks, (subject, realm, expected, observed, match) =>
        record(subject, realm, expected, observed, match, 'netlab'),
      );
      report.summary = summarise(entries);
      return { observations, checks };
    };

    // 6/7. Hand over; teardown on close
    let closed: Promise<AppliedReport> | undefined;
    const session: FullSession = {
      id,
      plan,
      sessionRoot,
      cdp: client,
      instrumentation: { connection: conn, targets, init },
      config,
      pageSessions,
      get initResults() {
        return init.results;
      },
      probe,
      report: () => report,
      newPage,
      verifyNetwork,
      keyboard: (sessionId) => {
        const layout = plan.keyboard ? findKeyboardLayout(plan.keyboard.layout) : undefined;
        if (!layout) {
          throw new DeviceLabError(
            'EB_COMPONENT_MISSING',
            `the plan has no keyboard layout tables (input.keyboardLayout ${JSON.stringify(plan.entries.find((e) => e.field === 'input.keyboardLayout')?.requested ?? null)}); the session keyboard needs one of the layouts in research/os/keyboard-layouts.json`,
          );
        }
        return createKeyboard(layout, (method, params) => client.send(method, params, sessionId));
      },
      close: () => {
        closed ??= (async () => {
          const p = proc as BrowserProcess;
          await conn.send('Browser.close').catch(() => undefined);
          report.init = [...init.results];
          const exited = await Promise.race([
            p.exited.then(() => true),
            new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs)),
          ]);
          if (!exited) p.kill();
          conn.close();
          await opts.container?.dispose().catch(() => undefined);
          await policyWriter.cleanup?.().catch(() => undefined);
          if (!opts.keepSessionRoot)
            await rm(sessionRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
          report.session.endedAt = now().toISOString();
          return report;
        })();
        return closed;
      },
    };
    return session;
  } catch (e) {
    await cleanupOnError();
    if (e instanceof DeviceLabError) throw e;
    throw new DeviceLabError('EB_BROWSER_LAUNCH', `session start failed: ${(e as Error).message}`, { cause: e });
  }
}

type ProbeSession = NonNullable<ReturnType<InstrumentedConnection['session']>>;

/**
 * The device read-back (probe.ts `PROBE_ORIGIN`): navigates the probe page to devicelab's probe origin, answered by
 * `Fetch` interception, reads the permission states, then grants geolocation (and camera and microphone, for the
 * device list) on that origin only and reads position, sensors, media devices and settings. The page goes back to
 * about:blank afterwards.
 */
/** Navigates the probe page to devicelab's probe origin, answered by `Fetch` interception (no network). */
async function openProbeOrigin(session: ProbeSession): Promise<void> {
  const body = Buffer.from(PROBE_PAGE).toString('base64');
  const off = session.on('Fetch.requestPaused', (event) => {
    const requestId = (event as { requestId: string }).requestId;
    session
      .send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
        body,
      })
      .catch(() => undefined);
  });
  try {
    await mapped(
      session.send('Fetch.enable', { patterns: [{ urlPattern: `${PROBE_ORIGIN}/*`, requestStage: 'Request' }] }),
    );
    await mapped(session.send('Page.navigate', { url: `${PROBE_ORIGIN}/` }));
  } finally {
    await session.send('Fetch.disable').catch(() => undefined);
    off();
  }
}

/** Evaluates `expression` (which returns `{ origin, ... }`) once the probe page is on the probe origin. */
function probeOriginEvaluator(world: CdpProbeWorld, frameId: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  return async <T extends { origin: string }>(expression: string): Promise<T> => {
    for (;;) {
      const r = await world
        .evaluate(frameId, expression)
        .catch((e: Error) => ({ ok: false as const, error: e.message }));
      if (r.ok && (r.value as T | undefined)?.origin === PROBE_ORIGIN) return r.value as T;
      if (Date.now() > deadline) {
        throw new DeviceLabError('EB_TIMEOUT', `probe page did not reach ${PROBE_ORIGIN}${r.ok ? '' : `: ${r.error}`}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
}

/** The window-realm read-back (probe.ts `PROBE_EXPRESSION`) on devicelab's https probe origin: what sites see. */
async function readOnProbeOrigin(
  session: ProbeSession,
  world: CdpProbeWorld,
  frameId: string,
  timeoutMs: number,
): Promise<ProbeValues> {
  await openProbeOrigin(session);
  const onProbeOrigin = probeOriginEvaluator(world, frameId, timeoutMs);
  const r = await onProbeOrigin<{ origin: string; values: ProbeValues }>(
    `/*devicelab:site*/(async () => ({ origin: location.origin, values: await ${PROBE_EXPRESSION} }))()`,
  );
  return r.values;
}

async function readDevices(
  conn: InstrumentedConnection,
  session: ProbeSession,
  world: CdpProbeWorld,
  frameId: string,
  spec: DeviceProbeSpec,
  timeoutMs: number,
): Promise<DeviceProbeValues> {
  await openProbeOrigin(session);
  const onProbeOrigin = probeOriginEvaluator(world, frameId, timeoutMs);
  try {
    const permissions = spec.permissions.length
      ? (await onProbeOrigin<DeviceProbeValues>(permissionsExpression(spec))).permissions
      : undefined;
    const grants = [...(spec.geolocation ? ['geolocation'] : []), ...(spec.media ? ['camera', 'microphone'] : [])];
    for (const name of grants) {
      await mapped(
        conn.send('Browser.setPermission', { permission: { name }, setting: 'granted', origin: PROBE_ORIGIN }),
      );
    }
    const values = await onProbeOrigin<DeviceProbeValues>(devicesExpression(spec));
    return permissions ? { ...values, permissions } : values;
  } finally {
    await session.send('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
  }
}

const PRIMARY = new Set(['page', 'iframe']);

/**
 * Feeds per-command init results into the report (ADR 0010). `ok` is not evidence by itself: an entry becomes `exact`
 * only through a matching read-back. On the browser target and on pages and iframes (the realms the plan promises),
 * a command the browser does not know makes the entry `unsupported`, and a failed command (or a partly unsupported
 * one) makes it `approximate`, both with reason `not-applied`. Workers and other targets that lack a command
 * (workers have no `Emulation` overrides for most values) are recorded in `report.init` and do not change the status.
 */
export function applyInitResults(entries: Record<string, ReportEntry>, results: readonly InitCommandResult[]): void {
  const byField = new Map<string, InitCommandResult[]>();
  for (const r of results) {
    if (r.status === 'not-applicable') continue;
    if (r.targetId !== 'browser' && !PRIMARY.has(realmKind(r.targetType))) continue;
    for (const f of r.fields) byField.set(f, [...(byField.get(f) ?? []), r]);
  }
  for (const [field, rs] of byField) {
    const e = entries[field];
    if (!e || e.status === 'unsupported') continue;
    const failed = rs.filter((r) => r.status !== 'ok');
    if (failed.length === 0) continue;
    const methods = [...new Set(failed.map((r) => r.method))].join(', ');
    const where = [...new Set(failed.map((r) => (r.targetId === 'browser' ? 'browser' : r.targetType)))].join(', ');
    const first = failed[0]?.detail;
    const detail = `${methods} ${failed.every((r) => r.status === 'unsupported') ? 'unsupported' : 'failed'} on ${where}${first ? `: ${first}` : ''}`;
    if (failed.length === rs.length && failed.every((r) => r.status === 'unsupported')) {
      setStatus(e, 'unsupported', { code: 'not-applied', detail });
    } else {
      setStatus(e, 'approximate', { code: 'not-applied', detail });
    }
  }
}
