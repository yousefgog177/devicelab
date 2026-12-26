import { describe, expect, it } from 'vitest';
import {
  buildGpuOverlay,
  classifyGpuReadback,
  type GpuSubject,
  gpuReadbackExpression,
  gpuReadbackValue,
  lowerMediaAnswer,
  mediaConfigForKey,
  mediaConfigKey,
  mediaLoweredKeys,
  mediaReadbackKeys,
  planGpuMechanisms,
  planIdentityTier,
  videoAnswersFor,
} from '../src/index.js';
import { PILOT, part } from './helpers.js';

// Key order of the part files (sorted), which the browser's answers do not have.
const yes = { powerEfficient: true, smooth: true, supported: true };
const no = { powerEfficient: false, smooth: false, supported: false };
const RECORD_ERROR = {
  error:
    "TypeError: Failed to execute 'encodingInfo' on 'MediaCapabilities': The provided value 'record' is not a valid enum value of type MediaEncodingType.",
};

/** The profile's answers (the shapes and keys of the GPU part's `video`). */
const PROFILE_VIDEO = {
  decodingInfo: {
    'h264-high@1080p30': yes,
    'av1-main-10bit@2160p60': yes,
    'hevc-main@1080p30': { supported: true, smooth: true, powerEfficient: false },
  },
  encodingInfo: {
    'webrtc:h264@1080p30': { supported: true, smooth: true, powerEfficient: false },
    'webrtc:hevc@1080p30': no,
    'record:vp9@1080p30': RECORD_ERROR,
  },
  videoDecoderConfig: { 'hevc:prefer-hardware': true, 'hevc:prefer-software': false },
  videoEncoderConfig: { 'hevc:prefer-hardware': false, 'h264:prefer-hardware': true },
};

/**
 * A realm with fake MediaCapabilities and WebCodecs classes answering as the "host" browser: everything is supported,
 * smooth and power-efficient, except AV1 decode at 2160p60 (not smooth), H.264 hardware encode (unsupported) and the
 * `record` encoding type (rejected, as in Chromium 159).
 */
function mediaRealm() {
  const calls: string[] = [];
  const hostInfo = (c: { video: { contentType: string; height: number } }) =>
    c.video.contentType.includes('av01.0.13M.10') && c.video.height === 2160
      ? { supported: true, smooth: false, powerEfficient: true }
      : { ...yes };
  class MediaCapabilities {
    decodingInfo(c: { video: { contentType: string; height: number } }) {
      calls.push('decodingInfo');
      return Promise.resolve({ ...hostInfo(c), keySystemAccess: null, configuration: c });
    }
    encodingInfo(c: { type: string; video: { contentType: string; height: number } }) {
      calls.push('encodingInfo');
      if (c.type === 'record') return Promise.reject(new TypeError(RECORD_ERROR.error.slice('TypeError: '.length)));
      return Promise.resolve({ ...hostInfo(c), configuration: c });
    }
  }
  // The WebCodecs classes' static isConfigSupported, on plain objects.
  const VideoDecoder = {
    isConfigSupported(config: { codec: string }) {
      calls.push('VideoDecoder');
      return Promise.resolve({ supported: true, config });
    },
  };
  const VideoEncoder = {
    isConfigSupported(config: { codec: string; hardwareAcceleration?: string }) {
      calls.push('VideoEncoder');
      const supported = !(config.codec.startsWith('avc1') && config.hardwareAcceleration === 'prefer-hardware');
      return Promise.resolve({ supported, config });
    },
  };
  const realm = {
    MediaCapabilities,
    VideoDecoder,
    VideoEncoder,
    navigator: { mediaCapabilities: new MediaCapabilities() },
  };
  return { realm, calls };
}

const overlay = buildGpuOverlay(
  Object.entries(PROFILE_VIDEO).map(([api, value]) => ({ field: `gpu.video.${api}`, value })),
);

function install() {
  const f = mediaRealm();
  new Function('globalThis', overlay.source)(f.realm);
  return f;
}

