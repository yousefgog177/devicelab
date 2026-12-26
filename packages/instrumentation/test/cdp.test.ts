import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  CdpConnection,
  CdpTargetManager,
  ConnectionClosedError,
  DEFAULT_TARGET_FILTER,
  PipeTransport,
  ProtocolError,
  ProtocolTimeoutError,
  type TrackedTarget,
} from '../src/index.js';
import { FakeServer, targetInfo, tick, until } from './fake.js';

async function setup(options: ConstructorParameters<typeof CdpTargetManager>[1] = {}, reconnect = false) {
  const server = new FakeServer('cdp');
  const connection = await CdpConnection.connect(server.factory, {
    commandTimeoutMs: 500,
    reconnect: reconnect ? { budgetMs: 1_000, retryDelayMs: 10 } : false,
  });
  const manager = new CdpTargetManager(connection, options);
  return { server, connection, manager };
}

describe('CdpConnection', () => {
  it('negotiates the protocol version with Browser.getVersion', async () => {
    const { server, connection } = await setup();
    server.on('Browser.getVersion', () => ({
      protocolVersion: '1.3',
      product: 'HeadlessChrome/131.0.6778.33',
      revision: '@abc',
      userAgent: 'ua',
      jsVersion: '13.1',
    }));
    const info = await connection.negotiate();
    expect(info).toMatchObject({ name: 'cdp', version: '1.3', browserName: 'HeadlessChrome', major: 131 });
    await connection.negotiate();
    expect(server.methods().filter((m) => m === 'Browser.getVersion')).toHaveLength(1);
  });

  it('rejects with ProtocolError when the browser answers with an error', async () => {
    const { server, connection } = await setup();
    server.on('Emulation.setTimezoneOverride', () => {
      throw new Error('Invalid timezone ID');
    });
    await expect(connection.send('Emulation.setTimezoneOverride', { timezoneId: 'Nowhere/Else' })).rejects.toThrow(
      ProtocolError,
    );
  });

  it('times out commands, emitting protocol-timeout, with a larger budget for navigation', async () => {
    const server = new FakeServer('cdp');
    const connection = await CdpConnection.connect(server.factory, { commandTimeoutMs: 40, navigationTimeoutMs: 150 });
    server.silent.add('Runtime.evaluate');
    server.silent.add('Page.navigate');
    const timeouts: string[] = [];
    connection.lifecycle.on('protocol-timeout', (e) => timeouts.push(e.method));

    const started = performance.now();
    await expect(connection.send('Runtime.evaluate', { expression: '1' })).rejects.toBeInstanceOf(ProtocolTimeoutError);
    expect(performance.now() - started).toBeLessThan(140);

    const navStarted = performance.now();
    await expect(connection.send('Page.navigate', { url: 'https://a.test/' })).rejects.toBeInstanceOf(
      ProtocolTimeoutError,
    );
    expect(performance.now() - navStarted).toBeGreaterThanOrEqual(140);

    await expect(connection.send('Runtime.evaluate', { expression: '1' }, { timeoutMs: 10 })).rejects.toThrow(
      /timed out after 10 ms/,
    );
    expect(timeouts).toEqual(['Runtime.evaluate', 'Page.navigate', 'Runtime.evaluate']);
    // A late response after a timeout is ignored.
    connection.close();
  });

  it('closes for good without a reconnect policy', async () => {
    const { server, connection } = await setup();
    server.silent.add('Runtime.evaluate');
    const pending = connection.send('Runtime.evaluate', { expression: '1' });
    await tick(5);
    const closed = connection.lifecycle.waitFor('closed');
    server.drop('pipe closed: browser exited');
    await expect(pending).rejects.toBeInstanceOf(ConnectionClosedError);
    expect((await closed).reason).toContain('browser exited');
    await expect(connection.send('Browser.getVersion')).rejects.toBeInstanceOf(ConnectionClosedError);
    expect(connection.state).toBe('closed');
  });
});

