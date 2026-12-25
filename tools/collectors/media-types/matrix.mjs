// media-types collector: the codec probe matrix (about 600 configurations), generated deterministically.
// Each configuration has a stable id, the API it exercises and the exact arguments the probe page passes.

// Codec strings with what they denote (for readers; the models parse the strings themselves).
export const VIDEO_CODECS = [
  ['avc1.42E01E', 'H.264 Constrained Baseline, level 3.0'],
  ['avc1.42001E', 'H.264 Baseline, level 3.0'],
  ['avc1.4D401F', 'H.264 Main (constraint_set1), level 3.1'],
  ['avc1.4D0028', 'H.264 Main, level 4.0'],
  ['avc1.64001F', 'H.264 High, level 3.1'],
  ['avc1.640028', 'H.264 High, level 4.0'],
  ['avc1.640033', 'H.264 High, level 5.1'],
  ['avc1.64003E', 'H.264 High, level 6.2'],
  ['avc1.640063', 'H.264 High, invalid level 0x63'],
  ['avc1.580028', 'H.264 Extended, level 4.0'],
  ['avc1.6E0028', 'H.264 High 10, level 4.0'],
  ['avc1.7A0028', 'H.264 High 4:2:2, level 4.0'],
  ['avc1.F40028', 'H.264 High 4:4:4 Predictive, level 4.0'],
  ['avc3.640028', 'H.264 High, level 4.0, in-band parameter sets'],
  ['avc1', 'H.264, ambiguous (no profile/level)'],
  ['hvc1.1.6.L93.B0', 'HEVC Main, level 3.1'],
  ['hvc1.1.6.L120.90', 'HEVC Main, level 4.0'],
  ['hev1.1.6.L120.90', 'HEVC Main, level 4.0, in-band parameter sets'],
  ['hvc1.1.6.L150.90', 'HEVC Main, level 5.0'],
  ['hvc1.2.4.L153.B0', 'HEVC Main 10, level 5.1'],
  ['vp8', 'VP8'],
  ['vp8.0', 'VP8'],
  ['vp9', 'VP9, legacy string (no profile)'],
  ['vp9.0', 'VP9, legacy string (no profile)'],
  ['vp09.00.10.08', 'VP9 profile 0, level 1.0, 8-bit'],
  ['vp09.00.40.08', 'VP9 profile 0, level 4.0, 8-bit'],
  ['vp09.00.51.08', 'VP9 profile 0, level 5.1, 8-bit'],
  ['vp09.01.20.08.02', 'VP9 profile 1, level 2.0, 8-bit, 4:2:2'],
  ['vp09.02.10.10', 'VP9 profile 2, level 1.0, 10-bit'],
  ['vp09.02.51.10.01.09.16.09.00', 'VP9 profile 2, level 5.1, 10-bit, BT.2020 PQ'],
  ['av01.0.04M.08', 'AV1 Main, level 3.0, 8-bit'],
  ['av01.0.08M.08', 'AV1 Main, level 4.0, 8-bit'],
  ['av01.0.12M.10', 'AV1 Main, level 5.0, 10-bit'],
  ['av01.0.13M.10.0.110.09.16.09.0', 'AV1 Main, level 5.1, 10-bit, BT.2020 PQ'],
  ['av01.1.08M.08', 'AV1 High (4:4:4), level 4.0, 8-bit'],
  ['av01.2.08M.12', 'AV1 Professional, level 4.0, 12-bit'],
  ['dvh1.05.06', 'Dolby Vision profile 5 (HEVC), level 6'],
  ['dvh1.08.06', 'Dolby Vision profile 8 (HEVC), level 6'],
  ['dav1.10.06', 'Dolby Vision profile 10 (AV1), level 6'],
  ['theora', 'Theora'],
  ['mp4v.20.8', 'MPEG-4 Part 2 Visual'],
];

