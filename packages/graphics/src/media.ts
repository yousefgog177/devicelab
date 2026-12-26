/**
 * Video capability answers of the stock-browser `identity` tier (GPU dataset layer E, plans/06-graphics.md Part K,
 * ADR 0008): the GPU part's `video` answers become part of the GPU values script (overlay.ts), which then answers
 * `navigator.mediaCapabilities.decodingInfo` / `encodingInfo` and `VideoDecoder` / `VideoEncoder.isConfigSupported`
 * from the part for the configurations the part lists.
 *
 * The part's answers are keyed the way the capture kit asks (research/gpu-dataset/capture-kit/kit.js `media()`):
 * `h264-high@1080p30` (decodingInfo), `webrtc:hevc@1080p30` (encodingInfo), `hevc:prefer-hardware` (WebCodecs).
 * {@link mediaConfigForKey} turns such a key back into the exact configuration the kit used, and
 * {@link mediaConfigKey} reduces a configuration a page passes to the same canonical form; only a configuration with
 * the same parameters (and nothing else: no audio, key system, HDR or scalability member) gets the part's answer.
 * Anything else goes to the browser unchanged.
 *
 * Superset rule (ADR 0008 section 2, lower-only): the wrapper always asks the browser first and only lowers its
 * answer ({@link lowerMediaAnswer}): `supported`, `smooth` and `powerEfficient` can go from true to false, never from
 * false to true, so the page is never told a configuration works that the host browser cannot run. Answers the part
 * stores as errors (the kit's `record` encodingInfo calls, which Chromium 159 rejects) are not answered by the
 * script either: the browser's own answer or exception stays.
 *
 * `HTMLMediaElement.canPlayType` and `MediaSource.isTypeSupported` are not touched: the GPU part has no answers for
 * them. The wrappers are plain functions; the script names itself with its `sourceURL` (overlay.ts).
 */

/** The media APIs the part answers. */
export const MEDIA_APIS = ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig'] as const;
export type MediaApi = (typeof MEDIA_APIS)[number];

/** The report field of one media API's answers. */
export const mediaField = (api: MediaApi): string => `gpu.video.${api}`;

/** The media API of a report field (`gpu.video.decodingInfo`), `undefined` for other fields. */
export function mediaApiOf(field: string): MediaApi | undefined {
  const m = /^gpu\.video\.([A-Za-z]+)$/.exec(field)?.[1];
  return m !== undefined && (MEDIA_APIS as readonly string[]).includes(m) ? (m as MediaApi) : undefined;
}

/** Capture kit 0.2.x, layer E: decode codecs, by key label. */
const DECODE_TYPES: Record<string, string> = {
  'h264-high': 'video/mp4; codecs="avc1.640028"',
  'hevc-main': 'video/mp4; codecs="hvc1.1.6.L120.90"',
  'hevc-main10': 'video/mp4; codecs="hvc1.2.4.L150.90"',
  'vp9-p0': 'video/webm; codecs="vp09.00.40.08"',
  'vp9-p2-10bit': 'video/webm; codecs="vp09.02.50.10"',
  'av1-main-8bit': 'video/mp4; codecs="av01.0.08M.08"',
  'av1-main-10bit': 'video/mp4; codecs="av01.0.13M.10"',
};
/** Capture kit layer E: the decode sizes (`<height>p<framerate>` -> width, height, framerate, bitrate). */
const DECODE_SIZES: Record<string, [number, number, number, number]> = {
  '1080p30': [1920, 1080, 30, 8e6],
  '2160p60': [3840, 2160, 60, 40e6],
};
/** Capture kit layer E: encode content types, by `<type>:<codec>`; every encode query is 1920x1080, 30 fps, 8 Mbit/s. */
const ENCODE_TYPES: Record<string, string> = {
  'webrtc:h264': 'video/H264',
  'webrtc:vp8': 'video/VP8',
  'webrtc:vp9': 'video/VP9',
  'webrtc:av1': 'video/AV1',
  'webrtc:hevc': 'video/H265',
  'record:vp9': 'video/webm;codecs=vp9',
  'record:h264': 'video/mp4;codecs=avc1.42E01F',
  'record:av1': 'video/mp4;codecs=av01.0.08M.08',
};
/** Capture kit layer E: WebCodecs codec strings, by label. */
const WEBCODECS_CODECS: Record<string, string> = {
  h264: 'avc1.640028',
  hevc: 'hvc1.1.6.L120.90',
  vp9: 'vp09.00.40.08',
  av1: 'av01.0.08M.08',
};
const HW = new Set(['prefer-hardware', 'prefer-software', 'no-preference']);