const decode = (contentType: string, width = 1920, height = 1080, framerate = 30, bitrate = 8e6) => ({
  type: 'media-source',
  video: { contentType, width, height, bitrate, framerate },
});

describe('video configurations of the part', () => {
  it('turns part keys back into the capture kit configurations', () => {
    expect(mediaConfigForKey('decodingInfo', 'av1-main-10bit@2160p60')).toEqual(
      decode('video/mp4; codecs="av01.0.13M.10"', 3840, 2160, 60, 40e6),
    );
    expect(mediaConfigForKey('encodingInfo', 'webrtc:hevc@1080p30')).toEqual({
      type: 'webrtc',
      video: { contentType: 'video/H265', width: 1920, height: 1080, bitrate: 8e6, framerate: 30 },
    });
    expect(mediaConfigForKey('videoDecoderConfig', 'hevc:prefer-software')).toEqual({
      codec: 'hvc1.1.6.L120.90',
      codedWidth: 1920,
      codedHeight: 1080,
      hardwareAcceleration: 'prefer-software',
    });
    expect(mediaConfigForKey('decodingInfo', 'h264-high@720p30')).toBeUndefined();
    expect(mediaConfigForKey('videoEncoderConfig', 'theora:prefer-hardware')).toBeUndefined();
  });

  it('compares configurations by value, not by spelling, and only with the measured members', () => {
    const k = mediaConfigKey('decodingInfo', decode('video/mp4; codecs="avc1.640028"'));
    expect(k).toBeTypeOf('string');
    expect(mediaConfigKey('decodingInfo', decode('VIDEO/MP4;codecs=avc1.640028'))).toBe(k);
    expect(mediaConfigKey('decodingInfo', { ...decode('video/mp4; codecs="avc1.640028"'), audio: undefined })).toBe(k);
    // A different bitrate, an audio track, a key system or HDR metadata is another question.
    expect(mediaConfigKey('decodingInfo', decode('video/mp4; codecs="avc1.640028"', 1920, 1080, 30, 4e6))).not.toBe(k);
    const withAudio = { ...decode('video/mp4; codecs="avc1.640028"'), audio: { contentType: 'audio/mp4' } };
    expect(mediaConfigKey('decodingInfo', withAudio)).toBeUndefined();
    const hdr = decode('video/mp4; codecs="avc1.640028"');
    expect(mediaConfigKey('decodingInfo', { ...hdr, video: { ...hdr.video, hdrMetadataType: 'smpteSt2086' } })).toBe(
      undefined,
    );
    expect(mediaConfigKey('encodingInfo', decode('video/mp4; codecs="avc1.640028"'))).not.toBe(k);
    // WebCodecs: the default hardwareAcceleration (no-preference) is not one the part answers.
    const hw = {
      codec: 'hvc1.1.6.L120.90',
      codedWidth: 1920,
      codedHeight: 1080,
      hardwareAcceleration: 'prefer-hardware',
    };
    expect(mediaConfigKey('videoDecoderConfig', hw)).toBe(
      mediaConfigKey('videoDecoderConfig', mediaConfigForKey('videoDecoderConfig', 'hevc:prefer-hardware')),
    );
    const { hardwareAcceleration: _, ...noPref } = hw;
    expect(mediaConfigKey('videoDecoderConfig', noPref)).not.toBe(mediaConfigKey('videoDecoderConfig', hw));
    expect(mediaConfigKey('videoDecoderConfig', { ...hw, optimizeForLatency: true })).toBeUndefined();
    expect(mediaConfigKey('decodingInfo', null)).toBeUndefined();
  });

  it('only lowers answers: true can become false, never the other way', () => {
    expect(lowerMediaAnswer(no, yes)).toEqual(no);
    expect(lowerMediaAnswer(yes, no)).toEqual(no);
    expect(lowerMediaAnswer({ supported: true, smooth: true, powerEfficient: false }, yes)).toEqual({
      supported: true,
      smooth: true,
      powerEfficient: false,
    });
    expect(lowerMediaAnswer(yes, { supported: true, smooth: false, powerEfficient: true })).toEqual({
      supported: true,
      smooth: false,
      powerEfficient: true,
    });
    expect(lowerMediaAnswer(true, false)).toBe(false);
    expect(lowerMediaAnswer(false, true)).toBe(false);
    // A stored error is not an answer: the browser's stays.
    expect(lowerMediaAnswer(RECORD_ERROR, yes)).toEqual(yes);
  });

  it('resolves per-browser alternatives of a part value', () => {
    const v = { edge: { a: 1 }, 'brave+chrome': { a: 2 } };
    expect(videoAnswersFor(v, 'edge')).toEqual({ a: 1 });
    expect(videoAnswersFor(v, 'chrome')).toEqual({ a: 2 });
    expect(videoAnswersFor(v, 'firefox')).toBeUndefined();
    expect(videoAnswersFor({ 'h264:prefer-hardware': true }, 'edge')).toEqual({ 'h264:prefer-hardware': true });
  });
});

