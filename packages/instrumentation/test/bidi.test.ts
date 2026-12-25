import { describe, expect, it } from 'vitest';
import { BidiClient, BidiTargetManager, ProtocolError, type TrackedTarget } from '../src/index.js';
import { FakeServer, until } from './fake.js';

function bidiServer() {
  const server = new FakeServer('bidi');
  let preload = 0;
  server.on('session.new', () => ({
    sessionId: `session-${server.connections}`,
    capabilities: { browserName: 'firefox', browserVersion: '135.0.1', webSocketUrl: 'ws://127.0.0.1:9222/session' },
  }));
  server.on('script.addPreloadScript', () => ({ script: `browser-preload-${++preload}` }));
  server.on('browsingContext.getTree', () => ({
    contexts: [
      {
        context: 'top',
        url: 'about:blank',
        parent: null,
        children: [{ context: 'child', url: 'about:srcdoc', parent: 'top', children: [] }],
      },
    ],
  }));
  return server;
}

describe('BidiClient', () => {
  it('opens a session and negotiates the version from its capabilities', async () => {
    const server = bidiServer();
    const client = await BidiClient.connect(server.factory, { capabilities: { acceptInsecureCerts: true } });
    expect(server.log[0]).toMatchObject({
      method: 'session.new',
      params: { capabilities: { alwaysMatch: { acceptInsecureCerts: true, webSocketUrl: true } } },
    });
    expect(await client.negotiate()).toMatchObject({ name: 'bidi', browserName: 'firefox', major: 135 });
    expect(client.protocol).toBe('bidi');
  });

  it('skips session.new when a driver created the session over HTTP', async () => {
    const server = bidiServer();
    const client = await BidiClient.connect(server.factory, {
      newSession: false,
      capabilities: { browserName: 'Safari', browserVersion: '18.2' },
    });
    expect(server.log).toHaveLength(0);
    expect(await client.negotiate()).toMatchObject({ browserName: 'Safari', major: 18 });
  });

  it('maps error responses to ProtocolError and times out silent commands', async () => {
    const server = bidiServer();
    server.on('browsingContext.navigate', () => {
      throw new Error('no such frame');
    });
    server.silent.add('script.evaluate');
    const client = await BidiClient.connect(server.factory, { commandTimeoutMs: 30 });
    const error = await client
      .send('browsingContext.navigate', { context: 'x', url: 'https://a.test/' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error.code).toBe('unknown error');
    await expect(client.send('script.evaluate', {})).rejects.toThrow(/timed out after 30 ms/);
  });
});

describe('BidiTargetManager', () => {
  it('registers preload scripts before tracking contexts, then tracks contexts and worker realms', async () => {
    const server = bidiServer();
    const client = await BidiClient.connect(server.factory);
    const applied: string[] = [];
    const manager = new BidiTargetManager(client, {
      preloadScripts: [{ functionDeclaration: '() => {}', sandbox: '__devicelab' }],
      apply: async ({ target, client: c }) => {
        applied.push(target.id);
        await c.send('browsingContext.setViewport', {
          context: target.id,
          viewport: { width: 412, height: 915 },
          devicePixelRatio: 2.625,
        });
      },
    });
    await manager.start();
    expect(server.methods().slice(0, 4)).toEqual([
      'session.new',
      'script.addPreloadScript',
      'session.subscribe',
      'browsingContext.getTree',
    ]);
    await until(() => manager.targets().filter((t) => t.state === 'running').length === 2);
    expect(manager.targets().map((t) => [t.id, t.type, t.parentId])).toEqual([
      ['top', 'page', undefined],
      ['child', 'iframe', 'top'],
    ]);

    server.event('browsingContext.contextCreated', {
      context: 'popup',
      url: 'about:blank',
      parent: null,
      originalOpener: 'top',
    });
    server.event('script.realmCreated', {
      realm: 'r1',
      type: 'dedicated-worker',
      origin: 'https://a.test',
      context: 'top',
    });
    server.event('script.realmCreated', { realm: 'r0', type: 'window', origin: 'https://a.test', context: 'top' });
    await until(() => manager.targets().length === 4);
    await until(() => applied.length === 3);
    expect(applied).toEqual(['top', 'child', 'popup']);
    expect(manager.targets().find((t) => t.id === 'popup')?.parentId).toBe('top');
    expect(manager.targets().find((t) => t.id === 'r1')).toMatchObject({ type: 'dedicated-worker', state: 'running' });

    const closed: TrackedTarget[] = [];
    manager.on('target-closed', (t) => closed.push(t));
    server.event('browsingContext.contextDestroyed', { context: 'popup', url: 'about:blank', parent: null });
    server.event('script.realmDestroyed', { realm: 'r1' });
    await until(() => closed.length === 2);
    expect(manager.targets().map((t) => t.id)).toEqual(['top', 'child']);
  });

  it('reconnects a dropped WebSocket, re-applying the session, subscriptions and preload scripts', async () => {
    const server = bidiServer();
    const client = await BidiClient.connect(server.factory, { reconnect: { budgetMs: 1_000, retryDelayMs: 10 } });
    const manager = new BidiTargetManager(client);
    await manager.start();
    const id = await client.addPreloadScript({ functionDeclaration: '() => 1' });
    expect(server.log.at(-1)?.method).toBe('script.addPreloadScript');

    server.failConnects = 1;
    const reconnected = manager.waitFor('reconnected');
    const before = server.log.length;
    server.drop();
    const event = await reconnected;
    expect(event.attempts).toBe(2);
    expect(server.log.slice(before).map((m) => m.method)).toEqual([
      'session.new',
      'session.subscribe',
      'script.addPreloadScript',
      'browsingContext.getTree',
    ]);
    expect(server.log[before + 1]?.params.events).toEqual(
      expect.arrayContaining(['browsingContext.contextCreated', 'script.realmCreated']),
    );

    // The stable id maps to the browser's new id.
    await client.removePreloadScript(id);
    expect(server.log.at(-1)).toMatchObject({
      method: 'script.removePreloadScript',
      params: { script: 'browser-preload-2' },
    });
  });

  it('re-runs the apply hook for every tracked context after a reconnect and records failures', async () => {
    const server = bidiServer();
    const client = await BidiClient.connect(server.factory, { reconnect: { budgetMs: 1_000, retryDelayMs: 10 } });
    const applied: string[] = [];
    let failChild = false;
    const manager = new BidiTargetManager(client, {
      preloadScripts: [{ functionDeclaration: '() => {}', sandbox: '__devicelab' }],
      apply: async ({ target, client: c }) => {
        applied.push(target.id);
        if (failChild && target.id === 'child') throw new Error('viewport refused');
        await c.send('browsingContext.setViewport', {
          context: target.id,
          viewport: { width: 412, height: 915 },
          devicePixelRatio: 2.625,
        });
      },
    });
    const errors: { target: TrackedTarget; error: unknown }[] = [];
    manager.on('apply-error', (e) => errors.push(e));
    await manager.start();
    server.event('script.realmCreated', { realm: 'w1', type: 'dedicated-worker', origin: 'https://a.test' });
    await until(() => manager.targets().length === 3);
    expect(applied).toEqual(['top', 'child']);

    // After the drop the tree also holds a context created while disconnected.
    server.on('browsingContext.getTree', () => ({
      contexts: [
        {
          context: 'top',
          url: 'about:blank',
          parent: null,
          children: [{ context: 'child', url: 'about:srcdoc', parent: 'top', children: [] }],
        },
        { context: 'late', url: 'about:blank', parent: null, children: [] },
      ],
    }));
    failChild = true;
    const reconnected = manager.waitFor('reconnected');
    const before = server.log.length;
    server.drop();
    await reconnected;

    // Tracked contexts are re-applied (worker realms are not), the new one is applied once.
    expect(applied).toEqual(['top', 'child', 'top', 'child', 'late']);
    const after = server.log.slice(before).map((m) => m.method);
    expect(after.slice(0, 4)).toEqual([
      'session.new',
      'session.subscribe',
      'script.addPreloadScript',
      'browsingContext.getTree',
    ]);
    expect(
      server.log
        .slice(before)
        .filter((m) => m.method === 'browsingContext.setViewport')
        .map((m) => m.params.context),
    ).toEqual(['top', 'late']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.target.id).toBe('child');
    expect(String(errors[0]?.error)).toMatch(/viewport refused/);
    expect(manager.targets().map((t) => [t.id, t.state])).toEqual([
      ['top', 'running'],
      ['child', 'running'],
      ['w1', 'running'],
      ['late', 'running'],
    ]);
  });
});
