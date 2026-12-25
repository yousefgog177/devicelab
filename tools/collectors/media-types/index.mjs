// media-types collector (track R10): extracts codec, container, key-system and Web Audio tables from
// Chromium and Gecko sources at the pinned tags, generates the codec probe matrix, and writes one record
// per configuration per browser and OS with the source-derived expected answer. Captured answers are
// needs-probe until the probe page (probe/codec-probe.html) runs on the reference hosts.
//
// Usage: node tools/collectors/media-types/index.mjs
import { writeRecords } from '../lib/fetch-cached.mjs';
import {
  CHECKED, REV, FILES, downloadAll, src, lineOf, fnRange, extractStringToCodecMap, evalSupportedMediaFormats,
  gnDefault, constString, mimeConstants, literalsIn,
} from './sources.mjs';
import { buildMatrix, VIDEO_CODECS, AUDIO_CODECS } from './matrix.mjs';
import { chromiumModel, geckoModel, splitType } from './models.mjs';

const COLLECTOR = 'media-types';
const REVISION = `chromium@${REV.chromium}+gecko@${REV.gecko}+webkit@${REV.webkit}`;
const header = (extra = {}) => ({ collector: COLLECTOR, revision: REVISION, generated: CHECKED, ...extra });

const SPEC = {
  canPlayType: { kind: 'spec', url: 'https://html.spec.whatwg.org/multipage/media.html#dom-navigator-canplaytype', section: '4.8.11.3 MIME types', checked: CHECKED },
  'MediaSource.isTypeSupported': { kind: 'spec', url: 'https://www.w3.org/TR/media-source-2/#dom-mediasource-istypesupported', section: '3.7', checked: CHECKED },
  'MediaCapabilities.decodingInfo': { kind: 'spec', url: 'https://www.w3.org/TR/media-capabilities/#dom-mediacapabilities-decodinginfo', checked: CHECKED },
  'MediaCapabilities.encodingInfo': { kind: 'spec', url: 'https://www.w3.org/TR/media-capabilities/#dom-mediacapabilities-encodinginfo', checked: CHECKED },
  'VideoDecoder.isConfigSupported': { kind: 'spec', url: 'https://www.w3.org/TR/webcodecs/#dom-videodecoder-isconfigsupported', checked: CHECKED },
  'VideoEncoder.isConfigSupported': { kind: 'spec', url: 'https://www.w3.org/TR/webcodecs/#dom-videoencoder-isconfigsupported', checked: CHECKED },
  'AudioDecoder.isConfigSupported': { kind: 'spec', url: 'https://www.w3.org/TR/webcodecs/#dom-audiodecoder-isconfigsupported', checked: CHECKED },
  'AudioEncoder.isConfigSupported': { kind: 'spec', url: 'https://www.w3.org/TR/webcodecs/#dom-audioencoder-isconfigsupported', checked: CHECKED },
  requestMediaKeySystemAccess: { kind: 'spec', url: 'https://www.w3.org/TR/encrypted-media-2/#navigator-extension-requestmediakeysystemaccess', checked: CHECKED },
  AudioContext: { kind: 'spec', url: 'https://www.w3.org/TR/webaudio-1.1/#AudioContext', checked: CHECKED },
};

const PROBE = 'tools/collectors/media-types/probe/codec-probe.html';

// Build flags of official Chrome builds (proprietary_codecs follows is_chrome_branded; see build/config/features.gni).
function chromeFlags(os) {
  return {
    USE_PROPRIETARY_CODECS: true,
    ENABLE_FFMPEG_VIDEO_DECODERS: true,
    ENABLE_AV1_DECODER: true,
    ENABLE_DAV2D_DECODER: false,
    ENABLE_PLATFORM_AC3_EAC3_AUDIO: false,
    ENABLE_PLATFORM_AC4_AUDIO: false,
    ENABLE_PLATFORM_MPEG_H_AUDIO: false,
    ENABLE_PLATFORM_HEVC: true,
    ENABLE_PLATFORM_DTS_AUDIO: false,
    ENABLE_PLATFORM_IAMF_AUDIO: false,
    ENABLE_IAMF_TOOLS: true,
    ENABLE_HLS_DEMUXER: true,
    ENABLE_PLATFORM_DOLBY_VISION: os === 'windows',
  };
}

