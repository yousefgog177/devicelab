/**
 * Socket shaping for the lab (plans/11 section 11.5, network lab v2): a TCP proxy on 127.0.0.1 in front of one lab
 * server that gives every connection through it a link with added round-trip time, a rate limit per direction and
 * deterministic loss-like stalls. It shapes the bytes of the TCP stream, TLS handshake included, so a client sees the
 * link in its connection setup as well as in its transfers; it does not touch the machine's network configuration.
 *
 * Model, per direction: bytes queue for the link (serialization at the rate: `bytes * 8 / kbps` milliseconds), then
 * travel for half the RTT. A stall holds the link for `ms` after every `everyBytes` downstream bytes, as a lost segment
 * blocks a TCP stream until its retransmission arrives. Delivery keeps byte order; one timer per direction drains the
 * queue in order of delivery time, so timers never reorder data. Timer resolution on the host (about 1 ms, coarser on
 * some Windows systems) bounds the accuracy of each delivery, but delays never accumulate because every delivery time
 * comes from the model, not from when the previous timer fired.
 *
 * What it is not: packet-level shaping. Loss here is a stall in an in-order byte stream, not a dropped packet, so TCP
 * congestion control on loopback never reacts to it; plans/12's packet shaper (WinDivert, netem, dummynet) needs
 * drivers or privileges and is outside the lab.
 */
import { createServer, connect as netConnect, type Server, type Socket } from 'node:net';
import type { LinkShape } from './scenario.js';

export interface ShapingStats {
  connections: number;
  /** Bytes delivered to clients and to the server. */
  bytesDown: number;
  bytesUp: number;
  /** Downstream stalls applied. */
  stalls: number;
}

export interface ShapingProxy {
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly shape: LinkShape;
  readonly stats: Readonly<ShapingStats>;
  close(): Promise<void>;
}

/** Largest piece scheduled at once, so a big write is spread over the link instead of arriving in one burst. */
const PIECE = 4096;
/** Pause reading from the source above this many queued bytes (back-pressure), resume below half of it. */
const HIGH_WATER = 256 * 1024;

interface Item {
  readonly at: number;
  readonly data: Buffer | null;
}

/** One direction of one connection. `null` data marks the end of the stream. */
class ShapedDirection {
  private readonly queue: Item[] = [];
  private busyUntil = 0;
  private sinceStall = 0;
  private queued = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private finished = false;

  constructor(
    private readonly from: Socket,
    private readonly to: Socket,
    private readonly delayMs: number,
    private readonly kbps: number | undefined,
    private readonly stall: LinkShape['stall'],
    private readonly count: (bytes: number, stalls: number) => void,
  ) {
    from.on('data', (chunk: Buffer) => {
      for (let i = 0; i < chunk.length; i += PIECE) this.push(chunk.subarray(i, i + PIECE));
    });
    from.on('end', () => this.enqueue(null, this.lastTime()));
  }

  private lastTime(): number {
    return Math.max(performance.now() + this.delayMs, this.busyUntil + this.delayMs);
  }

  private push(piece: Buffer): void {
    const now = performance.now();
    let start = Math.max(now, this.busyUntil);
    let stalls = 0;
    if (this.stall) {
      this.sinceStall += piece.length;
      while (this.sinceStall >= this.stall.everyBytes) {
        this.sinceStall -= this.stall.everyBytes;
        start += this.stall.ms;
        stalls++;
      }
    }
    this.busyUntil = start + (this.kbps ? (piece.length * 8) / this.kbps : 0);
    this.count(0, stalls);
    this.enqueue(piece, this.busyUntil + this.delayMs);
  }

  private enqueue(data: Buffer | null, at: number): void {
    this.queue.push({ at, data });
    if (data) {
      this.queued += data.length;
      if (this.queued > HIGH_WATER) this.from.pause();
    }
    if (!this.timer) this.schedule();
  }

  private schedule(): void {
    const next = this.queue[0];
    if (!next) {
      this.timer = undefined;
      return;
    }
    this.timer = setTimeout(() => this.drain(), Math.max(0, next.at - performance.now()));
  }

  private drain(): void {
    const now = performance.now();
    while (this.queue.length > 0 && (this.queue[0] as Item).at <= now + 0.5) {
      const item = this.queue.shift() as Item;
      if (this.finished || this.to.destroyed) continue;
      if (item.data === null) {
        this.finished = true;
        this.to.end();
        continue;
      }
      this.to.write(item.data);
      this.queued -= item.data.length;
      this.count(item.data.length, 0);
      if (this.queued < HIGH_WATER / 2 && this.from.isPaused()) this.from.resume();
    }
    this.schedule();
  }

  /** Drops whatever is still queued (the connection is gone). */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.queue.length = 0;
    this.finished = true;
  }
}

/** Starts a shaping proxy on 127.0.0.1 (ephemeral port) that forwards to `target` on loopback. */
export async function startShapingProxy(
  target: { host: string; port: number },
  shape: LinkShape,
): Promise<ShapingProxy> {
  const stats: ShapingStats = { connections: 0, bytesDown: 0, bytesUp: 0, stalls: 0 };
  const sockets = new Set<Socket>();
  const oneWay = (shape.rttMs ?? 0) / 2;
  const server: Server = createServer({ noDelay: true, allowHalfOpen: true }, (client) => {
    stats.connections++;
    client.pause();
    const upstream = netConnect({ host: target.host, port: target.port, noDelay: true, allowHalfOpen: true });
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.once('close', () => sockets.delete(s));
    }
    const down = new ShapedDirection(upstream, client, oneWay, shape.downKbps, shape.stall, (bytes, stalls) => {
      stats.bytesDown += bytes;
      stats.stalls += stalls;
    });
    const up = new ShapedDirection(client, upstream, oneWay, shape.upKbps, undefined, (bytes) => {
      stats.bytesUp += bytes;
    });
    upstream.once('connect', () => client.resume());
    // A reset on one side becomes a reset on the other (after the bytes already on the link would have arrived, it
    // is dropped with them: a reset discards data in flight); a clean end travels through the queue instead.
    const onError = (other: Socket, mine: ShapedDirection, theirs: ShapedDirection) => (): void => {
      mine.stop();
      theirs.stop();
      if (!other.destroyed) other.resetAndDestroy();
    };
    upstream.on('error', onError(client, down, up));
    client.on('error', onError(upstream, up, down));
    upstream.on('close', () => {
      if (client.destroyed) down.stop();
    });
    client.on('close', () => {
      up.stop();
      down.stop();
      if (!upstream.destroyed) upstream.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    host: '127.0.0.1',
    port,
    shape,
    stats,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) s.destroy();
      }),
  };
}

/** What the model predicts for a download of `bytes` over `shape` (serialization plus stalls, no RTT). */
export function modelTransferMs(shape: LinkShape, bytes: number): number {
  const serialization = shape.downKbps ? (bytes * 8) / shape.downKbps : 0;
  const stalls = shape.stall ? Math.floor(bytes / shape.stall.everyBytes) * shape.stall.ms : 0;
  return serialization + stalls;
}