describe('the video answers of the GPU values script', () => {
  it('delivers the four API fields and leaves stored errors to the browser', () => {
    expect(overlay.fields).toEqual([
      'gpu.video.decodingInfo',
      'gpu.video.encodingInfo',
      'gpu.video.videoDecoderConfig',
      'gpu.video.videoEncoderConfig',
    ]);
    expect(overlay.media?.['gpu.video.encodingInfo']?.passedThrough).toEqual([
      { key: 'record:vp9@1080p30', reason: expect.stringMatching(/error/) },
    ]);
    expect(overlay.source).not.toMatch(/toString\s*=|Function\.prototype\.toString|\[native code\]/);
    expect(overlay.source).toMatch(/sourceURL=devicelab-gpu-profile-values\.js/);
  });

  it('answers listed decodingInfo configurations from the part, lowered to the browser answer', async () => {
    const { realm, calls } = install();
    const mc = realm.navigator.mediaCapabilities;
    // Profile powerEfficient false, browser true: lowered.
    const hevc = await mc.decodingInfo(decode('video/mp4; codecs="hvc1.1.6.L120.90"'));
    expect(hevc).toMatchObject({ supported: true, smooth: true, powerEfficient: false, keySystemAccess: null });
    expect(hevc.configuration).toEqual(decode('video/mp4; codecs="hvc1.1.6.L120.90"'));
    // Profile smooth true, browser false: the browser's false stays (never raised).
    const av1 = await mc.decodingInfo(decode('video/mp4; codecs="av01.0.13M.10"', 3840, 2160, 60, 40e6));
    expect(av1).toMatchObject({ supported: true, smooth: false, powerEfficient: true });
    // Not a listed configuration (another bitrate): the browser answer, unchanged.
    const other = await mc.decodingInfo(decode('video/mp4; codecs="hvc1.1.6.L120.90"', 1920, 1080, 30, 4e6));
    expect(other).toMatchObject(yes);
    // The browser is always asked first.
    expect(calls.filter((c) => c === 'decodingInfo')).toHaveLength(3);
  });

  it('lowers encodingInfo and keeps the browser exception for configurations stored as errors', async () => {
    const { realm } = install();
    const mc = realm.navigator.mediaCapabilities;
    const enc = (type: string, contentType: string) => ({
      type,
      video: { contentType, width: 1920, height: 1080, bitrate: 8000000, framerate: 30 },
    });
    expect(await mc.encodingInfo(enc('webrtc', 'video/H265'))).toMatchObject(no);
    expect(await mc.encodingInfo(enc('webrtc', 'video/h264'))).toMatchObject({
      supported: true,
      smooth: true,
      powerEfficient: false,
    });
    await expect(mc.encodingInfo(enc('record', 'video/webm;codecs=vp9'))).rejects.toBeInstanceOf(TypeError);
  });

  it('lowers VideoDecoder / VideoEncoder.isConfigSupported and passes other configurations through', async () => {
    const { realm } = install();
    const dec = (hardwareAcceleration?: string) => ({
      codec: 'hvc1.1.6.L120.90',
      codedWidth: 1920,
      codedHeight: 1080,
      ...(hardwareAcceleration ? { hardwareAcceleration } : {}),
    });
    expect(await realm.VideoDecoder.isConfigSupported(dec('prefer-software'))).toEqual({
      supported: false,
      config: dec('prefer-software'),
    });
    expect((await realm.VideoDecoder.isConfigSupported(dec('prefer-hardware'))).supported).toBe(true);
    expect((await realm.VideoDecoder.isConfigSupported(dec())).supported).toBe(true);
    const enc = (codec: string, hardwareAcceleration: string) => ({
      codec,
      width: 1920,
      height: 1080,
      bitrate: 8e6,
      framerate: 30,
      hardwareAcceleration,
    });
    expect((await realm.VideoEncoder.isConfigSupported(enc('hvc1.1.6.L120.90', 'prefer-hardware'))).supported).toBe(
      false,
    );
    // The profile says true, the browser false: false (host-limited).
    expect((await realm.VideoEncoder.isConfigSupported(enc('avc1.640028', 'prefer-hardware'))).supported).toBe(false);
  });
});