/** The configuration the capture kit passed for a part key, `undefined` for a key it does not ask. */
export function mediaConfigForKey(api: MediaApi, key: string): Record<string, unknown> | undefined {
  if (api === 'decodingInfo') {
    const m = /^(.+)@(\d+p\d+)$/.exec(key);
    const type = m ? DECODE_TYPES[m[1] as string] : undefined;
    const size = m ? DECODE_SIZES[m[2] as string] : undefined;
    if (!type || !size) return undefined;
    const [width, height, framerate, bitrate] = size;
    return { type: 'media-source', video: { contentType: type, width, height, bitrate, framerate } };
  }
  if (api === 'encodingInfo') {
    const m = /^((?:webrtc|record):[a-z0-9]+)@1080p30$/.exec(key);
    const contentType = m ? ENCODE_TYPES[m[1] as string] : undefined;
    if (!m || !contentType) return undefined;
    const type = (m[1] as string).split(':')[0];
    return { type, video: { contentType, width: 1920, height: 1080, bitrate: 8000000, framerate: 30 } };
  }
  const m = /^([a-z0-9]+):([a-z-]+)$/.exec(key);
  const codec = m ? WEBCODECS_CODECS[m[1] as string] : undefined;
  const hardwareAcceleration = m?.[2];
  if (!codec || !hardwareAcceleration || !HW.has(hardwareAcceleration)) return undefined;
  if (api === 'videoDecoderConfig') return { codec, codedWidth: 1920, codedHeight: 1080, hardwareAcceleration };
  return { codec, width: 1920, height: 1080, bitrate: 8e6, framerate: 30, hardwareAcceleration };
}

/**
 * The canonical form of a configuration for one API (`undefined` when it has members the part's answers do not
 * cover). Two configurations with the same canonical form ask the same question: content types compare with the
 * MIME type in lower case and the `codecs` list without quotes or spaces; numbers compare by value.
 * Self-contained (the GPU values script embeds its source): no references outside its body.
 */
export function mediaConfigKey(api: string, config: unknown): string | undefined {
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
  if (!isObj(config)) return undefined;
  /** The listed members, `undefined` when another member is set. */
  const pick = (o: Record<string, unknown>, allowed: readonly string[]) => {
    for (const k in o) if (!allowed.includes(k) && o[k] !== undefined) return undefined;
    return allowed.map((k) => o[k]);
  };
  const num = (x: unknown) => (x === undefined ? null : Number(x));
  const contentType = (s: unknown) => {
    if (typeof s !== 'string') return undefined;
    const [mime = '', ...rest] = s.split(';');
    const params: string[] = [];
    for (const p of rest) {
      if (!p.trim()) continue;
      const i = p.indexOf('=');
      if (i < 0) return undefined;
      const k = p.slice(0, i).trim().toLowerCase();
      let v = p.slice(i + 1).trim();
      if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      if (k === 'codecs')
        v = v
          .split(',')
          .map((c) => c.trim())
          .join(',');
      params.push(`${k}=${v}`);
    }
    return [mime.trim().toLowerCase(), ...params.sort()].join(';');
  };
  if (api === 'decodingInfo' || api === 'encodingInfo') {
    const top = pick(config, ['type', 'video']);
    if (!top || typeof top[0] !== 'string' || !isObj(top[1])) return undefined;
    const v = pick(top[1], ['contentType', 'width', 'height', 'bitrate', 'framerate']);
    const ct = v ? contentType(v[0]) : undefined;
    if (!v || ct === undefined) return undefined;
    return JSON.stringify([api, top[0], ct, num(v[1]), num(v[2]), num(v[3]), num(v[4])]);
  }
  if (api === 'videoDecoderConfig' || api === 'videoEncoderConfig') {
    const members =
      api === 'videoDecoderConfig'
        ? ['codec', 'codedWidth', 'codedHeight', 'hardwareAcceleration']
        : ['codec', 'width', 'height', 'bitrate', 'framerate', 'hardwareAcceleration'];
    const v = pick(config, members);
    if (!v || typeof v[0] !== 'string') return undefined;
    const hw = v[v.length - 1] ?? 'no-preference';
    return JSON.stringify([api, v[0], ...v.slice(1, -1).map(num), String(hw)]);
  }
  return undefined;
}

