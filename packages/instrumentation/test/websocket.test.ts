import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CdpConnection, CdpTargetManager, discoverCdpWebSocketUrl, WebSocketTransport } from '../src/index.js';
import { until } from './fake.js';

/** A minimal WebSocket server (RFC 6455 text frames) speaking fake CDP, so the real Node WebSocket client is used. */
function fakeCdpServer(onMessage: (message: Record<string, unknown>, send: (m: object) => void) => void) {
  const sockets = new Set<Socket>();
  const server: Server = createServer((_req, res) => {
    const { port } = server.address() as AddressInfo;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/abc` }));
  });
  server.on('upgrade', (req, socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const send = (m: object): void => {
      const payload = Buffer.from(JSON.stringify(m));
      const header =
        payload.length < 126
          ? Buffer.from([0x81, payload.length])
          : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
      socket.write(Buffer.concat([header, payload]));
    };
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        const opcode = (buffer[0] ?? 0) & 0x0f;
        let length = (buffer[1] ?? 0) & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4);
        const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
        for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
        buffer = buffer.subarray(offset + 4 + length);
        if (opcode === 8) {
          socket.end(Buffer.from([0x88, 0]));
          return;
        }
        if (opcode === 1) onMessage(JSON.parse(payload.toString('utf8')), send);
      }
    });
  });
  return {
    server,
    listen: () =>
      new Promise<string>((resolve) =>
        server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
      ),
    dropAll: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe('WebSocketTransport with a fake CDP endpoint', () => {
  it('discovers the endpoint, auto-attaches, applies and resumes, and reconnects after a socket drop', async () => {
    let connections = 0;
    const log: string[] = [];
    const fake = fakeCdpServer((message, send) => {
      const { id, method, sessionId } = message as { id: number; method: string; sessionId?: string };
      log.push(`${sessionId ?? 'browser'}:${method}`);
      send(sessionId ? { id, result: {}, sessionId } : { id, result: {} });
      if (method === 'Target.setAutoAttach' && !sessionId) {
        connections++;
        send({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `S${connections}`,
            targetInfo: {
              targetId: 'W1',
              type: 'service_worker',
              title: '',
              url: 'https://a.test/sw.js',
              attached: true,
            },
            waitingForDebugger: true,
          },
        });
      }
    });
    const http = await fake.listen();
    cleanup = fake.close;

    const wsUrl = await discoverCdpWebSocketUrl(http);
    expect(wsUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/abc$/);
    const connection = await CdpConnection.connect(() => WebSocketTransport.connect(wsUrl), {
      reconnect: { budgetMs: 2_000, retryDelayMs: 20 },
    });
    const manager = new CdpTargetManager(connection, {
      apply: ({ session }) => session.send('Runtime.evaluate', { expression: 'void 0' }).then(() => undefined),
    });
    await manager.start();
    await until(() => manager.target('W1')?.state === 'running');
    expect(log.filter((l) => l.startsWith('S1:'))).toEqual([
      'S1:Target.setAutoAttach',
      'S1:Runtime.evaluate',
      'S1:Runtime.runIfWaitingForDebugger',
    ]);

    const reconnected = manager.waitFor('reconnected', () => true, 5_000);
    fake.dropAll();
    await reconnected;
    await until(() => manager.target('W1')?.sessionId === 'S2' && manager.target('W1')?.state === 'running');
    expect(log.filter((l) => l.startsWith('S2:'))).toEqual([
      'S2:Target.setAutoAttach',
      'S2:Runtime.evaluate',
      'S2:Runtime.runIfWaitingForDebugger',
    ]);
    connection.close();
  });
});