export const AUDIO_CODECS = [
  ['mp4a.40.2', 'AAC-LC'],
  ['mp4a.40.02', 'AAC-LC (leading zero)'],
  ['mp4a.40.5', 'HE-AAC v1'],
  ['mp4a.40.05', 'HE-AAC v1 (leading zero)'],
  ['mp4a.40.29', 'HE-AAC v2'],
  ['mp4a.40', 'AAC, ambiguous'],
  ['mp4a.40.42', 'xHE-AAC (USAC)'],
  ['mp4a.66', 'MPEG-2 AAC Main'],
  ['mp4a.67', 'MPEG-2 AAC-LC'],
  ['mp4a.69', 'MPEG-2 audio (MP3) in MP4'],
  ['mp4a.6B', 'MPEG-1 audio (MP3) in MP4'],
  ['mp4a.40.34', 'MP3 (MPEG-4 object type 34)'],
  ['mp3', 'MP3'],
  ['opus', 'Opus'],
  ['Opus', 'Opus (MP4 4CC spelling)'],
  ['vorbis', 'Vorbis'],
  ['flac', 'FLAC'],
  ['fLaC', 'FLAC (MP4 4CC spelling)'],
  ['ac-3', 'Dolby Digital (AC-3)'],
  ['mp4a.a5', 'AC-3 (MPEG-4 object type)'],
  ['ec-3', 'Dolby Digital Plus (E-AC-3)'],
  ['mp4a.a6', 'E-AC-3 (MPEG-4 object type)'],
  ['ac-4.02.01.00', 'Dolby AC-4'],
  ['dtsc', 'DTS Core'],
  ['dtsx', 'DTS:X profile 2'],
  ['mhm1.0x0D', 'MPEG-H 3D Audio'],
  ['iamf.000.000.Opus', 'IAMF with Opus substreams'],
  ['alac', 'Apple Lossless'],
  ['1', 'PCM (WAV format tag 1)'],
  ['pcm', 'PCM (Matroska codec string used by Gecko)'],
];

export const BARE_CONTAINERS = [
  'video/mp4', 'audio/mp4', 'video/webm', 'audio/webm', 'video/ogg', 'audio/ogg', 'application/ogg',
  'audio/wav', 'audio/wave', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/x-mp3', 'audio/aac',
  'audio/x-aac', 'audio/aacp', 'audio/flac', 'audio/x-flac', 'video/x-matroska', 'video/matroska',
  'audio/x-matroska', 'audio/matroska', 'video/quicktime', 'video/x-m4v', 'audio/x-m4a', 'video/3gpp',
  'video/mp2t', 'application/x-mpegurl', 'application/vnd.apple.mpegurl', 'audio/mpegurl',
  'application/octet-stream', 'video/x-msvideo', 'video/x-flv', 'audio/x-ms-wma', 'image/png',
];

const VIDEO_CONTAINERS_FOR_CTP = ['video/mp4', 'video/webm', 'video/x-matroska'];
const AUDIO_CONTAINERS_FOR_CTP = ['audio/mp4', 'audio/webm', 'audio/ogg'];
const MKV_AUDIO = ['mp4a.40.2', 'opus', 'vorbis', 'mp3', 'mp4a.40.34', 'flac', 'pcm', 'ac-3'];

const ctype = (mime, codecs) => (codecs ? `${mime}; codecs="${codecs}"` : mime);

// Natural container for a codec string, used by MediaCapabilities and EME entries.
export function containerFor(codec, kind) {
  if (kind === 'video') {
    if (/^(vp8|vp9|vp8\.0|vp9\.0)$/.test(codec)) return 'video/webm';
    return 'video/mp4';
  }
  if (['opus', 'vorbis'].includes(codec)) return 'audio/webm';
  return 'audio/mp4';
}

const pad = (n) => String(n).padStart(4, '0');