describe('CdpTargetManager', () => {
  it('runs the apply hook on a paused page before resuming it', async () => {
    const order: string[] = [];
    const { server, manager } = await setup({
      apply: async ({ target, session }) => {
        order.push(`apply:start:${target.state}`);
        await tick(20); // slow hook: resume must still wait
        await session.send('Emulation.setDeviceMetricsOverride', {
          width: 412,
          height: 915,
          deviceScaleFactor: 2.625,
          mobile: true,
        });
        await session.send('Page.addScriptToEvaluateOnNewDocument', { source: '/* init */', worldName: '__devicelab' });
        order.push('apply:end');
      },
    });
    server.on('Target.setAutoAttach', (message, s) => {
      if (!message.sessionId) {
        s.event('Target.attachedToTarget', {
          sessionId: 'S1',
          targetInfo: targetInfo('P1', 'page'),
          waitingForDebugger: true,
        });
      }
    });
    manager.on('target', (t) => order.push(`target:${t.state}`));
    manager.on('target-ready', (t) => order.push(`ready:${t.state}`));
    await manager.start();
    await until(() => order.includes('ready:running'));

    expect(server.log[0]).toMatchObject({
      method: 'Target.setAutoAttach',
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: DEFAULT_TARGET_FILTER },
    });
    expect(server.methods('S1')).toEqual([
      'Target.setAutoAttach',
      'Emulation.setDeviceMetricsOverride',
      'Page.addScriptToEvaluateOnNewDocument',
      'Runtime.runIfWaitingForDebugger',
    ]);
    expect(order).toEqual(['target:paused', 'apply:start:initialising', 'apply:end', 'ready:running']);
    expect(manager.target('P1')).toMatchObject({ state: 'running', pausedOnStart: true, sessionId: 'S1' });
  });

  it('attaches recursively to OOPIFs and dedicated workers, and to shared and service workers', async () => {
    const applied: Array<[string, string, string | undefined]> = [];
    const { server, manager } = await setup({
      apply: async ({ target, session }) => {
        applied.push([target.id, target.type, target.parentId]);
        if (target.type.endsWith('worker')) await session.send('Runtime.evaluate', { expression: 'self.__init=1' });
      },
    });
    await manager.start();
    server.event('Target.attachedToTarget', {
      sessionId: 'S-page',
      targetInfo: targetInfo('page', 'page'),
      waitingForDebugger: true,
    });
    server.event('Target.attachedToTarget', {
      sessionId: 'S-sw',
      targetInfo: targetInfo('sw', 'service_worker', 'https://example.test/sw.js'),
      waitingForDebugger: true,
    });
    server.event('Target.attachedToTarget', {
      sessionId: 'S-shared',
      targetInfo: targetInfo('shared', 'shared_worker', 'https://example.test/shared.js'),
      waitingForDebugger: true,
    });
    await until(() => manager.targets().filter((t) => t.state === 'running').length === 3);
    // Children arrive on the page session (flat mode, recursive auto-attach).
    server.event(
      'Target.attachedToTarget',
      {
        sessionId: 'S-frame',
        targetInfo: targetInfo('frame', 'iframe', 'https://other.test/'),
        waitingForDebugger: true,
      },
      'S-page',
    );
    server.event(
      'Target.attachedToTarget',
      { sessionId: 'S-worker', targetInfo: targetInfo('worker', 'worker'), waitingForDebugger: true },
      'S-page',
    );
    await until(() => manager.targets().filter((t) => t.state === 'running').length === 5);
    // A worker inside the OOPIF.
    server.event(
      'Target.attachedToTarget',
      { sessionId: 'S-fw', targetInfo: targetInfo('frame-worker', 'worker'), waitingForDebugger: true },
      'S-frame',
    );
    await until(() => manager.targets().filter((t) => t.state === 'running').length === 6);

    expect(applied).toEqual(
      expect.arrayContaining([
        ['page', 'page', undefined],
        ['sw', 'service_worker', undefined],
        ['shared', 'shared_worker', undefined],
        ['frame', 'iframe', 'page'],
        ['worker', 'worker', 'page'],
        ['frame-worker', 'worker', 'frame'],
      ]),
    );
    for (const session of ['S-sw', 'S-shared', 'S-worker', 'S-fw']) {
      expect(server.methods(session)).toEqual([
        'Target.setAutoAttach',
        'Runtime.evaluate',
        'Runtime.runIfWaitingForDebugger',
      ]);
    }
    expect(server.methods('S-frame')).toEqual(['Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
  });

  it('does not resume targets that were not paused, and still resumes when the hook throws', async () => {
    const errors: string[] = [];
    const { server, manager } = await setup({
      apply: ({ target }) => {
        if (target.id === 'bad') throw new Error('hook failed');
      },
    });
    manager.on('apply-error', (e) => errors.push((e.error as Error).message));
    await manager.start();
    server.event('Target.attachedToTarget', {
      sessionId: 'S-old',
      targetInfo: targetInfo('old', 'page'),
      waitingForDebugger: false,
    });
    server.event('Target.attachedToTarget', {
      sessionId: 'S-bad',
      targetInfo: targetInfo('bad', 'page'),
      waitingForDebugger: true,
    });
    await until(() => manager.targets().every((t) => t.state === 'running') && manager.targets().length === 2);
    expect(server.methods('S-old')).toEqual(['Target.setAutoAttach']);
    expect(server.methods('S-bad')).toEqual(['Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
    expect(errors).toEqual(['hook failed']);
  });

  it('records the browser context of each target, so the apply hook can tell contexts apart', async () => {
    const seen: [string, string | undefined][] = [];
    const { server, manager } = await setup({
      apply: ({ target }) => {
        seen.push([target.id, target.browserContextId]);
      },
    });
    await manager.start();
    server.event('Target.attachedToTarget', {
      sessionId: 'S-a',
      targetInfo: { ...targetInfo('A', 'page'), browserContextId: 'CTX-A' },
      waitingForDebugger: true,
    });
    server.event('Target.attachedToTarget', {
      sessionId: 'S-plain',
      targetInfo: targetInfo('P', 'page'),
      waitingForDebugger: true,
    });
    await until(() => manager.targets().length === 2 && manager.targets().every((t) => t.state === 'running'));
    expect(seen.sort()).toEqual([
      ['A', 'CTX-A'],
      ['P', undefined],
    ]);
    expect(manager.target('A')?.browserContextId).toBe('CTX-A');
    expect(manager.target('P') && 'browserContextId' in (manager.target('P') as object)).toBe(false);
  });

  it('tracks detach (rejecting that session’s commands), crashes and URL changes', async () => {
    let session: import('../src/index.js').CdpSession | undefined;
    const { server, manager, connection } = await setup({
      apply: (ctx) => {
        session = ctx.session;
      },
    });
    await manager.start();
    server.event('Target.attachedToTarget', {
      sessionId: 'S1',
      targetInfo: targetInfo('P1', 'page'),
      waitingForDebugger: true,
    });
    await until(() => manager.target('P1')?.state === 'running');

    server.event('Target.targetInfoChanged', { targetInfo: targetInfo('P1', 'page', 'https://next.test/') });
    await manager.waitFor('target-changed');
    expect(manager.target('P1')?.url).toBe('https://next.test/');

    server.event('Target.targetCrashed', { targetId: 'P1', status: 'crashed', errorCode: 11 });
    const crashed = await manager.waitFor('crash');
    expect(crashed.state).toBe('crashed');

    server.silent.add('Page.enable');
    const pending = session?.send('Page.enable');
    await tick(5);
    const closed = manager.waitFor('target-closed');
    server.event('Target.detachedFromTarget', { sessionId: 'S1', targetId: 'P1' });
    await expect(pending).rejects.toBeInstanceOf(ConnectionClosedError);
    expect((await closed).id).toBe('P1');
    expect(connection.session('S1')).toBeUndefined();
    expect(manager.targets()).toHaveLength(0);
  });

  it('reconnects after a drop, retrying, then re-enables auto-attach and re-applies to every target', async () => {
    const applied: string[] = [];
    const { server, manager, connection } = await setup({ apply: ({ target }) => void applied.push(target.id) }, true);
    server.on('Target.setAutoAttach', (message, s) => {
      if (message.sessionId) return;
      s.event('Target.attachedToTarget', {
        sessionId: `S${s.connections}`,
        targetInfo: targetInfo('P1', 'page'),
        waitingForDebugger: s.connections === 1,
      });
    });
    await manager.start();
    await until(() => manager.target('P1')?.state === 'running');

    const closedTargets: TrackedTarget[] = [];
    manager.on('target-closed', (t) => closedTargets.push({ ...t }));
    server.silent.add('Runtime.evaluate');
    const pending = connection.send('Runtime.evaluate', { expression: '1' });
    await tick(5);
    server.failConnects = 2;
    const reconnected = manager.waitFor('reconnected');
    server.drop('websocket closed (1006)');

    await expect(pending).rejects.toBeInstanceOf(ConnectionClosedError);
    const event = await reconnected;
    expect(event.attempts).toBe(3);
    expect(event.gapMs).toBeLessThan(1_000);
    expect(closedTargets.map((t) => [t.id, t.state])).toEqual([['P1', 'closed']]);
    await until(() => manager.target('P1')?.state === 'running');
    expect(manager.target('P1')?.sessionId).toBe('S2');
    expect(applied).toEqual(['P1', 'P1']);
    expect(server.methods(null).filter((m) => m === 'Target.setAutoAttach')).toHaveLength(2);
    // Re-attached target was not paused (it was already running), so it is not resumed again.
    expect(server.methods('S2')).toEqual(['Target.setAutoAttach']);
    expect(connection.state).toBe('open');
  });

  it('gives up when reconnecting exceeds the budget', async () => {
    const server = new FakeServer('cdp');
    const connection = await CdpConnection.connect(server.factory, { reconnect: { budgetMs: 60, retryDelayMs: 10 } });
    server.failConnects = 1_000;
    const closed = connection.lifecycle.waitFor('closed');
    server.drop();
    expect((await closed).reason).toMatch(/reconnect failed/);
    expect(connection.state).toBe('closed');
  });
});

describe('PipeTransport', () => {
  it('frames messages with NUL terminators across chunk boundaries', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const transport = new PipeTransport(toBrowser, fromBrowser);
    const received: string[] = [];
    transport.onmessage = (m) => received.push(m);
    let closedReason = '';
    transport.onclose = (r) => {
      closedReason = r;
    };

    const written: Buffer[] = [];
    toBrowser.on('data', (c: Buffer) => written.push(c));
    transport.send('{"id":1,"method":"Browser.getVersion","params":{}}');
    await tick(5);
    expect(Buffer.concat(written).toString()).toBe('{"id":1,"method":"Browser.getVersion","params":{}}\0');

    fromBrowser.write('{"id":1,"res');
    fromBrowser.write('ult":{}}\0{"method":"A.b","params":{}}\0{"id"');
    fromBrowser.write(':2,"result":{}}\0');
    await tick(5);
    expect(received).toEqual(['{"id":1,"result":{}}', '{"method":"A.b","params":{}}', '{"id":2,"result":{}}']);

    fromBrowser.end();
    await tick(5);
    expect(closedReason).toContain('browser exited');
  });
});