/**
 * The answer the page gets: the browser's answer `h`, lowered to the profile's `p` (lower-only, ADR 0008). For
 * `decodingInfo` / `encodingInfo` answers (`{ supported, smooth, powerEfficient }`) each flag is true only when the
 * browser and the profile both say true (an unsupported configuration is neither smooth nor power-efficient); for
 * WebCodecs (`supported` booleans) likewise. A profile answer that is not a capability (a stored error) leaves the
 * browser's answer. Self-contained (embedded in the script).
 */
export function lowerMediaAnswer(p: unknown, h: unknown): unknown {
  if (typeof p === 'boolean' && typeof h === 'boolean') return p && h;
  const info = (x: unknown): x is { supported: boolean; smooth?: unknown; powerEfficient?: unknown } =>
    typeof x === 'object' && x !== null && typeof (x as { supported?: unknown }).supported === 'boolean';
  if (!info(p) || !info(h)) return h;
  const supported = h.supported && p.supported;
  return {
    supported,
    smooth: supported && h.smooth === true && p.smooth !== false,
    powerEfficient: supported && h.powerEfficient === true && p.powerEfficient !== false,
  };
}

/** True when a part answer is one the script gives (not a stored error). */
export function isMediaAnswer(api: MediaApi, v: unknown): boolean {
  if (api === 'videoDecoderConfig' || api === 'videoEncoderConfig') return typeof v === 'boolean';
  return typeof v === 'object' && v !== null && typeof (v as { supported?: unknown }).supported === 'boolean';
}

/** Canonical configuration -> part answer, per API (what the script embeds). */
export type MediaOverlaySpec = Partial<Record<MediaApi, Record<string, unknown>>>;

export interface MediaSpecResult {
  spec: Record<string, unknown>;
  /** Part keys the script answers. */
  answered: string[];
  /** Part keys left to the browser, with why. */
  passedThrough: { key: string; reason: string }[];
}

/** The script's table for one API from the part's answers. */
export function buildMediaSpec(api: MediaApi, answers: Record<string, unknown>): MediaSpecResult {
  const spec: Record<string, unknown> = {};
  const answered: string[] = [];
  const passedThrough: MediaSpecResult['passedThrough'] = [];
  for (const [key, value] of Object.entries(answers)) {
    if (!isMediaAnswer(api, value)) {
      passedThrough.push({ key, reason: 'the part stores an error, not an answer: the browser answers' });
      continue;
    }
    const config = mediaConfigForKey(api, key);
    const canon = config ? mediaConfigKey(api, config) : undefined;
    if (canon === undefined) {
      passedThrough.push({ key, reason: 'not a capture-kit configuration: the configuration is not known' });
      continue;
    }
    spec[canon] = value;
    answered.push(key);
  }
  return { spec, answered, passedThrough };
}

/**
 * The media part of the GPU values script: wraps the four entry points in a page, iframe or worker realm.
 * Self-contained; `keyOf` is {@link mediaConfigKey} and `lower` {@link lowerMediaAnswer}.
 */
