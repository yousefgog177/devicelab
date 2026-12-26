/**
 * The Encoding Standard's interfaces in a window, as Chromium has them, on a window before any page script runs
 * (install.ts), each for the browser versions that have it by compatibility data:
 *
 * - **`TextDecoder` and `TextEncoder`** stay jsdom's (labels and decoders from `@exodus/bytes`, which follow the
 *   Encoding Standard's label table and legacy decoders), with what jsdom gets wrong around them corrected: the
 *   errors they throw are the window's `RangeError` and `TypeError` (jsdom throws Node.js's), the interface objects,
 *   their prototypes, methods and accessors belong to the window realm (jsdom's are Node.js functions), `decode()`
 *   reads its input after converting its options (a buffer detached by an options getter decodes as empty, as the
 *   standard says), and `decode()` and `encodeInto()` refuse shared memory as Chromium does (Chromium does not
 *   implement `[AllowShared]` on them). `encodeInto()` returns a window object.
 * - **Streams** (`api.ReadableStream` ...): the WHATWG Streams interfaces are Node.js's own (`node:stream/web`),
 *   exposed on the window. They are Node.js objects: the promises, read results and chunks they create belong to
 *   Node.js's realm, not the window's.
 * - **`TextDecoderStream` and `TextEncoderStream`** (`api.TextDecoderStream`, `api.TextEncoderStream`): the Encoding
 *   Standard's algorithms on a Node.js `TransformStream`, with the window's `TextDecoder` (so the same labels,
 *   decoders and errors), window-realm interface objects, and `Uint8Array` chunks of the window realm.
 */

import * as web from 'node:stream/web';
import { isArrayBuffer, isSharedArrayBuffer, isUint8Array } from 'node:util/types';
import type { CompatTable } from './compat.js';
import { available } from './compat.js';
import { type JsdomInternals, jsdomInternals } from './jsdom-internals.js';

type Win = Window & typeof globalThis;
type Fn = (...args: never[]) => unknown;

export interface EncodingFixes {
  /** `TextDecoder` and `TextEncoder` corrected (realm, errors, argument order, shared memory). */
  textCoders: boolean;
  /** Stream interfaces exposed from Node.js. */
  streams: string[];
  /** `TextDecoderStream` and `TextEncoderStream` as installed. */
  textStreams: string[];
}

const supported = (table: CompatTable | undefined, id: string) => !!table && available(table.support.get(id) ?? 'no');

const ILLEGAL_INVOCATION = 'Illegal invocation';

/** Moves a function (and, for an interface object, its prototype object) into the window realm's prototype chains. */
function realmFunction(win: Win, fn: unknown): void {
  if (typeof fn === 'function' && Object.getPrototypeOf(fn) !== win.Function.prototype) {
    Object.setPrototypeOf(fn, win.Function.prototype);
  }
}

/** The interface object, its prototype object and every method and accessor on it, in the window realm. */
function realmInterface(win: Win, ctor: Fn & { prototype: object }): void {
  realmFunction(win, ctor);
  const proto = ctor.prototype;
  if (Object.getPrototypeOf(proto) !== win.Object.prototype && Object.getPrototypeOf(proto) === Object.prototype) {
    Object.setPrototypeOf(proto, win.Object.prototype);
  }
  for (const key of Reflect.ownKeys(proto)) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (!d || key === 'constructor') continue;
    realmFunction(win, d.value);
    realmFunction(win, d.get);
    realmFunction(win, d.set);
  }
}

/** An error thrown by jsdom or Node.js code, as the window's error of the same kind. */
/** Whether a value is an error of the window realm. */
const isWindowError = (win: Win, e: unknown): boolean => e instanceof (win.Error as unknown as new () => object);

function windowError(win: Win, e: unknown, message?: string): unknown {
  if (!(e instanceof Error) || isWindowError(win, e)) return e;
  const Ctor = e.name === 'RangeError' ? win.RangeError : e.name === 'TypeError' ? win.TypeError : undefined;
  return Ctor ? new Ctor(message ?? e.message) : e;
}

function defineMethod(target: object, name: string, fn: Fn, length: number): void {
  Object.defineProperty(fn, 'length', { value: length });
  Object.defineProperty(target, name, { value: fn, writable: true, enumerable: true, configurable: true });
}

function defineGetter(target: object, name: string, get: () => unknown): void {
  Object.defineProperty(get, 'name', { value: `get ${name}` });
  Object.defineProperty(target, name, { get, enumerable: true, configurable: true });
}