describe('video read-back', () => {
  const keys = mediaReadbackKeys(
    Object.entries(PROFILE_VIDEO).map(([api, requested]) => ({ field: `gpu.video.${api}`, requested })),
  );
  const fields = Object.keys(PROFILE_VIDEO).map((api) => `gpu.video.${api}`);
  const read = async (installScript: boolean) => {
    const f = mediaRealm();
    if (installScript) new Function('globalThis', overlay.source)(f.realm);
    return (await new Function('globalThis', `return ${gpuReadbackExpression(fields, {}, keys)}`)(f.realm)) as Record<
      string,
      unknown
    >;
  };

  it('asks the capture kit configurations of the profile keys, in the shapes the part stores', async () => {
    const host = await read(false);
    expect(gpuReadbackValue(host, 'gpu.video.decodingInfo', PROFILE_VIDEO.decodingInfo)).toEqual({
      'h264-high@1080p30': yes,
      'av1-main-10bit@2160p60': { supported: true, smooth: false, powerEfficient: true },
      'hevc-main@1080p30': yes,
    });
    expect(gpuReadbackValue(host, 'gpu.video.encodingInfo', PROFILE_VIDEO.encodingInfo)).toMatchObject({
      'webrtc:hevc@1080p30': yes,
      'record:vp9@1080p30': { error: expect.stringMatching(/^TypeError: /) },
    });
  });

  it('classifies the page answers: profile, host-limited, mismatch', async () => {
    const page = await read(true);
    const host = await read(false);
    const verdict = (api: keyof typeof PROFILE_VIDEO) => {
      const field = `gpu.video.${api}`;
      const p = gpuReadbackValue(page, field, PROFILE_VIDEO[api]);
      return classifyGpuReadback(field, PROFILE_VIDEO[api], p, gpuReadbackValue(host, field, PROFILE_VIDEO[api]));
    };
    // Every lowered answer matches the profile; the stored error matches by name.
    expect(verdict('encodingInfo').kind).toBe('match');
    expect(verdict('videoDecoderConfig').kind).toBe('match');
    // AV1 2160p60 is not smooth on the host, H.264 hardware encode not supported: host-limited.
    expect(verdict('decodingInfo').kind).toBe('host-limited');
    expect(verdict('videoEncoderConfig').kind).toBe('host-limited');
    const p = gpuReadbackValue(page, 'gpu.video.decodingInfo', PROFILE_VIDEO.decodingInfo);
    expect(mediaLoweredKeys(PROFILE_VIDEO.decodingInfo, p)).toEqual(['av1-main-10bit@2160p60 (smooth)']);
    // Without the script the page reads the browser's answers: more than the profile, a mismatch.
    const unpatched = classifyGpuReadback(
      'gpu.video.encodingInfo',
      PROFILE_VIDEO.encodingInfo,
      gpuReadbackValue(host, 'gpu.video.encodingInfo', PROFILE_VIDEO.encodingInfo),
      gpuReadbackValue(host, 'gpu.video.encodingInfo', PROFILE_VIDEO.encodingInfo),
    );
    expect(unpatched.kind).toBe('mismatch');
  });
});

