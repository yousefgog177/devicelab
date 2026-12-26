import { describe, expect, it } from 'vitest';
import {
  BidiClient,
  BidiProbeSandbox,
  CdpConnection,
  CdpProbeWorld,
  CdpTargetManager,
  DEVICELAB_WORLD,
  InitApplier,
  type PlannedCdpCommand,
  planInit,
  realmKind,
} from '../src/index.js';
import { FakeServer, type Received, targetInfo, until } from './fake.js';

const PLAN: PlannedCdpCommand[] = [
  {
    method: 'Page.addScriptToEvaluateOnNewDocument',
    params: { source: '/* probe */', worldName: DEVICELAB_WORLD },
    target: 'page',
    fields: ['init'],
    phase: 'launch',
  },
  {
    method: 'Emulation.setDeviceMetricsOverride',
    params: { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true },
    target: 'page',
    fields: ['display.width'],
    phase: 'launch',
  },
  {
    method: 'Emulation.setUserAgentOverride',
    params: { userAgent: 'UA' },
    target: 'page',
    fields: ['userAgent'],
    phase: 'launch',
  },
  {
    method: 'Emulation.setTimezoneOverride',
    params: { timezoneId: 'Europe/Berlin' },
    target: 'page',
    fields: ['timezone'],
    phase: 'launch',
  },
  { method: 'Input.dispatchTouchEvent', params: {}, target: 'page', fields: ['touch'], phase: 'runtime' },
  {
    method: 'Browser.setDownloadBehavior',
    params: { behavior: 'deny' },
    target: 'browser',
    fields: ['downloads'],
    phase: 'launch',
  },
];

const TARGETS: Array<[string, string]> = [
  ['S-page', 'page'],
  ['S-frame', 'iframe'],
  ['S-worker', 'worker'],
  ['S-shared', 'shared_worker'],
  ['S-service', 'service_worker'],
];

async function attachAll(applier: InitApplier) {
  const server = new FakeServer('cdp');
  const connection = await CdpConnection.connect(server.factory, { commandTimeoutMs: 500, reconnect: false });
  const manager = new CdpTargetManager(connection, { apply: applier.apply });
  const ready = new Set<string>();
  manager.on('target-ready', (t) => ready.add(t.id));
  await manager.start();
  for (const [sessionId, type] of TARGETS) {
    server.event('Target.attachedToTarget', {
      sessionId,
      targetInfo: targetInfo(type, type),
      waitingForDebugger: true,
    });
  }
  await until(() => ready.size === TARGETS.length);
  return { server, connection };
}

const sessionLog = (log: Received[], sessionId: string) =>
  log.filter((m) => m.sessionId === sessionId && m.method !== 'Target.setAutoAttach').map((m) => m.method);

describe('planInit', () => {
  it('orders overrides before init scripts, drops runtime commands and splits browser commands', () => {
    const plan = planInit(PLAN);
    expect(plan.browser.map((c) => c.method)).toEqual(['Browser.setDownloadBehavior']);
    expect(plan.forTarget('page').send.map((c) => c.method)).toEqual([
      'Emulation.setDeviceMetricsOverride',
      'Emulation.setUserAgentOverride',
      'Emulation.setTimezoneOverride',
      'Page.addScriptToEvaluateOnNewDocument',
    ]);
    const worker = plan.forTarget('service_worker');
    expect(worker.send.map((c) => c.method)).not.toContain('Page.addScriptToEvaluateOnNewDocument');
    expect(worker.skipped.map((c) => c.method)).toEqual(['Page.addScriptToEvaluateOnNewDocument']);
    expect(planInit(PLAN).forTarget('auction_worklet').send).toEqual([]);
    expect(realmKind('iframe')).toBe('iframe');
  });

  it('sends a command only to the realm kinds it names', () => {
    const plan = planInit([
      {
        method: 'Page.addScriptToEvaluateOnNewDocument',
        params: { source: '1' },
        target: 'page',
        realms: ['page', 'iframe'],
      },
      { method: 'Runtime.evaluate', params: { expression: '1' }, target: 'page', realms: ['worker'] },
    ]);
    expect(plan.forTarget('page').send.map((c) => c.method)).toEqual(['Page.addScriptToEvaluateOnNewDocument']);
    expect(plan.forTarget('page').skipped.map((c) => c.method)).toEqual(['Runtime.evaluate']);
    expect(plan.forTarget('iframe').send.map((c) => c.method)).toEqual(['Page.addScriptToEvaluateOnNewDocument']);
    expect(plan.forTarget('worker').send.map((c) => c.method)).toEqual(['Runtime.evaluate']);
    expect(plan.forTarget('service_worker').send.map((c) => c.method)).toEqual(['Runtime.evaluate']);
  });

  it('lists the planned methods the negotiated version lacks', () => {
    const available = new Set(PLAN.map((c) => c.method).filter((m) => m !== 'Emulation.setTimezoneOverride'));
    expect(planInit(PLAN, { available }).unsupported).toEqual(['Emulation.setTimezoneOverride']);
  });
});