const TARGETS = [
  { browser: 'chrome', os: 'windows', version: '159.0.8154.112', engine: 'chromium' },
  { browser: 'chrome', os: 'linux', version: '159.0.8154.112', engine: 'chromium' },
  { browser: 'chrome', os: 'macos', version: '159.0.8154.112', engine: 'chromium' },
  { browser: 'edge', os: 'windows', version: '159.0.4402.72', engine: 'chromium', inherited: 'Edge is built from Chromium 159 with closed-source media additions (PlayReady, OS codec extensions) that are not modelled; Chromium baseline answers are unverified for Edge' },
  { browser: 'brave', os: 'windows', version: '1.101.67', engine: 'chromium', inherited: 'Brave 1.101.67 is built on Chromium 159; whether Brave builds with proprietary_codecs=true is unverified (brave-core build/args/brave_defaults.gni does not set it), so Chromium baseline answers are unverified for Brave' },
  { browser: 'firefox', os: 'windows', version: '162.0.1', engine: 'gecko' },
  { browser: 'firefox', os: 'linux', version: '162.0.1', engine: 'gecko' },
  { browser: 'firefox', os: 'macos', version: '162.0.1', engine: 'gecko' },
  { browser: 'safari', os: 'macos', version: 'unresolved (see research/pins.json)', engine: 'webkit' },
];