/** An interface object: a function that must be called with `new`, in the window realm. */
function defineInterface(win: Win, name: string, ctor: Fn & { prototype: object }, length: number): void {
  Object.defineProperty(ctor, 'length', { value: length });
  Object.defineProperty(ctor, 'name', { value: name });
  Object.defineProperty(ctor, 'prototype', { writable: false });
  Object.defineProperty(ctor.prototype, Symbol.toStringTag, { value: name, configurable: true });
  realmInterface(win, ctor);
  Object.defineProperty(win, name, { value: ctor, writable: true, enumerable: false, configurable: true });
}

function notNew(win: Win, name: string): Error {
  return new win.TypeError(
    `Failed to construct '${name}': Please use the 'new' operator, this DOM object constructor cannot be called as a function.`,
  );
}

/** Web IDL DOMString conversion in the window realm. */
function domString(win: Win, v: unknown): string {
  if (typeof v === 'symbol') throw new win.TypeError('Cannot convert a Symbol value to a string');
  return String(v);
}

/**
 * The bytes of a `BufferSource` argument as Chromium converts it (shared memory refused), or `null` for a type
 * that is not one. Copies, so later changes to the buffer do not reach the decoder.
 */
function bufferSourceBytes(win: Win, op: string, v: unknown): Uint8Array {
  if (isSharedArrayBuffer(v)) throw new win.TypeError(`${op}: parameter 1 is not of type 'ArrayBuffer'.`);
  let buffer: ArrayBufferLike;
  let offset = 0;
  let length: number;
  if (isArrayBuffer(v)) {
    buffer = v;
    length = v.byteLength;
  } else if (ArrayBuffer.isView(v)) {
    if (isSharedArrayBuffer(v.buffer)) {
      throw new win.TypeError(`${op}: The provided ArrayBufferView value must not be shared.`);
    }
    buffer = v.buffer;
    offset = v.byteOffset;
    length = v.byteLength;
  } else {
    throw new win.TypeError(`${op}: The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.`);
  }
  if ((buffer as ArrayBuffer).detached) return new win.Uint8Array(0);
  const out = new win.Uint8Array(length);
  out.set(new Uint8Array(buffer, offset, length));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// TextDecoder and TextEncoder
// ---------------------------------------------------------------------------------------------------------------

function installTextDecoder(win: Win, js: JsdomInternals): boolean {
  const Original = win.TextDecoder as unknown as (new (...args: unknown[]) => object) & { prototype: object };
  if (typeof Original !== 'function') return false;
  const proto = Original.prototype as Record<string, unknown>;
  const originalDecode = proto.decode as (this: unknown, input?: unknown, options?: unknown) => string;
  const TextDecoder = function TextDecoder(this: unknown, ...args: unknown[]) {
    if (new.target === undefined) throw notNew(win, 'TextDecoder');
    try {
      return Reflect.construct(Original, args, new.target);
    } catch (e) {
      if (e instanceof Error && !isWindowError(win, e) && e.name === 'RangeError') {
        const label = args[0] === undefined ? 'utf-8' : String(args[0]);
        throw new win.RangeError(
          `Failed to construct 'TextDecoder': The encoding label provided ('${label}') is invalid.`,
        );
      }
      throw windowError(win, e);
    }
  } as unknown as Fn & { prototype: object };
  Object.defineProperty(TextDecoder, 'prototype', { value: proto, writable: false });
  Object.defineProperty(proto, 'constructor', { value: TextDecoder, writable: true, configurable: true });
  const op = "Failed to execute 'decode' on 'TextDecoder'";
  const decode = function decode(this: unknown, input?: unknown, options?: unknown) {
    if (!js.TextDecoder.is(this)) throw new win.TypeError(ILLEGAL_INVOCATION);
    // Input, then options (whose getters may detach the input's buffer), then the copy of the bytes.
    if (input !== undefined && !isArrayBuffer(input) && !isSharedArrayBuffer(input) && !ArrayBuffer.isView(input)) {
      throw new win.TypeError(`${op}: The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.`);
    }
    let stream = false;
    if (options !== undefined && options !== null) {
      if (typeof options !== 'object' && typeof options !== 'function') {
        throw new win.TypeError(`${op}: The provided value is not of type 'TextDecodeOptions'.`);
      }
      stream = !!(options as { stream?: unknown }).stream;
    }
    const bytes = input === undefined ? new win.Uint8Array(0) : bufferSourceBytes(win, op, input);
    try {
      return originalDecode.call(this, bytes, { stream });
    } catch (e) {
      throw windowError(win, e, `${op}: The encoded data was not valid.`);
    }
  };
  defineMethod(proto, 'decode', decode as Fn, 0);
  Object.defineProperty(TextDecoder, 'length', { value: 0 });
  realmInterface(win, TextDecoder);
  Object.defineProperty(win, 'TextDecoder', {
    value: TextDecoder,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  return true;
}

function installTextEncoder(win: Win, js: JsdomInternals): boolean {
  const Original = win.TextEncoder as unknown as (new () => object) & { prototype: Record<string, unknown> };
  if (typeof Original !== 'function') return false;
  const proto = Original.prototype;
  const TextEncoder = function TextEncoder(this: unknown) {
    if (new.target === undefined) throw notNew(win, 'TextEncoder');
    return Reflect.construct(Original, [], new.target);
  } as unknown as Fn & { prototype: object };
  Object.defineProperty(TextEncoder, 'prototype', { value: proto, writable: false });
  Object.defineProperty(proto, 'constructor', { value: TextEncoder, writable: true, configurable: true });
  const originalEncodeInto = proto.encodeInto as ((this: unknown, s: unknown, d: unknown) => object) | undefined;
  if (typeof originalEncodeInto === 'function') {
    const op = "Failed to execute 'encodeInto' on 'TextEncoder'";
    const encodeInto = function encodeInto(this: unknown, ...args: unknown[]) {
      if (!js.TextEncoder.is(this)) throw new win.TypeError(ILLEGAL_INVOCATION);
      if (args.length < 2) {
        throw new win.TypeError(`${op}: 2 arguments required, but only ${args.length} present.`);
      }
      const [source, destination] = args;
      const s = domString(win, source);
      if (!isUint8Array(destination)) {
        throw new win.TypeError(`${op}: parameter 2 is not of type 'Uint8Array'.`);
      }
      if (isSharedArrayBuffer(destination.buffer)) {
        throw new win.TypeError(`${op}: The provided Uint8Array value must not be shared.`);
      }
      let r: { read: number; written: number };
      try {
        r = originalEncodeInto.call(this, s, destination) as { read: number; written: number };
      } catch (e) {
        throw windowError(win, e);
      }
      const out = new win.Object() as { read: number; written: number };
      out.read = r.read;
      out.written = r.written;
      return out;
    };
    defineMethod(proto, 'encodeInto', encodeInto as Fn, 2);
  }
  Object.defineProperty(TextEncoder, 'length', { value: 0 });
  realmInterface(win, TextEncoder);
  Object.defineProperty(win, 'TextEncoder', {
    value: TextEncoder,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------------------------------------------

/** The stream interfaces Node.js has, by the compatibility record that gates each. */
const STREAMS: [string, unknown][] = [
  ['ReadableStream', web.ReadableStream],
  ['ReadableStreamDefaultReader', web.ReadableStreamDefaultReader],
  ['ReadableStreamBYOBReader', web.ReadableStreamBYOBReader],
  ['ReadableStreamBYOBRequest', web.ReadableStreamBYOBRequest],
  ['ReadableByteStreamController', web.ReadableByteStreamController],
  ['ReadableStreamDefaultController', web.ReadableStreamDefaultController],
  ['TransformStream', web.TransformStream],
  ['TransformStreamDefaultController', web.TransformStreamDefaultController],
  ['WritableStream', web.WritableStream],
  ['WritableStreamDefaultWriter', web.WritableStreamDefaultWriter],
  ['WritableStreamDefaultController', web.WritableStreamDefaultController],
  ['ByteLengthQueuingStrategy', web.ByteLengthQueuingStrategy],
  ['CountQueuingStrategy', web.CountQueuingStrategy],
];

function installStreams(win: Win, table: CompatTable | undefined): string[] {
  const out: string[] = [];
  for (const [name, ctor] of STREAMS) {
    if (typeof ctor !== 'function' || name in win || !supported(table, `api.${name}`)) continue;
    Object.defineProperty(win, name, { value: ctor, writable: true, enumerable: false, configurable: true });
    out.push(name);
  }
  return out;
}

interface DecoderStreamState {
  decoder: { encoding: string; fatal: boolean; ignoreBOM: boolean; decode(i?: unknown, o?: unknown): string };
  transform: web.TransformStream;
}

function installTextDecoderStream(win: Win): boolean {
  const TS = (win as unknown as { TransformStream?: typeof web.TransformStream }).TransformStream;
  const Decoder = win.TextDecoder as unknown as new (
    label?: unknown,
    options?: unknown,
  ) => DecoderStreamState['decoder'];
  if (typeof TS !== 'function' || typeof Decoder !== 'function') return false;
  const states = new WeakMap<object, DecoderStreamState>();
  const state = (self: unknown): DecoderStreamState => {
    const s = typeof self === 'object' && self !== null ? states.get(self) : undefined;
    if (!s) throw new win.TypeError(ILLEGAL_INVOCATION);
    return s;
  };
  const TextDecoderStream = function TextDecoderStream(this: object, label?: unknown, options?: unknown) {
    if (new.target === undefined) throw notNew(win, 'TextDecoderStream');
    let decoder: DecoderStreamState['decoder'];
    try {
      decoder = new Decoder(label, options);
    } catch (e) {
      if (e instanceof win.RangeError)
        throw new win.RangeError(e.message.replace("'TextDecoder'", "'TextDecoderStream'"));
      throw e;
    }
    const decode = (chunk: unknown, flush: boolean) => {
      if (!flush && !isArrayBuffer(chunk) && !isSharedArrayBuffer(chunk) && !ArrayBuffer.isView(chunk)) {
        throw new win.TypeError(
          "Failed to execute 'transform' on 'TextDecoderStream': The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.",
        );
      }
      return flush ? decoder.decode() : decoder.decode(chunk, { stream: true });
    };
    const transform = new TS({
      transform(chunk, controller) {
        const s = decode(chunk, false);
        if (s) controller.enqueue(s);
      },
      flush(controller) {
        const s = decode(undefined, true);
        if (s) controller.enqueue(s);
      },
    });
    const self = Object.create(new.target.prototype) as object;
    states.set(self, { decoder, transform });
    return self;
  } as unknown as Fn & { prototype: object };
  const proto = TextDecoderStream.prototype;
  defineGetter(proto, 'encoding', function (this: unknown) {
    return state(this).decoder.encoding;
  });
  defineGetter(proto, 'fatal', function (this: unknown) {
    return state(this).decoder.fatal;
  });
  defineGetter(proto, 'ignoreBOM', function (this: unknown) {
    return state(this).decoder.ignoreBOM;
  });
  defineGetter(proto, 'readable', function (this: unknown) {
    return state(this).transform.readable;
  });
  defineGetter(proto, 'writable', function (this: unknown) {
    return state(this).transform.writable;
  });
  defineInterface(win, 'TextDecoderStream', TextDecoderStream, 0);
  return true;
}

function installTextEncoderStream(win: Win): boolean {
  const TS = (win as unknown as { TransformStream?: typeof web.TransformStream }).TransformStream;
  const Encoder = win.TextEncoder as unknown as new () => { encode(s: string): Uint8Array };
  if (typeof TS !== 'function' || typeof Encoder !== 'function') return false;
  const states = new WeakMap<object, web.TransformStream>();
  const state = (self: unknown): web.TransformStream => {
    const s = typeof self === 'object' && self !== null ? states.get(self) : undefined;
    if (!s) throw new win.TypeError(ILLEGAL_INVOCATION);
    return s;
  };
  const TextEncoderStream = function TextEncoderStream(this: object) {
    if (new.target === undefined) throw notNew(win, 'TextEncoderStream');
    const encoder = new Encoder();
    // The encode-and-enqueue-a-chunk algorithm: a lead surrogate at the end of a chunk waits for the next one.
    let pendingLead: string | null = null;
    const transform = new TS({
      transform(chunk, controller) {
        let s = domString(win, chunk);
        if (pendingLead !== null) {
          s = pendingLead + s;
          pendingLead = null;
        }
        if (s.length === 0) return;
        const last = s.charCodeAt(s.length - 1);
        if (last >= 0xd800 && last <= 0xdbff) {
          pendingLead = s[s.length - 1] as string;
          s = s.slice(0, -1);
        }
        if (s.length) controller.enqueue(encoder.encode(s));
      },
      flush(controller) {
        // A lead surrogate left at the end is a lone surrogate: U+FFFD.
        if (pendingLead !== null) controller.enqueue(new win.Uint8Array([0xef, 0xbf, 0xbd]));
      },
    });
    const self = Object.create(new.target.prototype) as object;
    states.set(self, transform);
    return self;
  } as unknown as Fn & { prototype: object };
  const proto = TextEncoderStream.prototype;
  defineGetter(proto, 'encoding', function (this: unknown) {
    state(this);
    return 'utf-8';
  });
  defineGetter(proto, 'readable', function (this: unknown) {
    return state(this).readable;
  });
  defineGetter(proto, 'writable', function (this: unknown) {
    return state(this).writable;
  });
  defineInterface(win, 'TextEncoderStream', TextEncoderStream, 0);
  return true;
}

/** Installs the encoding corrections and additions the version has. */
export function installEncoding(win: Win, table: CompatTable | undefined): EncodingFixes {
  const out: EncodingFixes = { textCoders: false, streams: [], textStreams: [] };
  let js: JsdomInternals;
  try {
    js = jsdomInternals();
  } catch {
    return out;
  }
  out.textCoders = installTextDecoder(win, js) && installTextEncoder(win, js);
  out.streams = installStreams(win, table);
  if (out.textCoders && supported(table, 'api.TextDecoderStream') && installTextDecoderStream(win)) {
    out.textStreams.push('TextDecoderStream');
  }
  if (out.textCoders && supported(table, 'api.TextEncoderStream') && installTextEncoderStream(win)) {
    out.textStreams.push('TextEncoderStream');
  }
  return out;
}
