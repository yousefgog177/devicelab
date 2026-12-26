/**
 * Encoding Standard and Streams interfaces in lite windows (encoding.ts) and document decoding on navigation
 * (page.ts), with their per-version gating.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

let edge: LiteSession;
let chrome60: LiteSession;
let server: Server;
let base: string;

beforeAll(async () => {
  edge = await createLiteSession(await targetProfile());
  chrome60 = await createLiteSession(await resolveWith({ browser: { name: 'chrome', version: '60' } } as never));
  server = createServer((req, res) => {
    if (req.url === '/no-charset') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(Buffer.from([...Buffer.from('<!doctype html><p id=p>'), 0x80, 0xe9]));
    } else if (req.url === '/meta-charset') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(Buffer.from('<!doctype html><meta charset=utf-8><p id=p>\u20ac</p>', 'utf8'));
    } else {
      res.writeHead(200, { 'content-type': 'text/html; charset=shift_jis' });
      res.end(Buffer.from([...Buffer.from('<!doctype html><p id=p>'), 0x82, 0xa0]));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await edge?.close();
  await chrome60?.close();
  await new Promise((resolve) => server.close(resolve));
});

describe('TextDecoder and TextEncoder', () => {
  it('throw errors of the window realm, with Chromium messages', async () => {
    const r = await edge.page.evaluate(() => {
      const out: unknown[] = [];
      try {
        new TextDecoder('replacement');
      } catch (e) {
        out.push(e instanceof RangeError, (e as Error).message);
      }
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array([0xff]));
      } catch (e) {
        out.push(e instanceof TypeError, (e as Error).message);
      }
      try {
        new TextDecoder('windows-1253', { fatal: true }).decode(new Uint8Array([0xaa]));
      } catch (e) {
        out.push(e instanceof TypeError);
      }
      try {
        (TextDecoder as unknown as () => void)();
      } catch (e) {
        out.push(e instanceof TypeError);
      }
      try {
        TextDecoder.prototype.decode.call({});
      } catch (e) {
        out.push(e instanceof TypeError, (e as Error).message);
      }
      return out;
    });
    expect(r).toEqual([
      true,
      "Failed to construct 'TextDecoder': The encoding label provided ('replacement') is invalid.",
      true,
      "Failed to execute 'decode' on 'TextDecoder': The encoded data was not valid.",
      true,
      true,
      true,
      'Illegal invocation',
    ]);
  });

  it('are interfaces of the window realm', async () => {
    const r = await edge.page.evaluate(() => [
      Object.getPrototypeOf(TextDecoder) === Function.prototype,
      Object.getPrototypeOf(TextDecoder.prototype) === Object.prototype,
      Object.getPrototypeOf(TextDecoder.prototype.decode) === Function.prototype,
      Object.getPrototypeOf(Object.getOwnPropertyDescriptor(TextDecoder.prototype, 'encoding')?.get) ===
        Function.prototype,
      Object.getPrototypeOf(TextEncoder) === Function.prototype,
      Object.getPrototypeOf(TextEncoder.prototype.encodeInto) === Function.prototype,
      TextDecoder.prototype.constructor === TextDecoder,
      Object.getOwnPropertyDescriptor(TextDecoder, 'prototype')?.writable,
      new TextDecoder() instanceof TextDecoder,
      Object.prototype.toString.call(new TextEncoder()),
    ]);
    expect(r).toEqual([true, true, true, true, true, true, true, false, true, '[object TextEncoder]']);
  });

  it('decode legacy encodings, read the input after the options and refuse shared memory', async () => {
    const r = await edge.page.evaluate(() => {
      const out: unknown[] = [];
      out.push(new TextDecoder('shift_jis').decode(new Uint8Array([0x82, 0xa0])));
      out.push(new TextDecoder('windows-1252').decode(new Uint8Array([0x80])));
      const arr = new Uint8Array(8).fill(65);
      out.push(
        new TextDecoder().decode(arr, {
          get stream() {
            arr.buffer.transfer(0);
            return false;
          },
        }),
      );
      const shared = new Uint8Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
      try {
        new TextDecoder().decode(shared);
      } catch (e) {
        out.push(e instanceof TypeError, (e as Error).message);
      }
      try {
        new TextEncoder().encodeInto('a', shared);
      } catch (e) {
        out.push(e instanceof TypeError, (e as Error).message);
      }
      const into = new TextEncoder().encodeInto('h\u00e9', new Uint8Array(8));
      out.push(Object.getPrototypeOf(into) === Object.prototype, into.read, into.written);
      return out;
    });
    expect(r).toEqual([
      '\u3042',
      '\u20ac',
      '',
      true,
      "Failed to execute 'decode' on 'TextDecoder': The provided ArrayBufferView value must not be shared.",
      true,
      "Failed to execute 'encodeInto' on 'TextEncoder': The provided Uint8Array value must not be shared.",
      true,
      2,
      3,
    ]);
  });
});

describe('streams', () => {
  it('exposes Node.js streams and window-realm TextDecoderStream and TextEncoderStream', async () => {
    const r = await edge.page.evaluate(async () => {
      const out: unknown[] = [
        typeof ReadableStream,
        typeof WritableStream,
        typeof TransformStream,
        typeof CountQueuingStrategy,
        Object.getPrototypeOf(TextDecoderStream) === Function.prototype,
        Object.getPrototypeOf(TextEncoderStream.prototype) === Object.prototype,
        new TextDecoderStream('latin1', { fatal: true }).encoding,
        new TextDecoderStream('utf-8', { fatal: true }).fatal,
      ];
      const chunks: string[] = [];
      const ds = new TextDecoderStream();
      const w = ds.writable.getWriter();
      void w.write(new Uint8Array([0xe2, 0x82]));
      void w.write(new Uint8Array([0xac, 0x41]));
      void w.close();
      const reader = ds.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      out.push(chunks.join('|'));
      const es = new TextEncoderStream();
      const ew = es.writable.getWriter();
      void ew.write('\ud83d');
      void ew.write('\ude00');
      void ew.close();
      const bytes: number[] = [];
      const er = es.readable.getReader();
      for (;;) {
        const { value, done } = await er.read();
        if (done) break;
        out.push(value instanceof Uint8Array);
        bytes.push(...value);
      }
      out.push(bytes.join(','));
      try {
        new TextDecoderStream('nope');
      } catch (e) {
        out.push(e instanceof RangeError);
      }
      const bad = new TextDecoderStream();
      const bw = bad.writable.getWriter();
      // The readable side's high-water mark is 0: the chunk reaches the transform once something reads.
      void bad.readable
        .getReader()
        .read()
        .catch(() => undefined);
      const failed = await bw.write(42 as never).then(
        () => 'ok',
        (e) => e instanceof TypeError,
      );
      out.push(failed);
      return out;
    });
    expect(r).toEqual([
      'function',
      'function',
      'function',
      'function',
      true,
      true,
      'windows-1252',
      true,
      '\u20acA',
      true,
      '240,159,152,128',
      true,
      true,
    ]);
  });

  it('follows the version: Chrome 60 has ReadableStream but no TransformStream or text streams', async () => {
    const r = await chrome60.page.evaluate(() => [
      typeof ReadableStream,
      typeof TransformStream,
      typeof TextDecoderStream,
      typeof TextEncoderStream,
      typeof TextEncoder,
    ]);
    expect(r).toEqual(['function', 'undefined', 'undefined', 'undefined', 'function']);
  });
});

describe('document decoding', () => {
  it('sniffs the encoding: windows-1252 without a charset, the meta charset, the Content-Type charset', async () => {
    const page = edge.page;
    await page.goto(`${base}/no-charset`);
    const a = await page.evaluate(() => [document.characterSet, document.getElementById('p')?.textContent]);
    await page.goto(`${base}/meta-charset`);
    const b = await page.evaluate(() => [document.characterSet, document.getElementById('p')?.textContent]);
    await page.goto(`${base}/shift-jis`);
    const c = await page.evaluate(() => [document.characterSet, document.getElementById('p')?.textContent]);
    expect([a, b, c]).toEqual([
      ['windows-1252', '\u20ac\u00e9'],
      ['UTF-8', '\u20ac'],
      ['Shift_JIS', '\u3042'],
    ]);
  });
});