describe('InitApplier', () => {
  it('sends every planned command before Runtime.runIfWaitingForDebugger for every target type', async () => {
    const applier = new InitApplier(planInit(PLAN));
    const { server } = await attachAll(applier);
    for (const [sessionId, type] of TARGETS) {
      const methods = sessionLog(server.log, sessionId);
      const expected = planInit(PLAN)
        .forTarget(type)
        .send.map((c) => c.method);
      expect(methods.at(-1)).toBe('Runtime.runIfWaitingForDebugger');
      expect(methods.slice(0, -1)).toEqual(expected);
      expect(expected.length).toBeGreaterThan(0);
    }
    expect(applier.forTarget('page').every((r) => r.status === 'ok')).toBe(true);
    expect(applier.forTarget('worker').find((r) => r.method === 'Page.addScriptToEvaluateOnNewDocument')).toMatchObject(
      {
        status: 'not-applicable',
      },
    );
  });

  it('records unsupported commands and errors instead of throwing, and still resumes', async () => {
    const available = new Set(PLAN.map((c) => c.method).filter((m) => m !== 'Emulation.setTimezoneOverride'));
    const applier = new InitApplier(planInit(PLAN, { available }));
    const server = new FakeServer('cdp');
    server.on('Emulation.setUserAgentOverride', (message) => {
      if (message.sessionId === 'S-worker') throw new Error("'Emulation.setUserAgentOverride' wasn't found");
      return {};
    });
    server.on('Emulation.setDeviceMetricsOverride', (message) => {
      if (message.sessionId === 'S-page') throw new Error('Invalid parameters');
      return {};
    });
    const connection = await CdpConnection.connect(server.factory, { commandTimeoutMs: 500, reconnect: false });
    const manager = new CdpTargetManager(connection, { apply: applier.apply });
    const errors: unknown[] = [];
    manager.on('apply-error', (e) => errors.push(e));
    const ready = new Set<string>();
    manager.on('target-ready', (t) => ready.add(t.id));
    await manager.start();
    server.event('Target.attachedToTarget', {
      sessionId: 'S-page',
      targetInfo: targetInfo('page', 'page'),
      waitingForDebugger: true,
    });
    server.event('Target.attachedToTarget', {
      sessionId: 'S-worker',
      targetInfo: targetInfo('worker', 'worker'),
      waitingForDebugger: true,
    });
    await until(() => ready.size === 2);

    expect(errors).toEqual([]);
    expect(server.methods('S-page')).not.toContain('Emulation.setTimezoneOverride');
    expect(applier.forTarget('page')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'Emulation.setTimezoneOverride',
          status: 'unsupported',
          fields: ['timezone'],
        }),
        expect.objectContaining({ method: 'Emulation.setDeviceMetricsOverride', status: 'error' }),
        expect.objectContaining({ method: 'Emulation.setUserAgentOverride', status: 'ok' }),
      ]),
    );
    expect(applier.forTarget('worker')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'Emulation.setUserAgentOverride', status: 'unsupported' }),
      ]),
    );
    expect(server.methods('S-page').at(-1)).toBe('Runtime.runIfWaitingForDebugger');
    expect(server.methods('S-worker').at(-1)).toBe('Runtime.runIfWaitingForDebugger');

    const browserResults = await applier.applyBrowser(connection.root);
    expect(browserResults).toEqual([expect.objectContaining({ targetId: 'browser', status: 'ok' })]);
    expect(server.methods(null)).toContain('Browser.setDownloadBehavior');
  });
});