export function mediaOverlayRuntime(
  spec: MediaOverlaySpec,
  keyOf: (api: string, config: unknown) => string | undefined,
  lower: (p: unknown, h: unknown) => unknown,
): void {
  // biome-ignore lint/suspicious/noExplicitAny: the realm's global, typed loosely so the body runs in pages and workers
  const G = globalThis as any;
  // biome-ignore lint/suspicious/noExplicitAny: wrapped platform methods take and return anything
  type Fn = (this: any, ...args: any[]) => any;
  const replaceMethod = (owner: object | undefined, name: string, make: (orig: Fn) => Fn) => {
    if (!owner) return;
    const d = Object.getOwnPropertyDescriptor(owner, name);
    if (!d || typeof d.value !== 'function') return;
    Object.defineProperty(owner, name, { ...d, value: make(d.value) });
  };
  const profileAnswer = (api: string, config: unknown) => {
    const table = (spec as Record<string, Record<string, unknown> | undefined>)[api];
    if (!table) return undefined;
    let k: string | undefined;
    try {
      k = keyOf(api, config);
    } catch {
      k = undefined;
    }
    return k === undefined ? undefined : table[k];
  };
  /** A copy of the browser's answer object (same prototype, every member) with some members replaced. */
  const withValues = (real: object, values: Record<string, unknown>) =>
    Object.assign(Object.create(Object.getPrototypeOf(real)), real, values);
  const info = (api: 'decodingInfo' | 'encodingInfo') =>
    replaceMethod(G.MediaCapabilities?.prototype, api, (orig) =>
      api === 'decodingInfo'
        ? function decodingInfo(this: unknown, config: unknown) {
            return answer(api, orig.call(this, config), config);
          }
        : function encodingInfo(this: unknown, config: unknown) {
            return answer(api, orig.call(this, config), config);
          },
    );
  const answer = (api: string, result: unknown, config: unknown) => {
    const p = profileAnswer(api, config);
    if (p === undefined || !result || typeof (result as Promise<unknown>).then !== 'function') return result;
    return (result as Promise<Record<string, unknown>>).then((h) => {
      if (!h || typeof h !== 'object' || typeof h.supported !== 'boolean') return h;
      const v = lower(p, { supported: h.supported, smooth: h.smooth, powerEfficient: h.powerEfficient }) as Record<
        string,
        unknown
      >;
      return withValues(h, { supported: v.supported, smooth: v.smooth, powerEfficient: v.powerEfficient });
    });
  };
  if (spec.decodingInfo) info('decodingInfo');
  if (spec.encodingInfo) info('encodingInfo');
  const codecs = (Ctor: object | undefined, api: 'videoDecoderConfig' | 'videoEncoderConfig') =>
    replaceMethod(
      Ctor,
      'isConfigSupported',
      (orig) =>
        function isConfigSupported(this: unknown, config: unknown) {
          const result = orig.call(this, config);
          const p = profileAnswer(api, config);
          if (p === undefined || !result || typeof result.then !== 'function') return result;
          return result.then((h: Record<string, unknown>) =>
            h && typeof h === 'object' && typeof h.supported === 'boolean'
              ? withValues(h, { supported: lower(p, h.supported) })
              : h,
          );
        },
    );
  if (spec.videoDecoderConfig) codecs(G.VideoDecoder, 'videoDecoderConfig');
  if (spec.videoEncoderConfig) codecs(G.VideoEncoder, 'videoEncoderConfig');
}

/** Install source of the media part, for the GPU values script. */
export function mediaOverlaySource(spec: MediaOverlaySpec): string {
  return `(${mediaOverlayRuntime.toString()})(${JSON.stringify(spec)}, ${mediaConfigKey.toString()}, ${lowerMediaAnswer.toString()});`;
}

// ---------------------------------------------------------------------------------------------------------------
// Read-back.

/** Per API: part key -> the configuration to ask (the capture kit's). */
export type MediaReadbackPlan = Partial<Record<MediaApi, Record<string, Record<string, unknown>>>>;

/** The read-back plan for the given part keys; keys without a known configuration are left out. */
export function mediaReadbackPlan(keys: Partial<Record<string, readonly string[]>>): MediaReadbackPlan {
  const plan: MediaReadbackPlan = {};
  for (const api of MEDIA_APIS) {
    for (const key of keys[api] ?? []) {
      const config = mediaConfigForKey(api, key);
      if (!config) continue;
      plan[api] ??= {};
      plan[api][key] = config;
    }
  }
  return plan;
}

/**
 * Asks each planned configuration and stores the answer the way the capture kit does: `{ supported, smooth,
 * powerEfficient }` or `{ error }` for MediaCapabilities, `supported` or the error name for WebCodecs.
 * Self-contained (embedded in the GPU read-back expression).
 */
