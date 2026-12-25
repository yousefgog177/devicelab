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
import { USER_DATA_DIR_PLACEHOLDER } from '../plan/index.js';
import { type AppliedReport, entriesFromPlan, type ReportEntry, setStatus, summarise } from '../report.js';
import type { LaunchPlan } from '../types.js';
import { type PolicyWriter, sessionFilePolicyWriter, type WrittenConfig, writeLaunchConfig } from './config-writer.js';
import { compareProbe, type ProbeCheck, readBackInWorld } from './probe.js';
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
  const launcher = opts.launcher ?? nodeLauncher;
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
    if (!opts.keepSessionRoot) await rm(sessionRoot, { recursive: true, force: true });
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
    if (opts.probe ?? true) {
      const page = await newPage();
      const session = conn.session(page.sessionId);
      if (!session) throw new DeviceLabError('EB_PROTOCOL', `probe page ${page.targetId} detached`);
      // A page target's main frame id is its target id.
      probe = compareProbe(plan, await readBackInWorld(new CdpProbeWorld(session), page.targetId));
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
    const record = (subject: string, realm: string, expected: unknown, observed: unknown, match: boolean) => {
      const r: EvidenceRecord = {
        id: `ev_session_${evidence.length + 1}`,
        kind: 'probe',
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
    const verify = (
      e: ReportEntry,
      r: EvidenceRecord,
      deviation: () => string,
      mismatch: 'readback-mismatch' | 'version-mismatch',
    ) => {
      e.observed = r.observed;
      e.verifiedBy = ['probe'];
      e.evidence = [...(e.evidence ?? []), r.id];
      e.realms = [...new Set([...(e.realms ?? []), ...r.realms])];
      if (!r.match) {
        e.deviation = deviation();
        setStatus(e, 'approximate', { code: mismatch });
      } else if (e.expected === 'exact') setStatus(e, 'exact');
      // A matching read-back of a `reported` entry is evidence that the overlay works; the status stays (ADR 0010).
    };
    const versionEntry = entries['browser.version'];
    if (versionEntry && plan.browser.name !== 'brave') {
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
    } else if (versionEntry) versionEntry.observed = version.product;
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
          build: 'stock',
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
      warnings: [...plan.warnings],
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
          if (!opts.keepSessionRoot) await rm(sessionRoot, { recursive: true, force: true });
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