export function buildMatrix() {
  const out = [];
  const add = (prefix, api, args, note) => {
    const n = out.filter((c) => c.id.startsWith(prefix + '-')).length + 1;
    out.push({ id: `${prefix}-${pad(n)}`, api, args, ...(note ? { note } : {}) });
  };

  // A. HTMLMediaElement.canPlayType
  for (const m of BARE_CONTAINERS) add('ctp', 'canPlayType', { type: m });
  for (const [c, d] of VIDEO_CODECS) for (const m of VIDEO_CONTAINERS_FOR_CTP) add('ctp', 'canPlayType', { type: ctype(m, c) }, d);
  for (const [c, d] of AUDIO_CODECS) for (const m of AUDIO_CONTAINERS_FOR_CTP) add('ctp', 'canPlayType', { type: ctype(m, c) }, d);
  for (const c of MKV_AUDIO) add('ctp', 'canPlayType', { type: ctype('audio/x-matroska', c) });
  const specials = [
    ['video/mp4', 'avc1.42E01E, mp4a.40.2'], ['video/mp4', 'avc1.640028, mp4a.40.2'], ['video/mp4', 'av01.0.08M.08, opus'],
    ['video/mp4', 'hvc1.1.6.L120.90, mp4a.40.2'], ['video/mp4', 'vp09.00.40.08, opus'], ['video/mp4', 'avc1.640028, ec-3'],
    ['video/webm', 'vp8, vorbis'], ['video/webm', 'vp9, opus'], ['video/webm', 'av01.0.08M.08, opus'],
    ['video/webm', 'vp8, mp4a.40.2'], ['video/ogg', 'theora'], ['video/ogg', 'vp8'], ['video/ogg', 'theora, vorbis'],
    ['application/ogg', 'opus'], ['audio/wav', '1'], ['audio/wav', '3'], ['audio/wav', '6'], ['audio/wav', '7'],
    ['audio/wav', '2'], ['audio/mpeg', 'mp3'], ['audio/mpeg', 'mp4a.40.2'], ['audio/aac', 'aac'],
    ['audio/flac', 'flac'], ['audio/flac', 'opus'], ['video/quicktime', 'avc1.42E01E'], ['video/quicktime', 'hvc1.1.6.L120.90'],
    ['video/x-m4v', 'avc1.42E01E'], ['audio/x-m4a', 'mp4a.40.2'], ['video/3gpp', 'avc1.42E01E, mp4a.40.2'],
    ['video/mp2t', 'avc1.42E01E, mp4a.40.2'], ['application/x-mpegurl', 'avc1.42E01E, mp4a.40.2'],
    ['application/vnd.apple.mpegurl', 'avc1.640028, mp4a.40.2'], ['VIDEO/MP4', 'avc1.42E01E'], ['video/mp4', 'AVC1.42E01E'],
  ];
  for (const [m, c] of specials) add('ctp', 'canPlayType', { type: ctype(m, c) });

  // B. MediaSource.isTypeSupported
  const mse = [
    ['video/mp4', null], ['video/webm', null], ['audio/mp4', null], ['audio/webm', null],
    ...['avc1.42E01E', 'avc1.640028', 'avc1.6E0028', 'hvc1.1.6.L120.90', 'hvc1.2.4.L153.B0', 'av01.0.08M.08', 'vp09.00.40.08', 'dvh1.05.06', 'avc1'].map((c) => ['video/mp4', c]),
    ...['mp4a.40.2', 'mp4a.40.5', 'mp4a.40.42', 'flac', 'opus', 'mp3', 'ac-3', 'ec-3'].map((c) => ['audio/mp4', c]),
    ...['vp8', 'vp9', 'vp09.00.40.08', 'av01.0.08M.08', 'opus', 'vorbis'].map((c) => ['video/webm', c]),
    ['audio/webm', 'opus'], ['audio/mpeg', null], ['audio/aac', null], ['video/mp2t', 'avc1.42E01E, mp4a.40.2'],
    ['video/x-matroska', 'avc1.42E01E'], ['video/ogg', 'vp8'], ['audio/ogg', 'opus'], ['audio/flac', null],
  ];
  for (const [m, c] of mse) add('mse', 'MediaSource.isTypeSupported', { type: ctype(m, c) });

  // C. MediaCapabilities.decodingInfo
  const RES = [
    { width: 640, height: 360, framerate: 30, bitrate: 1000000 },
    { width: 1280, height: 720, framerate: 30, bitrate: 2500000 },
    { width: 1920, height: 1080, framerate: 30, bitrate: 5000000 },
    { width: 1920, height: 1080, framerate: 60, bitrate: 8000000 },
    { width: 3840, height: 2160, framerate: 30, bitrate: 20000000 },
    { width: 3840, height: 2160, framerate: 60, bitrate: 35000000 },
  ];
  const DI_VIDEO = ['avc1.42E01E', 'avc1.4D401F', 'avc1.640028', 'avc1.640033', 'hvc1.1.6.L120.90', 'hvc1.2.4.L153.B0',
    'vp8', 'vp09.00.40.08', 'vp09.02.10.10', 'av01.0.08M.08', 'av01.0.12M.10', 'dvh1.05.06'];
  for (const c of DI_VIDEO) for (const r of RES) {
    add('dec', 'MediaCapabilities.decodingInfo', { type: 'file', video: { contentType: ctype(containerFor(c, 'video'), c), ...r } });
  }
  for (const c of DI_VIDEO) for (const r of [RES[2], RES[5]]) {
    add('dec', 'MediaCapabilities.decodingInfo', { type: 'media-source', video: { contentType: ctype(containerFor(c, 'video'), c), ...r } });
  }
  const DI_AUDIO = ['mp4a.40.2', 'mp4a.40.5', 'mp4a.40.29', 'mp4a.40.42', 'mp4a.40', 'mp3', 'opus', 'vorbis', 'flac', 'ac-3', 'ec-3', 'alac'];
  for (const t of ['file', 'media-source']) for (const c of DI_AUDIO) {
    add('dec', 'MediaCapabilities.decodingInfo', { type: t, audio: { contentType: ctype(containerFor(c, 'audio'), c), channels: '2', bitrate: 128000, samplerate: 48000 } });
  }
  const HDR = [
    ['vp09.02.51.10.01.09.16.09.00', 'pq', 'rec2020', 'smpteSt2086'], ['av01.0.13M.10.0.110.09.16.09.0', 'pq', 'rec2020', 'smpteSt2086'],
    ['hvc1.2.4.L153.B0', 'pq', 'rec2020', 'smpteSt2086'], ['hvc1.2.4.L153.B0', 'hlg', 'rec2020', null],
    ['dvh1.05.06', 'pq', 'rec2020', 'smpteSt2094-10'], ['hvc1.2.4.L153.B0', 'pq', 'rec2020', 'smpteSt2094-40'],
    ['vp09.02.51.10.01.09.16.09.00', 'srgb', 'srgb', null], ['av01.0.12M.10', 'pq', 'p3', 'smpteSt2086'],
  ];
  for (const [c, tf, cg, md] of HDR) {
    add('dec', 'MediaCapabilities.decodingInfo', { type: 'file', video: { contentType: ctype(containerFor(c, 'video'), c), ...RES[4], transferFunction: tf, colorGamut: cg, ...(md ? { hdrMetadataType: md } : {}) } });
  }
  const RTC_V = ['video/VP8', 'video/VP9', 'video/H264; profile-level-id=42e01f; packetization-mode=1', 'video/AV1', 'video/H265'];
  for (const v of RTC_V) for (const r of [RES[1], RES[2]]) add('dec', 'MediaCapabilities.decodingInfo', { type: 'webrtc', video: { contentType: v, ...r } });
  for (const a of ['audio/opus', 'audio/PCMU', 'audio/G722', 'audio/red']) add('dec', 'MediaCapabilities.decodingInfo', { type: 'webrtc', audio: { contentType: a } });
  const EME_DI = [
    ['org.w3.clearkey', 'video/mp4; codecs="avc1.42E01E"', 'audio/mp4; codecs="mp4a.40.2"'],
    ['org.w3.clearkey', 'video/webm; codecs="vp09.00.40.08"', 'audio/webm; codecs="opus"'],
    ['com.widevine.alpha', 'video/mp4; codecs="avc1.640028"', 'audio/mp4; codecs="mp4a.40.2"'],
    ['com.widevine.alpha', 'video/webm; codecs="vp09.00.40.08"', 'audio/webm; codecs="opus"'],
    ['com.microsoft.playready.recommendation', 'video/mp4; codecs="avc1.640028"', 'audio/mp4; codecs="mp4a.40.2"'],
    ['com.apple.fps', 'video/mp4; codecs="avc1.640028"', 'audio/mp4; codecs="mp4a.40.2"'],
  ];
  for (const [ks, v, a] of EME_DI) {
    add('dec', 'MediaCapabilities.decodingInfo', { type: 'media-source', video: { contentType: v, ...RES[2] }, audio: { contentType: a, channels: '2', bitrate: 128000, samplerate: 48000 }, keySystemConfiguration: { keySystem: ks } });
  }

  // D. MediaCapabilities.encodingInfo
  const REC_V = ['video/webm; codecs="vp8"', 'video/webm; codecs="vp9"', 'video/webm; codecs="av01.0.08M.08"', 'video/mp4; codecs="avc1.42E01E"', 'video/mp4; codecs="avc1.640028"', 'video/mp4; codecs="hvc1.1.6.L120.90"'];
  for (const v of REC_V) for (const r of [RES[1], RES[2]]) add('enc', 'MediaCapabilities.encodingInfo', { type: 'record', video: { contentType: v, ...r } });
  for (const a of ['audio/webm; codecs="opus"', 'audio/mp4; codecs="mp4a.40.2"', 'audio/ogg; codecs="opus"']) {
    add('enc', 'MediaCapabilities.encodingInfo', { type: 'record', audio: { contentType: a, channels: '2', bitrate: 128000, samplerate: 48000 } });
  }
  for (const v of RTC_V) for (const r of [RES[1], RES[2]]) add('enc', 'MediaCapabilities.encodingInfo', { type: 'webrtc', video: { contentType: v, ...r } });
  for (const v of ['video/VP9', 'video/AV1']) add('enc', 'MediaCapabilities.encodingInfo', { type: 'webrtc', video: { contentType: v, ...RES[2], scalabilityMode: 'L1T3' } });
  for (const a of ['audio/opus', 'audio/PCMU']) add('enc', 'MediaCapabilities.encodingInfo', { type: 'webrtc', audio: { contentType: a } });

  // E. WebCodecs
  const VD = ['avc1.42E01E', 'avc1.640028', 'avc1.640033', 'avc1.6E0028', 'avc1', 'hvc1.1.6.L120.90', 'hev1.1.6.L120.90', 'hvc1.2.4.L153.B0',
    'vp8', 'vp09.00.10.08', 'vp09.00.51.08', 'vp09.02.10.10', 'vp9', 'av01.0.04M.08', 'av01.0.12M.10', 'av01.1.08M.08', 'theora'];
  for (const c of VD) add('wc', 'VideoDecoder.isConfigSupported', { codec: c, codedWidth: 1920, codedHeight: 1080 });
  for (const c of ['avc1.42E01E', 'avc1.640028', 'hvc1.1.6.L120.90', 'vp8', 'vp09.00.40.08', 'av01.0.08M.08']) {
    add('wc', 'VideoDecoder.isConfigSupported', { codec: c, codedWidth: 1920, codedHeight: 1080, hardwareAcceleration: 'prefer-hardware' });
  }
  const VE = ['avc1.42001f', 'avc1.4d401f', 'avc1.640028', 'hvc1.1.6.L120.90', 'vp8', 'vp09.00.10.08', 'av01.0.04M.08'];
  for (const c of VE) for (const [w, h] of [[1280, 720], [1920, 1080]]) add('wc', 'VideoEncoder.isConfigSupported', { codec: c, width: w, height: h, bitrate: 2500000, framerate: 30 });
  for (const c of ['avc1.640028', 'hvc1.1.6.L120.90', 'vp8', 'vp09.00.10.08', 'av01.0.04M.08']) {
    add('wc', 'VideoEncoder.isConfigSupported', { codec: c, width: 1920, height: 1080, bitrate: 5000000, framerate: 30, hardwareAcceleration: 'prefer-hardware' });
  }
  for (const c of ['mp4a.40.2', 'mp4a.40.5', 'mp4a.40.29', 'opus', 'vorbis', 'flac', 'mp3', 'ulaw', 'alaw', 'pcm-s16', 'pcm-f32', 'ac-3']) {
    add('wc', 'AudioDecoder.isConfigSupported', { codec: c, sampleRate: 48000, numberOfChannels: 2 });
  }
  for (const c of ['opus', 'mp4a.40.2', 'flac', 'ulaw', 'alaw', 'pcm-s16']) {
    add('wc', 'AudioEncoder.isConfigSupported', { codec: c, sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
  }

  // F. EME requestMediaKeySystemAccess
  const KS = [
    ['org.w3.clearkey', ''], ['com.widevine.alpha', 'HW_SECURE_ALL'], ['com.microsoft.playready.recommendation', '3000'],
    ['com.microsoft.playready.recommendation.3000', ''], ['com.microsoft.playready', ''], ['com.apple.fps', ''],
    ['com.apple.fps.1_0', ''], ['org.w3.clearkey.unknown', ''],
  ];
  const base = { initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] };
  for (const [ks, robust] of KS) {
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [base] }, 'mp4 cenc, temporary session');
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [{ initDataTypes: ['webm'], videoCapabilities: [{ contentType: 'video/webm; codecs="vp09.00.40.08"' }], audioCapabilities: [{ contentType: 'audio/webm; codecs="opus"' }] }] }, 'webm');
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"', encryptionScheme: 'cbcs' }] }] }, 'cbcs scheme');
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [{ ...base, sessionTypes: ['persistent-license'], persistentState: 'required' }] }, 'persistent-license session');
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"', robustness: robust || 'SW_SECURE_DECODE' }] }] }, 'robustness');
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="hvc1.1.6.L120.90"' }] }] }, 'HEVC');
    add('eme', 'requestMediaKeySystemAccess', { keySystem: ks, configs: [{ ...base, distinctiveIdentifier: 'required' }] }, 'distinctiveIdentifier required');
  }

  // G. Web Audio defaults (one probe per property; values are device-dependent)
  for (const p of ['sampleRate', 'baseLatency', 'outputLatency', 'destination.maxChannelCount', 'renderQuantumSize', 'state-before-gesture']) {
    add('wa', 'AudioContext', { options: {}, read: p });
  }
  for (const h of ['interactive', 'balanced', 'playback', 0.05]) add('wa', 'AudioContext', { options: { latencyHint: h }, read: 'baseLatency' });
  for (const sr of [8000, 22050, 44100, 48000, 96000, 192000, 768000, 2999]) add('wa', 'AudioContext', { options: { sampleRate: sr }, read: 'sampleRate' });

  return out;
}