describe('probe worlds', () => {
  it('CDP: evaluates probes in the isolated world context, reusing it until contexts are cleared', async () => {
    const server = new FakeServer('cdp');
    let next = 40;
    server.on('Page.createIsolatedWorld', () => ({ executionContextId: ++next }));
    server.on('Runtime.evaluate', (message) => ({
      result: { type: 'number', value: message.params.contextId === next ? 412 : -1 },
    }));
    const connection = await CdpConnection.connect(server.factory, { commandTimeoutMs: 500, reconnect: false });
    server.event('Target.attachedToTarget', {
      sessionId: 'S1',
      targetInfo: targetInfo('P1', 'page'),
      waitingForDebugger: false,
    });
    await until(() => connection.session('S1') !== undefined);
    const session = connection.session('S1');
    if (!session) throw new Error('no session');
    const world = new CdpProbeWorld(session);

    expect(await world.evaluate('P1', 'screen.width')).toEqual({ ok: true, value: 412 });
    expect(await world.evaluate('P1', 'screen.height')).toEqual({ ok: true, value: 412 });
    const creates = server.log.filter((m) => m.method === 'Page.createIsolatedWorld');
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({ sessionId: 'S1', params: { frameId: 'P1', worldName: '__devicelab' } });
    const evals = server.log.filter((m) => m.method === 'Runtime.evaluate');
    expect(evals.every((m) => m.params.contextId === 41 && m.params.returnByValue === true)).toBe(true);

    server.event('Runtime.executionContextsCleared', {}, 'S1');
    await new Promise((r) => setTimeout(r, 5));
    expect(await world.evaluate('P1', 'screen.width')).toEqual({ ok: true, value: 412 });
    expect(server.log.filter((m) => m.method === 'Runtime.evaluate').at(-1)?.params.contextId).toBe(42);

    server.on('Runtime.evaluate', () => ({
      result: { type: 'object' },
      exceptionDetails: { text: 'Uncaught ReferenceError' },
    }));
    expect(await world.evaluate('P1', 'nope')).toEqual({ ok: false, error: 'Uncaught ReferenceError' });
  });

  it('CDP: enables Runtime once per session and re-creates the world after a navigation', async () => {
    const server = new FakeServer('cdp');
    let next = 40;
    let live = 0;
    server.on('Page.createIsolatedWorld', () => {
      live = ++next;
      return { executionContextId: live };
    });
    server.on('Runtime.evaluate', (message) => {
      if (message.params.contextId !== live) throw new Error('Cannot find context with specified id');
      return { result: { type: 'number', value: 412 } };
    });
    const connection = await CdpConnection.connect(server.factory, { commandTimeoutMs: 500, reconnect: false });
    server.event('Target.attachedToTarget', {
      sessionId: 'S1',
      targetInfo: targetInfo('P1', 'page'),
      waitingForDebugger: false,
    });
    await until(() => connection.session('S1') !== undefined);
    const session = connection.session('S1');
    if (!session) throw new Error('no session');
    const world = new CdpProbeWorld(session);
    const second = new CdpProbeWorld(session, '__other');

    expect(await world.evaluate('P1', 'screen.width')).toEqual({ ok: true, value: 412 });
    expect(await second.evaluate('P1', 'screen.width')).toEqual({ ok: true, value: 412 });
    const methods = server.methods('S1');
    expect(methods.filter((m) => m === 'Runtime.enable')).toHaveLength(1);
    expect(methods.indexOf('Runtime.enable')).toBeLessThan(methods.indexOf('Page.createIsolatedWorld'));

    // Simulated navigation without any Runtime events: the old context id is now stale.
    live = -1;
    expect(await world.evaluate('P1', 'screen.width')).toEqual({ ok: true, value: 412 });
    const creates = server.log.filter(
      (m) => m.method === 'Page.createIsolatedWorld' && m.params.worldName === '__devicelab',
    );
    expect(creates).toHaveLength(2);
    expect(server.log.filter((m) => m.method === 'Runtime.evaluate').at(-1)?.params.contextId).toBe(live);

    // Only one retry: a context that stays unknown surfaces the error.
    server.on('Runtime.evaluate', () => {
      throw new Error('Cannot find context with specified id');
    });
    await expect(world.evaluate('P1', 'screen.width')).rejects.toThrow(/Cannot find context/);
  });

  it('BiDi: calls probe functions in the __devicelab sandbox and returns plain values', async () => {
    const server = new FakeServer('bidi');
    server.on('session.new', () => ({
      sessionId: 's',
      capabilities: { browserName: 'firefox', browserVersion: '135.0' },
    }));
    server.on('script.callFunction', (message) => {
      const target = message.params.target as { sandbox?: string };
      if (target.sandbox !== '__devicelab') return { type: 'exception', exceptionDetails: { text: 'main world' } };
      return {
        type: 'success',
        realm: 'r1',
        result: {
          type: 'object',
          value: [
            ['width', { type: 'number', value: 412 }],
            ['touch', { type: 'boolean', value: true }],
            ['langs', { type: 'array', value: [{ type: 'string', value: 'de-DE' }] }],
          ],
        },
      };
    });
    const client = await BidiClient.connect(server.factory, { commandTimeoutMs: 500, reconnect: false });
    const sandbox = new BidiProbeSandbox(client);
    const result = await sandbox.evaluate('ctx-1', '(k) => ({ width: screen.width })', ['width']);
    expect(result).toEqual({ ok: true, value: { width: 412, touch: true, langs: ['de-DE'] } });
    const call = server.log.find((m) => m.method === 'script.callFunction');
    expect(call?.params).toMatchObject({
      target: { context: 'ctx-1', sandbox: '__devicelab' },
      awaitPromise: true,
      resultOwnership: 'none',
      arguments: [{ type: 'string', value: 'width' }],
    });

    server.on('script.callFunction', () => ({ type: 'exception', exceptionDetails: { text: 'TypeError: x' } }));
    expect(await sandbox.evaluate('ctx-1', '() => x()')).toEqual({ ok: false, error: 'TypeError: x' });
  });
});