function staticPrefAny(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^-\\s+name:\\s+${name.replace(/[.]/g, '\\.')}\\s*$`).test(l));
  if (start < 0) throw new Error(`pref not found: ${name}`);
  const vals = [];
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^-\s+name:/.test(t)) break;
    end = i;
    if (t.startsWith('value:')) vals.push(t.slice(6).trim());
    else if (/^#\s*(if|ifdef|ifndef|elif|else|endif)/.test(t)) vals.push(t);
    if (t.startsWith('mirror:')) break;
  }
  return { name, value: vals.join(' '), lines: `${start + 1}-${end + 1}` };
}

async function main() {
  const T = await downloadAll();
  const C = T.chromium, G = T.gecko, W = T.webkit;

  // ---------- Chromium tables ----------
  const MU = 'media/base/mime_util_internal.cc', ST = 'media/base/supported_types.cc', MC = 'third_party/blink/renderer/modules/media_capabilities/media_capabilities.cc';
  const codecMap = extractStringToCodecMap(C[MU]);
  const formatsByOs = {};
  for (const os of ['windows', 'linux', 'macos']) formatsByOs[os] = evalSupportedMediaFormats(C[MU], chromeFlags(os));

  const cr = (p, l) => src('chromium', p, l);
  const crCite = {
    ctpEntry: [cr('third_party/blink/renderer/core/html/media/html_media_element.cc', fnRange(C['third_party/blink/renderer/core/html/media/html_media_element.cc'], 'MIMETypeRegistry::SupportsType HTMLMediaElement::GetSupportsType('))],
    formats: [cr(MU, formatsByOs.windows.lines), cr('media/media_options.gni')],
    format: [cr(MU, fnRange(C[MU], 'SupportsType MimeUtil::IsSupportedMediaFormat('))],
    parse: [cr(MU, fnRange(C[MU], 'bool MimeUtil::ParseCodecStrings(')), cr(MU, fnRange(C[MU], 'bool MimeUtil::ParseCodecHelper('))],
    support: [cr(MU, fnRange(C[MU], 'SupportsType MimeUtil::AreSupportedCodecs(')), cr(MU, fnRange(C[MU], 'SupportsType MimeUtil::IsCodecSupported(')), cr(ST, `${lineOf(C[ST], 'bool IsDefaultDecoderSupportedVideoType(')}-${lineOf(C[ST], 'bool IsDefaultEncoderSupportedVideoType(') - 1}`)],
    mcValid: [cr(MC, `${lineOf(C[MC], 'bool IsAudioCodecValid(')}-${lineOf(C[MC], 'bool IsVideoConfigurationSupported(') - 1}`)],
    mcAudio: [cr(MC, `${lineOf(C[MC], '  // Audio-only')}-${lineOf(C[MC], '  // Audio-only') + 11}`), cr(MC, `${lineOf(C[MC], 'MediaCapabilitiesDecodingInfo* CreateDecodingInfoWith(bool value)')}-${lineOf(C[MC], 'MediaCapabilitiesDecodingInfo* CreateDecodingInfoWith(bool value)') + 7}`)],
    mcVideo: [cr(MC, `${lineOf(C[MC], 'const bool is_video_config_supported')}-${lineOf(C[MC], 'GetPerfInfo(video_codec, video_profile')}`)],
  };

  // ---------- Gecko tables ----------
  const gk = (p, l) => src('gecko', p, l);
  const mimeK = mimeConstants(G['netwerk/mime/nsMimeTypes.h'], ['AUDIO_OGG', 'VIDEO_MATROSKA', 'VIDEO_MATROSKA_LEGACY', 'AUDIO_MATROSKA', 'AUDIO_MATROSKA_LEGACY']);
  const mp4 = literalsIn(G['dom/media/mp4/MP4Decoder.cpp'], 'static bool IsTypeValid(', 'mime');
  const aac = literalsIn(G['dom/media/VideoUtils.cpp'], 'bool IsAACCodecString(', 'eq');
  const ogg = literalsIn(G['dom/media/ogg/OggDecoder.cpp'], 'bool OggDecoder::IsSupportedType(', 'mime');
  const oggCodecs = literalsIn(G['dom/media/ogg/OggDecoder.cpp'], 'bool OggDecoder::IsSupportedType(', 'eq');
  const wave = literalsIn(G['dom/media/wave/WaveDecoder.cpp'], 'bool WaveDecoder::IsSupportedType(', 'mime');
  const webm = literalsIn(G['dom/media/webm/WebMDecoder.cpp'], 'nsTArray<UniquePtr<TrackInfo>> WebMDecoder::GetTracksInfo(', 'mime');
  const mp3 = literalsIn(G['dom/media/mp3/MP3Decoder.cpp'], 'bool MP3Decoder::IsSupportedType(', 'mime');
  const adts = literalsIn(G['dom/media/ADTSDecoder.cpp'], 'bool ADTSDecoder::IsSupportedType(', 'mime');
  const flac = literalsIn(G['dom/media/flac/FlacDecoder.cpp'], 'bool FlacDecoder::IsSupportedType(', 'mime');
  const waveCodecs = (() => {
    const r = fnRange(G['dom/media/wave/WaveDecoder.cpp'], 'bool WaveDecoder::IsSupportedType(');
    const [a, b] = r.split('-').map(Number);
    const body = G['dom/media/wave/WaveDecoder.cpp'].split('\n').slice(a - 1, b).join('\n');
    return { values: [...body.matchAll(/Codecs\(\) == "([^"]+)"/g)].map((m) => m[1]), lines: r };
  })();
  const lists = {
    mp4: mp4.values.filter((m) => m !== 'video/avc'), aac: aac.values, ogg: [mimeK.AUDIO_OGG.value, ...ogg.values],
    wave: wave.values, webm: webm.values, mp3: mp3.values, adts: adts.values, flac: flac.values,
    mkv: [mimeK.VIDEO_MATROSKA.value, mimeK.VIDEO_MATROSKA_LEGACY.value, mimeK.AUDIO_MATROSKA.value, mimeK.AUDIO_MATROSKA_LEGACY.value],
  };
  const SPL = 'modules/libpref/init/StaticPrefList.yaml';
  const prefNames = ['media.mp4.enabled', 'media.webm.enabled', 'media.av1.enabled', 'media.hevc.enabled', 'media.mkv.enabled', 'media.ogg.enabled',
    'media.wave.enabled', 'media.flac.enabled', 'media.hls.enabled', 'media.eme.enabled', 'media.clearkey.persistent-license.enabled',
    'media.eme.playready.enabled', 'media.eme.widevine.experiment.enabled', 'media.wmf.media-engine.enabled', 'media.eme.mfcdm.origin-filter.enabled',
    'media.autoplay.default', 'media.hardware-video-decoding.enabled', 'media.mediacapabilities.from-database', 'media.av1.use-dav1d'];
  const prefs = Object.fromEntries(prefNames.map((n) => [n, staticPrefAny(G[SPL], n)]));
  const gkPrefs = { av1: prefs['media.av1.enabled'].value === 'true', hevc: prefs['media.hevc.enabled'].value === 'true' };
  const DT = 'dom/media/DecoderTraits.cpp';
  const gkCite = {
    traits: [gk(DT, fnRange(G[DT], 'static CanPlayStatus CanHandleCodecsType(')), gk(DT, fnRange(G[DT], 'static CanPlayStatus CanHandleMediaType(')),
      gk('dom/media/mediaelement/HTMLMediaElement.cpp', fnRange(G['dom/media/mediaelement/HTMLMediaElement.cpp'], 'void HTMLMediaElement::CanPlayType('))],
    mc: [gk('dom/media/mediacapabilities/MediaCapabilities.cpp', fnRange(G['dom/media/mediacapabilities/MediaCapabilities.cpp'], 'static MediaCapabilitiesDecodingInfo CreateVideoDecodingInfo('))],
    pdm: [gk('dom/media/platforms/PDMFactory.cpp'), gk('dom/media/platforms/agnostic/AgnosticDecoderModule.cpp')],
  };

  // ---------- key systems ----------
  const KSN = 'dom/media/eme/KeySystemNames.h', KSC = 'dom/media/eme/KeySystemConfig.cpp';
  const ks = {
    chromiumClearKey: constString(C['media/cdm/clear_key_cdm_common.h'], 'kClearKeyKeySystem'),
    chromiumWidevine: constString(C['third_party/widevine/cdm/widevine_cdm_common.h'], 'kWidevineKeySystem'),
    chromiumPlayReady: constString(C['components/cdm/common/playready_cdm_common.h'], 'kPlayReadyKeySystemRecommendationDefault'),
    chromiumPlayReadyHw: constString(C['components/cdm/common/playready_cdm_common.h'], 'kPlayReadyKeySystemRecommendationHwSecure'),
    geckoClearKey: constString(G[KSN], 'kClearKeyKeySystemName'),
    geckoWidevine: constString(G[KSN], 'kWidevineKeySystemName'),
    geckoPlayReady: constString(G[KSN], 'kPlayReadyKeySystemName'),
    geckoPlayReadyHw: constString(G[KSN], 'kPlayReadyKeySystemHardware'),
  };
  const ckRange = `${lineOf(C['media/base/key_systems_impl.cc'], 'class ClearKeyKeySystemInfo')}-${lineOf(C['media/base/key_systems_impl.cc'], 'bool UseAesDecryptor() const final { return true; }') + 1}`;
  const emeCite = {
    crClearKey: [cr('media/base/key_systems_impl.cc', ckRange)],
    crRegistry: [cr('components/cdm/renderer/key_system_support_update.cc'), cr('components/cdm/common/playready.gni', `${lineOf(C['components/cdm/common/playready.gni'], 'enable_playready =')}`)],
    gkClearKey: [gk(KSC, `${lineOf(G[KSC], 'KeySystemConfig::CreateClearKeyKeySystemConfigs(')}-${lineOf(G[KSC], 'KeySystemConfig::CreateWivineL3KeySystemConfigs(') - 2}`), gk(SPL, prefs['media.clearkey.persistent-license.enabled'].lines)],
    gkRegistry: [gk(KSC, fnRange(G[KSC], 'KeySystemConfig::CreateKeySystemConfigs(')), gk(KSN)],
  };

  // ---------- source tables record file ----------
  const tableRecords = [
    { id: 'chromium-codec-string-map', engine: 'chromium', table: 'kStringToCodecMap', value: codecMap.map, sources: [cr(MU, codecMap.lines)], review: 'draft' },
    ...['windows', 'linux', 'macos'].map((os) => ({
      id: `chromium-media-format-map-${os}`, engine: 'chromium', table: 'AddSupportedMediaFormats (Chrome-branded build flags)', os,
      buildFlags: chromeFlags(os),
      value: Object.fromEntries(Object.entries(formatsByOs[os].containers).sort().map(([k, v]) => [k, v.codecs])),
      sources: [cr(MU, formatsByOs[os].lines), cr('media/media_options.gni'), cr('build/config/features.gni', String(lineOf(C['build/config/features.gni'], 'proprietary_codecs =')))], review: 'draft',
    })),
    { id: 'chromium-gn-media-defaults', engine: 'chromium', table: 'media/media_options.gni defaults (unevaluated GN expressions)',
      value: Object.fromEntries(['enable_platform_ac3_eac3_audio', 'enable_platform_dts_audio', 'enable_platform_dolby_vision', 'enable_dav1d_decoder', 'enable_hls_demuxer', 'enable_hevc_parser_and_hw_decoder', 'enable_platform_hevc', 'platform_has_optional_hevc_decode_support', 'platform_has_optional_hevc_encode_support', 'media_use_openh264'].map((n) => [n, gnDefault(C['media/media_options.gni'], n).expr])),
      sources: [cr('media/media_options.gni'), cr('build/config/features.gni', String(lineOf(C['build/config/features.gni'], 'proprietary_codecs =')))], review: 'draft' },
    { id: 'chromium-widevine-build', engine: 'chromium', table: 'third_party/widevine/cdm/widevine.gni', value: Object.fromEntries(['enable_widevine', 'bundle_widevine_cdm'].map((n) => [n, gnDefault(C['third_party/widevine/cdm/widevine.gni'], n).expr])),
      componentId: 'oimompecagnajdejgnnjijobebaeigek', sources: [cr('third_party/widevine/cdm/widevine.gni'), cr('chrome/browser/component_updater/widevine_cdm_component_installer.cc', String(lineOf(C['chrome/browser/component_updater/widevine_cdm_component_installer.cc'], 'oimompecagnajdejgnnjijobebaeigek')))], review: 'draft' },
    { id: 'chromium-key-system-names', engine: 'chromium', table: 'key system strings',
      value: { clearKey: ks.chromiumClearKey.value, widevine: ks.chromiumWidevine.value, playReady: ks.chromiumPlayReady.value, playReadyHw: ks.chromiumPlayReadyHw.value },
      playreadyBuildDefault: gnDefault(C['components/cdm/common/playready.gni'], 'enable_playready').expr,
      sources: [cr('media/cdm/clear_key_cdm_common.h', String(ks.chromiumClearKey.line)), cr('third_party/widevine/cdm/widevine_cdm_common.h', String(ks.chromiumWidevine.line)), cr('components/cdm/common/playready_cdm_common.h', `${ks.chromiumPlayReady.line}-${ks.chromiumPlayReadyHw.line + 1}`), cr('components/cdm/common/playready.gni')], review: 'draft' },
    { id: 'chromium-mse-demuxer-memory-limits', engine: 'chromium', table: 'DemuxerStream memory limits (MiB)',
      value: Object.fromEntries([...C['media/base/demuxer_memory_limit.h'].matchAll(/(kDemuxerStream\w+)\s*=\s*\n?\s*base::MiB\((\d+)\)/g)].map((m) => [m[1], Number(m[2])])),
      sources: [cr('media/base/demuxer_memory_limit.h')], review: 'draft' },
    { id: 'chromium-webaudio-constants', engine: 'chromium', table: 'AudioContext latency constants',
      value: { outputLatencyQuantizingFactorSeconds: 0.008, outputLatencyMaxPrecisionSeconds: 0.001, defaultLatencyHint: 'interactive', baseLatencyFormula: 'max(framesPerBuffer, renderQuantumSize) / sampleRate' },
      sources: [cr('third_party/blink/renderer/modules/webaudio/audio_context.cc', `${lineOf(C['third_party/blink/renderer/modules/webaudio/audio_context.cc'], 'kOutputLatencyQuatizingFactor = 0.008')}-${lineOf(C['third_party/blink/renderer/modules/webaudio/audio_context.cc'], 'kOutputLatencyMaxPrecisionFactor = 0.001')}`),
        cr('third_party/blink/renderer/modules/webaudio/audio_context.cc', `${lineOf(C['third_party/blink/renderer/modules/webaudio/audio_context.cc'], 'size_t base_latency_frames = std::max(')}-${lineOf(C['third_party/blink/renderer/modules/webaudio/audio_context.cc'], 'size_t base_latency_frames = std::max(') + 7}`),
        cr('media/base/audio_latency.cc', fnRange(C['media/base/audio_latency.cc'], 'int AudioLatency::GetHighLatencyBufferSize('))], review: 'draft' },
    { id: 'gecko-container-lists', engine: 'gecko', table: 'container MIME types and codec strings recognised by DecoderTraits', value: { ...lists, oggCodecs: oggCodecs.values, waveCodecs: waveCodecs.values },
      sources: [gk('dom/media/mp4/MP4Decoder.cpp', mp4.lines), gk('dom/media/VideoUtils.cpp', aac.lines), gk('dom/media/ogg/OggDecoder.cpp', ogg.lines), gk('dom/media/wave/WaveDecoder.cpp', wave.lines),
        gk('dom/media/webm/WebMDecoder.cpp', webm.lines), gk('dom/media/mp3/MP3Decoder.cpp', mp3.lines), gk('dom/media/ADTSDecoder.cpp', adts.lines), gk('dom/media/flac/FlacDecoder.cpp', flac.lines),
        gk('netwerk/mime/nsMimeTypes.h', `${mimeK.AUDIO_OGG.line}-${mimeK.VIDEO_MATROSKA.line}`)], review: 'draft' },
    ...prefNames.map((n) => ({ id: `gecko-pref-${n}`, engine: 'gecko', table: 'StaticPrefList default', value: { name: n, default: prefs[n].value }, sources: [gk(SPL, prefs[n].lines)], review: 'draft' })),
    { id: 'gecko-key-system-names', engine: 'gecko', table: 'key system strings',
      value: { clearKey: ks.geckoClearKey.value, widevine: ks.geckoWidevine.value, playReady: ks.geckoPlayReady.value, playReadyHw: ks.geckoPlayReadyHw.value },
      sources: [gk(KSN, `${ks.geckoClearKey.line}-${ks.geckoPlayReadyHw.line + 1}`)], review: 'draft' },
    { id: 'gecko-widevine-gmp-prefs', engine: 'gecko', table: 'browser/app/profile/firefox.js Widevine GMP prefs',
      value: Object.fromEntries([...G['browser/app/profile/firefox.js'].matchAll(/pref\("(media\.gmp-widevinecdm[^"]*)",\s*([^)]+)\);/g)].map((m) => [m[1], m[2].trim().replace(/^"|"$/g, '')])),
      note: 'Values inside #ifdef MOZ_WIDEVINE_EME; the -l1 entries are under MOZ_WMF_CDM && _M_AMD64 and differ between nightly and release (the later value is the release one)',
      sources: [gk('browser/app/profile/firefox.js', `${lineOf(G['browser/app/profile/firefox.js'], '#ifdef MOZ_WIDEVINE_EME')}-${lineOf(G['browser/app/profile/firefox.js'], 'pref("media.gmp-gmpopenh264.visible"')}`)], review: 'draft' },
    { id: 'gecko-webaudio-constants', engine: 'gecko', table: 'AudioContext under resistFingerprinting',
      value: { rfpSampleRate: 44100, rfpOutputLatencySeconds: { macos: '512 / sampleRate', android: 0.02, windows: 0.04, other: 0.025 }, rfpMaxChannelCount: 2, fallbackSampleRate: 44100 },
      sources: [gk('dom/media/CubebUtils.cpp', fnRange(G['dom/media/CubebUtils.cpp'], 'uint32_t PreferredSampleRate(bool aShouldResistFingerprinting)')),
        gk('dom/media/webaudio/AudioContext.cpp', fnRange(G['dom/media/webaudio/AudioContext.cpp'], 'double AudioContext::OutputLatency()')),
        gk('dom/media/webaudio/AudioContext.cpp', fnRange(G['dom/media/webaudio/AudioContext.cpp'], 'uint32_t AudioContext::MaxChannelCount() const'))], review: 'draft' },
    { id: 'webkit-key-systems', engine: 'webkit', table: 'CDM factories at the proxy WebKit tag',
      value: {
        fairPlay: W['Source/WebCore/platform/graphics/avfoundation/CDMFairPlayStreaming.cpp'].includes('keySystem == "com.apple.fps"_s || keySystem.startsWith("com.apple.fps."_s)') ? 'com.apple.fps and com.apple.fps.*' : 'not found',
        fairPlayInitDataTypes: ['sinf', 'skd', 'cenc'].filter((t) => W['Source/WebCore/platform/graphics/avfoundation/CDMFairPlayStreaming.cpp'].includes(`"${t}"`)),
        clearKey: W['Source/WebCore/platform/encryptedmedia/clearkey/CDMClearKey.cpp'].includes('"org.w3.clearkey"_s') ? 'org.w3.clearkey (WebKit CDMClearKey; whether Safari registers it is needs-probe)' : 'not found',
      },
      sources: [src('webkit', 'Source/WebCore/platform/graphics/avfoundation/CDMFairPlayStreaming.cpp', String(lineOf(W['Source/WebCore/platform/graphics/avfoundation/CDMFairPlayStreaming.cpp'], 'com.apple.fps'))),
        src('webkit', 'Source/WebCore/platform/encryptedmedia/clearkey/CDMClearKey.cpp', String(lineOf(W['Source/WebCore/platform/encryptedmedia/clearkey/CDMClearKey.cpp'], 'org.w3.clearkey')))], review: 'draft' },
  ];
  await writeRecords('media/source-tables.json', header(), tableRecords);

  // ---------- matrix ----------
  const matrix = buildMatrix();
  await writeRecords('media/codec-matrix.json', header({ count: matrix.length, probe: PROBE }),
    matrix.map((c) => ({ ...c, sources: [SPEC[c.api]], review: 'draft' })));

  // ---------- per browser and OS ----------
  const models = {};
  for (const t of TARGETS) {
    if (t.engine === 'chromium') {
      const f = formatsByOs[t.os];
      models[`${t.browser}-${t.os}`] = chromiumModel({ codecMap: codecMap.map, containers: f.containers, flags: chromeFlags(t.os), os: t.os, cite: crCite });
    } else if (t.engine === 'gecko') {
      models[`${t.browser}-${t.os}`] = geckoModel({ lists, os: t.os, cite: { ...gkCite, traits: [...gkCite.traits, ...gkCite.pdm.slice(0, 1)] }, prefs: gkPrefs });
    }
  }

  const summary = [];
  for (const t of TARGETS) {
    const model = models[`${t.browser}-${t.os}`];
    const recs = matrix.map((c) => {
      const exp = expected(t, model, c, { emeCite, prefs, gk, cr });
      if (t.inherited && exp.basis !== 'no-model') { exp.confidence = 'unverified'; exp.inheritedFrom = 'chrome'; }
      const sources = exp.sources?.length ? exp.sources : [SPEC[c.api]];
      delete exp.sources;
      return {
        id: `${t.browser}-${t.os}-${c.id}`, config: c.id, api: c.api, query: queryText(c),
        browser: t.browser, browserVersion: t.version, os: t.os,
        expected: exp,
        captured: { status: 'needs-probe', probe: PROBE },
        status: 'needs-probe', sources, review: 'draft',
      };
    });
    const counts = recs.reduce((a, r) => ((a[r.expected.basis] = (a[r.expected.basis] || 0) + 1), a), {});
    summary.push({ target: `${t.browser}-${t.os}`, records: recs.length, ...counts });
    await writeRecords(`media/${t.browser}-${t.os}.json`, header({ browser: t.browser, browserVersion: t.version, os: t.os, ...(t.inherited ? { note: t.inherited } : {}) }), recs);
  }
  console.log(JSON.stringify({ matrix: matrix.length, tables: tableRecords.length, summary }, null, 1));
}

function queryText(c) {
  const a = c.args;
  if (a.type && typeof a.type === 'string' && (c.api === 'canPlayType' || c.api === 'MediaSource.isTypeSupported')) return a.type;
  if (c.api === 'requestMediaKeySystemAccess') return `${a.keySystem} (${c.note})`;
  if (c.api === 'AudioContext') return `new AudioContext(${JSON.stringify(a.options)}).${a.read}`;
  if (a.codec) return `${a.codec}${a.hardwareAcceleration ? ` (${a.hardwareAcceleration})` : ''}${a.width ? ` ${a.width}x${a.height}` : ''}`;
  const parts = [a.type];
  if (a.video) parts.push(`${a.video.contentType}${a.video.width ? ` ${a.video.width}x${a.video.height}@${a.video.framerate}` : ''}${a.video.transferFunction ? ` ${a.video.transferFunction}/${a.video.colorGamut}${a.video.hdrMetadataType ? '/' + a.video.hdrMetadataType : ''}` : ''}${a.video.scalabilityMode ? ' ' + a.video.scalabilityMode : ''}`);
  if (a.audio) parts.push(a.audio.contentType);
  if (a.keySystemConfiguration) parts.push(a.keySystemConfiguration.keySystem);
  return parts.join(' | ');
}

const none = (rule) => ({ value: null, basis: 'no-model', rule });

function expected(t, model, c, ctx) {
  const { emeCite, prefs, gk } = ctx;
  if (c.api === 'canPlayType') return model ? model.canPlayType(c.args.type) : none('WebKit/AVFoundation answers depend on the macOS version; captured by probe');
  if (c.api === 'MediaCapabilities.decodingInfo') return model ? model.decodingInfo(c.args) : none('needs the browser');
  if (c.api === 'requestMediaKeySystemAccess') return emeExpected(t, c, emeCite, prefs, gk);
  if (c.api === 'AudioContext') return audioExpected(t, c);
  return none('answer depends on the browser build and host decoders/encoders; captured by probe');
}

const REJECT = 'NotSupportedError';
function emeExpected(t, c, cite, prefs, gk) {
  const ks = c.args.keySystem, note = c.note;
  const out = (value, rule, sources, confidence = 'derived') => ({ value, basis: 'source-model', confidence, rule, sources });
  const unknown = (rule) => none(rule);
  if (t.engine === 'webkit') return unknown('Safari key systems depend on the macOS version; FairPlay accepts com.apple.fps and com.apple.fps.* at the proxy WebKit tag');
  const isCk = ks === 'org.w3.clearkey';
  if (t.engine === 'chromium') {
    const prOs = t.os === 'windows';
    if (ks === 'com.apple.fps' || ks === 'com.apple.fps.1_0' || ks === 'com.microsoft.playready') return out(REJECT, 'key system is not registered by Chromium (only Clear Key, Widevine, and PlayReady recommendation strings on Windows)', cite.crRegistry, 'derived');
    if (ks.startsWith('com.microsoft.playready.recommendation') && !prOs) return out(REJECT, 'enable_playready is is_win && is_chrome_branded', cite.crRegistry);
    if (ks.startsWith('com.microsoft.playready') || ks.startsWith('com.widevine')) return unknown('needs the CDM (Widevine component / Windows Media Foundation PlayReady with hardware security) on the host');
    if (ks === 'org.w3.clearkey.unknown') return unknown('sub-key-system lookup not modelled');
    if (!isCk) return unknown('not modelled');
    switch (note) {
      case 'mp4 cenc, temporary session': case 'webm': case 'cbcs scheme': return out('MediaKeySystemAccess', 'ClearKeyKeySystemInfo: cenc/webm/keyids init data, cenc and cbcs schemes, all MP4/WebM EME codecs', cite.crClearKey);
      case 'persistent-license session': return out(REJECT, 'ClearKeyKeySystemInfo: persistent-license unsupported, persistent state NOT_SUPPORTED', cite.crClearKey);
      case 'robustness': return out(REJECT, 'ClearKeyKeySystemInfo: only the empty robustness string is supported', cite.crClearKey);
      case 'distinctiveIdentifier required': return out(REJECT, 'ClearKeyKeySystemInfo: distinctive identifier NOT_SUPPORTED', cite.crClearKey);
      case 'HEVC': return unknown('Clear Key with HEVC depends on platform HEVC decode support');
    }
    return unknown('not modelled');
  }
  // Gecko
  if (ks === 'com.apple.fps' || ks === 'com.apple.fps.1_0' || ks === 'com.microsoft.playready') return out(REJECT, 'KeySystemConfig::CreateKeySystemConfigs only builds configs for Clear Key, Widevine and (MOZ_WMF_CDM) PlayReady recommendation strings', cite.gkRegistry);
  if (ks.startsWith('com.microsoft.playready.recommendation') && t.os !== 'windows') return out(REJECT, 'PlayReady is only built with MOZ_WMF_CDM (Windows)', cite.gkRegistry);
  if (!isCk) return unknown('needs the CDM on the host (Widevine GMP download, Media Foundation PlayReady behind media.eme.mfcdm.origin-filter.enabled)');
  if (t.os === 'linux') return unknown('media.eme.enabled defaults to false on Linux; whether Clear Key is exempt is not confirmed from source');
  switch (note) {
    case 'mp4 cenc, temporary session': case 'webm': return out('MediaKeySystemAccess', 'Clear Key config: cenc/keyids/webm init data; MP4 H.264/AAC and WebM VP9/Opus decryptable', cite.gkClearKey, 'unverified');
    case 'persistent-license session': return out(REJECT, 'media.clearkey.persistent-license.enabled defaults to false', cite.gkClearKey);
    case 'distinctiveIdentifier required': return out(REJECT, 'Clear Key config sets distinctiveIdentifier NotAllowed', cite.gkClearKey);
    default: return unknown('not modelled for Gecko Clear Key');
  }
}

function audioExpected(t, c) {
  const { options, read } = c.args;
  const spec = { kind: 'spec', url: 'https://www.w3.org/TR/webaudio-1.1/#supported-sample-rates', section: '2.4 Supported Sample Rates', checked: CHECKED };
  if (options.sampleRate !== undefined) {
    if (options.sampleRate < 3000 || options.sampleRate > 768000) return { value: 'NotSupportedError', basis: 'spec', confidence: 'derived', rule: 'sample rates outside 3000-768000 Hz throw NotSupportedError', sources: [spec] };
    return { value: options.sampleRate, basis: 'spec', confidence: 'derived', rule: 'an explicit sampleRate within 3000-768000 Hz is used as the context sample rate', sources: [spec] };
  }
  const rules = {
    sampleRate: t.engine === 'gecko' ? 'output device preferred rate (cubeb); 44100 when resistFingerprinting or when the preferred rate cannot be read' : 'output device preferred rate',
    baseLatency: t.engine === 'chromium' ? 'max(hardware frames per buffer for the latency hint, 128) / sampleRate' : 'device dependent',
    outputLatency: t.engine === 'chromium' ? 'quantised to 8 ms without microphone permission, 1 ms with it' : t.engine === 'gecko' ? 'graph output latency; fixed 0.04 s (Windows), 0.025 s (Linux), 512/sampleRate (macOS) under resistFingerprinting' : 'device dependent',
    'destination.maxChannelCount': 'output device channel count (2 under Gecko resistFingerprinting)',
    renderQuantumSize: '128 by the spec default; whether the attribute is exposed is version dependent',
    'state-before-gesture': 'autoplay policy decides whether a context created before a user gesture is suspended',
  };
  return { value: null, basis: 'platform-dependent', dependsOn: 'output device and OS audio stack', rule: rules[read] ?? `latencyHint ${JSON.stringify(options.latencyHint)} maps to a device buffer size`, sources: [SPEC.AudioContext] };
}

main().catch((e) => { console.error(e); process.exit(1); });