export async function mediaReadbackRuntime(
  plan: MediaReadbackPlan,
): Promise<Partial<Record<string, Record<string, unknown>>>> {
  // biome-ignore lint/suspicious/noExplicitAny: the realm's global
  const G = globalThis as any;
  const out: Partial<Record<string, Record<string, unknown>>> = {};
  for (const api of ['decodingInfo', 'encodingInfo'] as const) {
    const configs = plan[api];
    if (!configs) continue;
    const o: Record<string, unknown> = {};
    for (const [key, config] of Object.entries(configs)) {
      try {
        const i = await G.navigator.mediaCapabilities[api](config);
        o[key] = { supported: i.supported, smooth: i.smooth, powerEfficient: i.powerEfficient };
      } catch (e) {
        o[key] = { error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 160) };
      }
    }
    out[api] = o;
  }
  for (const [api, Ctor] of [
    ['videoDecoderConfig', G.VideoDecoder],
    ['videoEncoderConfig', G.VideoEncoder],
  ] as const) {
    const configs = plan[api];
    if (!configs) continue;
    const o: Record<string, unknown> = {};
    for (const [key, config] of Object.entries(configs)) {
      try {
        o[key] = (await Ctor.isConfigSupported(config)).supported;
      } catch (e) {
        o[key] = String((e as Error).name || e);
      }
    }
    out[api] = o;
  }
  return out;
}

/** The answers the page should read after the lower-only rule, per part key. */
export function expectedMediaValue(requested: unknown, host: unknown): unknown {
  if (!requested || typeof requested !== 'object' || !host || typeof host !== 'object') return host;
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(requested as object))
    out[k] = lowerMediaAnswer(p, (host as Record<string, unknown>)[k]);
  return out;
}

/**
 * One API's answers in a comparable form: answer objects as `{ supported, smooth, powerEfficient }` in that order
 * (the part files sort their keys), stored errors by error name (`TypeError`), not by message.
 */
export function normaliseMediaValue(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v as object).sort()) {
    const x = (v as Record<string, unknown>)[k];
    const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : undefined;
    if (o && typeof o.error === 'string') out[k] = { error: o.error.split(':')[0] };
    else if (o && 'supported' in o)
      out[k] = { supported: o.supported, smooth: o.smooth, powerEfficient: o.powerEfficient };
    else out[k] = x;
  }
  return out;
}

/** Part keys whose answer the page reads lowered from the profile's (what the host browser does not have). */
export function mediaLoweredKeys(requested: unknown, page: unknown): string[] {
  if (!requested || typeof requested !== 'object' || !page || typeof page !== 'object') return [];
  const out: string[] = [];
  for (const [k, p] of Object.entries(requested as object)) {
    const v = (page as Record<string, unknown>)[k];
    if (typeof p === 'boolean') {
      if (p && v === false) out.push(k);
      continue;
    }
    if (!p || typeof p !== 'object' || !v || typeof v !== 'object') continue;
    const flags = ['supported', 'smooth', 'powerEfficient'].filter(
      (f) => (p as Record<string, unknown>)[f] === true && (v as Record<string, unknown>)[f] === false,
    );
    if (flags.length) out.push(`${k} (${flags.join(', ')})`);
  }
  return out;
}

/** Report keys in the part that are per-browser alternatives (`chrome`, `edge`, `brave+chrome`). */
const PART_BROWSERS = new Set(['chrome', 'edge', 'brave', 'chromium', 'opera', 'firefox', 'safari']);

/**
 * One API's answers for a browser: a part value keyed by browser names (`{ edge: {...}, "brave+chrome": {...} }`) is
 * resolved to the alternative that names `browser`; `undefined` when there is none. Other values are returned as is.
 */
export function videoAnswersFor(value: unknown, browser: string | undefined): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const keys = Object.keys(value);
  const perBrowser = keys.length > 0 && keys.every((k) => k.split('+').every((b) => PART_BROWSERS.has(b)));
  if (!perBrowser) return value;
  const k = browser === undefined ? undefined : keys.find((x) => x.split('+').includes(browser));
  return k === undefined ? undefined : (value as Record<string, unknown>)[k];
}