describe('video entries of the identity-tier plan', () => {
  const host = (): GpuSubject => ({
    part: part('nvidia-rtx-5070-ti'),
    driver: PILOT.driver,
    os: PILOT.os,
    backend: 'd3d11',
    d3d11FeatureLevel: '12.1',
  });

  it('keeps the browser answers when the host part has the same ones', () => {
    const plan = planIdentityTier({ ...host(), part: part('nvidia-rtx-5060-ti') }, host());
    const e = plan.entries.find((x) => x.field === 'gpu.video.decodingInfo');
    expect(e).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
    expect(plan.entries.find((x) => x.field === 'gpu.video.capabilities')).toBeUndefined();
  });

  it('reports the part answers through the script; answers the host part lacks are host-limited', () => {
    const profile = { ...host(), part: structuredClone(part('nvidia-rtx-5080')) };
    const hostPart = structuredClone(part('nvidia-rtx-5070-ti'));
    const video = hostPart.data.video as Record<string, Record<string, unknown>>;
    (video.videoEncoderConfig as Record<string, unknown>)['av1:prefer-hardware'] = false;
    (profile.part.data.video as Record<string, Record<string, unknown>>).decodingInfo = {
      ...(profile.part.data.video as Record<string, Record<string, unknown>>).decodingInfo,
      'h264-high@1080p30': { supported: true, smooth: true, powerEfficient: false },
    };
    const plan = planIdentityTier(profile, { ...host(), part: hostPart });
    const enc = plan.entries.find((x) => x.field === 'gpu.video.videoEncoderConfig');
    expect(enc).toMatchObject({
      mechanism: 'script-override',
      via: 'script-override:VideoEncoder.isConfigSupported',
      expected: 'approximate',
      reason: { code: 'host-limited', detail: expect.stringContaining('av1:prefer-hardware') },
      delegatedTo: '@devicelab/instrumentation',
      // The RTX 5080 part's video answers are inferred from the measured RTX 5070 Ti (same NVENC / NVDEC generation).
      basis: 'inferred',
    });
    expect((enc?.applied as Record<string, unknown> | undefined)?.['av1:prefer-hardware']).toBe(false);
    expect(plan.entries.find((x) => x.field === 'gpu.video.decodingInfo')).toMatchObject({
      expected: 'reported',
      mechanism: 'script-override',
    });
    expect(plan.scriptOverlay.map((v) => v.field)).toEqual(
      expect.arrayContaining(['gpu.video.decodingInfo', 'gpu.video.videoEncoderConfig']),
    );
    // Not page-visible: the host's video engine.
    expect(plan.entries.find((x) => x.field === 'gpu.video.systemInfoVideoDecoding')).toMatchObject({
      mechanism: 'host',
      expected: 'approximate',
    });
  });

  it("picks the browser's alternative of a per-browser part value", () => {
    const profile = structuredClone(part('nvidia-rtx-5070-ti'));
    const video = profile.data.video as Record<string, unknown>;
    video.encodingInfo = { edge: { 'webrtc:hevc@1080p30': no }, 'brave+chrome': { 'webrtc:hevc@1080p30': yes } };
    const input = (name: string) =>
      planGpuMechanisms({
        profileGpu: { part: profile, backend: 'd3d11' },
        hostGpu: undefined,
        browser: { family: 'chromium', name, major: 159 },
        os: 'windows',
      });
    const field = (name: string) => input(name).entries.find((x) => x.field === 'gpu.video.encodingInfo');
    expect(field('edge')?.requested).toEqual({ 'webrtc:hevc@1080p30': no });
    expect(field('chrome')?.requested).toEqual({ 'webrtc:hevc@1080p30': yes });
    expect(field('opera')).toMatchObject({ expected: 'unsupported', reason: { code: 'unknown-input' } });
  });
});
