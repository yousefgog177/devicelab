// media-types collector: expected-answer models derived from browser source at the pinned tags.
// A model answers only where the source decides the answer on its own. Where the answer depends on the
// host (GPU decoders, OS codec packs, CDM downloads, field trials) it returns value null with the
// candidate answers and the dependency, and the record stays needs-probe.

const YES = 'yes', NO = 'no';
const platform = (why) => ({ platform: why });
const isPlatform = (s) => s && typeof s === 'object' && 'platform' in s;

// ---------------- shared parsing of a content type ----------------
export function splitType(type) {
  const semi = type.indexOf(';');
  const mime = (semi < 0 ? type : type.slice(0, semi)).trim();
  let codecs = null;
  const m = type.match(/codecs\s*=\s*("([^"]*)"|([^;]*))/i);
  if (m) codecs = (m[2] ?? m[3] ?? '').trim();
  const list = codecs === null ? [] : codecs.split(',').map((s) => s.trim()).filter((s, i, a) => !(a.length === 1 && s === ''));
  return { mime, codecs: list, hasCodecsParam: codecs !== null };
}

// ======================= Chromium =======================
const H264 = { BASELINE: 0, MAIN: 1, EXTENDED: 2, HIGH: 3, HIGH10: 4, HIGH422: 5, HIGH444: 6, SCALABLEBASELINE: 7, SCALABLEHIGH: 8, STEREOHIGH: 9, MULTIVIEWHIGH: 10 };
const AVC_PROFILE_IDC = { 66: 'BASELINE', 77: 'MAIN', 83: 'SCALABLEBASELINE', 86: 'SCALABLEHIGH', 88: 'EXTENDED', 100: 'HIGH', 110: 'HIGH10', 118: 'MULTIVIEWHIGH', 122: 'HIGH422', 128: 'STEREOHIGH', 244: 'HIGH444' };
const VALID_H264_LEVEL = (l) => (l >= 10 && l <= 13) || (l >= 20 && l <= 22) || (l >= 30 && l <= 32) || (l >= 40 && l <= 42) || (l >= 50 && l <= 52) || (l >= 60 && l <= 62);
const VP9_LEVELS = new Set([10, 11, 20, 21, 30, 31, 40, 41, 50, 51, 52, 60, 61, 62]);

// Port of ParseAVCCodecId (media/base/video_codec_string_parsers.cc).
function crParseAvc(id) {
  if (!id.startsWith('avc1.') && !id.startsWith('avc3.')) return null;
  if (id.length !== 11 || !/^[0-9a-fA-F]{6}$/.test(id.slice(5))) return null;
  const elem = parseInt(id.slice(5), 16);
  const level = elem & 0xff, constraints = (elem >> 8) & 0xff, idc = (elem >> 16) & 0xff;
  if (constraints & 3) return null;
  let name = AVC_PROFILE_IDC[idc];
  if (!name) return null;
  let p = H264[name];
  if ((constraints >> 5) & 1 && p > H264.EXTENDED) p = H264.EXTENDED;
  if ((constraints >> 6) & 1 && p > H264.MAIN) p = H264.MAIN;
  if ((constraints >> 7) & 1 && p > H264.BASELINE) p = H264.BASELINE;
  return { profile: p, level };
}

function crParseVp9New(id) {
  const f = id.split('.');
  if (f.length < 4 || f.length > 9 || f[0] !== 'vp09') return null;
  const v = f.slice(1).map((x) => (/^\d+$/.test(x) ? Number(x) : NaN));
  if (v.some((x) => Number.isNaN(x))) return null;
  if (v[0] > 3 || !VP9_LEVELS.has(v[1]) || ![8, 10, 12].includes(v[2])) return null;
  if (v.length >= 4 && v[3] > 3) return null;
  return { profile: v[0], level: v[1], bitDepth: v[2] };
}

function crParseAv1(id) {
  const f = id.split('.');
  if (f[0] !== 'av01' || f.length < 4) return null;
  const prof = Number(f[1]);
  const lt = f[2].match(/^(\d{2})([MH])$/);
  if (!(prof >= 0 && prof <= 2) || !lt || Number(lt[1]) > 31 || !['08', '10', '12'].includes(f[3])) return null;
  return { profile: prof, bitDepth: Number(f[3]) };
}

function crParseHevc(id) {
  const f = id.split('.');
  if (!['hev1', 'hvc1'].includes(f[0]) || f.length < 4) return null;
  const pm = f[1].match(/^[ABC]?(\d+)$/);
  if (!pm || !/^[LH]\d+$/.test(f[3])) return null;
  return { profileIdc: Number(pm[1]) };
}

function crParseDv(id) {
  const f = id.split('.');
  if (!['dvh1', 'dvhe', 'dva1', 'dvav', 'dav1'].includes(f[0]) || f.length !== 3) return null;
  return { profile: Number(f[1]) };
}

export function chromiumModel({ codecMap, containers, flags, os, cite }) {
  const DEFAULT_CODEC = { 'audio/mpeg': 'MP3', 'audio/mp3': 'MP3', 'audio/x-mp3': 'MP3', 'audio/aac': 'MPEG4_AAC', 'audio/flac': 'FLAC' };
  const AUDIO = new Set(['PCM', 'MP3', 'AC3', 'EAC3', 'MPEG2_AAC', 'MPEG4_AAC', 'MPEG4_XHE_AAC', 'MPEG_H_AUDIO', 'VORBIS', 'OPUS', 'FLAC', 'DTS', 'DTSXP2', 'DTSE', 'AC4', 'IAMF']);

  function parse(mimeLower, id) {
    if (Object.hasOwn(codecMap, id)) return { codec: codecMap[id], ambiguous: false };
    if (id === 'avc1' || id === 'avc3') return { codec: 'H264', ambiguous: true, profile: null, level: null };
    if (id === 'mp4a.40') return { codec: 'MPEG4_AAC', ambiguous: true };
    const vp9 = crParseVp9New(id);
    if (vp9) return { codec: 'VP9', ambiguous: false, ...vp9 };
    if ((id === 'vp9' || id === 'vp9.0') && mimeLower === 'video/webm') return { codec: 'VP9', ambiguous: true, profile: null };
    const av1 = crParseAv1(id);
    if (av1) return { codec: 'AV1', ambiguous: false, ...av1 };
    const avc = crParseAvc(id);
    if (avc) return { codec: 'H264', ambiguous: !VALID_H264_LEVEL(avc.level), ...avc };
    const hevc = crParseHevc(id);
    if (hevc) return { codec: 'HEVC', ambiguous: false, ...hevc };
    const dv = crParseDv(id);
    if (dv) return { codec: 'DOLBY_VISION', ambiguous: false, ...dv };
    if (flags.ENABLE_PLATFORM_MPEG_H_AUDIO && (id.startsWith('mhm1.') || id.startsWith('mha1.'))) return { codec: 'MPEG_H_AUDIO', ambiguous: false };
    if ((flags.ENABLE_PLATFORM_IAMF_AUDIO || flags.ENABLE_IAMF_TOOLS) && id.startsWith('iamf.')) return { codec: 'IAMF', ambiguous: false, parseUnverified: true };
    return null;
  }

  // media::IsDefaultDecoderSupportedAudioType / VideoType for this build and OS.
  function audioSupport(p) {
    switch (p.codec) {
      case 'MPEG4_XHE_AAC':
        return ['windows', 'macos'].includes(os) ? platform('xHE-AAC needs the OS audio decoder (supplemental audio type cache, Windows/macOS)') : NO;
      case 'MPEG2_AAC': case 'MPEG4_AAC': case 'FLAC': case 'MP3': case 'OPUS': case 'PCM': case 'VORBIS': return YES;
      case 'AC3': case 'EAC3': return flags.ENABLE_PLATFORM_AC3_EAC3_AUDIO ? platform('AC-3/E-AC-3 OS decoder') : NO;
      case 'DTS': case 'DTSXP2': case 'DTSE': return flags.ENABLE_PLATFORM_DTS_AUDIO ? YES : NO;
      case 'AC4': return flags.ENABLE_PLATFORM_AC4_AUDIO ? platform('AC-4 OS decoder') : NO;
      case 'MPEG_H_AUDIO': return NO;
      case 'IAMF': return platform('IAMF: kIamfAudioDecoding feature (enabled by default) and codec-string parser not ported');
      default: return NO;
    }
  }
  function videoSupport(p, hdr) {
    if (hdr === 'smpteSt2094-10' || hdr === 'smpteSt2094-40') return NO;
    switch (p.codec) {
      case 'H264': return YES;
      case 'VP8': return YES;
      case 'AV1': return YES;
      case 'VP9':
        if (p.profile === 2 || p.profile === 3) return platform('VP9 profile 2/3 needs libvpx built with VPX_CODEC_CAP_HIGHBITDEPTH');
        return YES;
      case 'HEVC': return platform('HEVC decode profiles come from the GPU process (supplemental decoder profile cache)');
      case 'DOLBY_VISION': return flags.ENABLE_PLATFORM_DOLBY_VISION ? platform('Dolby Vision profiles come from the platform decoder') : NO;
      case 'THEORA': return NO;
      default: return NO;
    }
  }

  // Combine tri-state supports into one canPlayType-style answer, branching on platform dependencies.
  function canPlayType(type) {
    const { mime, codecs } = splitType(type);
    const m = mime.toLowerCase();
    if (!m || m === 'application/octet-stream') return det('', 'empty or octet-stream type', cite.ctpEntry);
    const cont = containers[m];
    if (!cont) return det('', `MIME type ${m} is not in the media format map`, cite.formats);
    if (cont.codecs.length === 0) {
      if (codecs.length) return det('', 'container takes no codecs parameter', cite.parse);
      return combine([{ codec: DEFAULT_CODEC[m], ambiguous: false }], 'implied default codec');
    }
    if (!codecs.length) {
      if (DEFAULT_CODEC[m]) return combine([{ codec: DEFAULT_CODEC[m], ambiguous: false }], 'implied default codec');
      return det('maybe', 'codecs parameter expected but absent and no default codec', cite.formats);
    }
    const parsed = [];
    for (const c of codecs) {
      const p = parse(m, c);
      if (!p) return det('', `codec string ${c} does not parse`, cite.parse);
      if (!cont.codecs.includes(p.codec)) return det('', `codec ${p.codec} is not allowed in ${m}`, cite.formats);
      parsed.push(p);
    }
    return combine(parsed, 'codecs parsed');
  }

  function supportOf(p) {
    if (AUDIO.has(p.codec)) {
      const s = audioSupport(p);
      return { s, ambiguousPlatform: false };
    }
    let ambiguousPlatform = false;
    if (p.codec === 'H264') {
      const prof = p.profile ?? H264.BASELINE;
      if (![H264.BASELINE, H264.MAIN, H264.HIGH].includes(prof)) {
        // HIGH10 is unambiguous for clear content when FFmpeg decodes H.264 (proprietary Chrome builds).
        ambiguousPlatform = !(prof === H264.HIGH10 && flags.ENABLE_FFMPEG_VIDEO_DECODERS && flags.USE_PROPRIETARY_CODECS);
      }
    }
    return { s: videoSupport(p, null), ambiguousPlatform };
  }

  function combine(parsed, why) {
    let branches = [{ value: 'probably', deps: [] }];
    for (const p of parsed) {
      const { s, ambiguousPlatform } = supportOf(p);
      const maybe = ambiguousPlatform || (p.ambiguous && p.codec !== 'VP9');
      const next = [];
      for (const b of branches) {
        const apply = (ok, dep) => {
          if (b.value === '') return next.push({ ...b, deps: dep ? [...b.deps, dep] : b.deps });
          if (!ok) return next.push({ value: '', deps: dep ? [...b.deps, dep] : b.deps });
          next.push({ value: maybe ? 'maybe' : b.value, deps: dep ? [...b.deps, dep] : b.deps });
        };
        if (s === YES) apply(true);
        else if (s === NO) apply(false);
        else { apply(true, `${s.platform}: yes`); apply(false, `${s.platform}: no`); }
      }
      branches = next;
    }
    const unverified = parsed.some((p) => p.parseUnverified);
    const values = [...new Set(branches.map((b) => b.value))];
    if (values.length === 1 && !unverified) return det(values[0], why, cite.support);
    return dep(branches, [...new Set(parsed.filter((p) => isPlatform(supportOf(p).s)).map((p) => supportOf(p).s.platform))].join('; ') || 'parser not ported', cite.support);
  }

  function decodingInfo(args) {
    if (args.keySystemConfiguration || args.type === 'webrtc') return none('needs the browser (EME / WebRTC capability queries)');
    const parts = [];
    for (const kind of ['video', 'audio']) {
      if (!args[kind]) continue;
      const { mime, codecs } = splitType(args[kind].contentType);
      const m = mime.toLowerCase();
      const cont = containers[m];
      // IsAudioCodecValid / IsVideoCodecValid: exactly one non-ambiguous codec allowed in the container.
      const p = cont && codecs.length === 1 ? parse(m, codecs[0]) : (cont && codecs.length === 0 && DEFAULT_CODEC[m] ? { codec: DEFAULT_CODEC[m], ambiguous: false } : null);
      if (!p || p.ambiguous || !(cont.codecs.includes(p.codec) || (cont.codecs.length === 0 && DEFAULT_CODEC[m]))) {
        return detObj({ supported: false, smooth: false, powerEfficient: false }, `${kind} contentType is invalid or ambiguous for MediaCapabilities`, cite.mcValid);
      }
      const s = kind === 'audio' ? audioSupport(p) : videoSupport(p, args.video.hdrMetadataType);
      parts.push({ kind, s, p });
    }
    if (parts.some((x) => x.s === NO)) return detObj({ supported: false, smooth: false, powerEfficient: false }, 'decoder does not support the configuration', cite.mcValid);
    if (args.type === 'media-source') return none('MSE support (StreamParserFactory) is not modelled; codec strings are valid');
    const deps = parts.filter((x) => isPlatform(x.s)).map((x) => x.s.platform);
    const hasVideo = parts.some((x) => x.kind === 'video');
    if (!hasVideo) {
      if (deps.length) return { value: null, candidates: [{ supported: true, smooth: true, powerEfficient: true }, { supported: false, smooth: false, powerEfficient: false }], basis: 'platform-dependent', dependsOn: deps.join('; '), rule: 'audio-only: all three fields equal the decoder support answer', sources: cite.mcAudio };
      return detObj({ supported: true, smooth: true, powerEfficient: true }, 'audio-only clear configuration: all three fields equal decoder support', cite.mcAudio);
    }
    return { value: null, partial: { supported: deps.length ? null : true }, basis: 'platform-dependent', dependsOn: [...deps, 'smooth and powerEfficient come from the decode-performance history database and GPU factories'].join('; '), rule: 'video: supported from the decoder model; smooth/powerEfficient need the browser', sources: cite.mcVideo };
  }

  return { canPlayType, decodingInfo, parse };
}

// ======================= Gecko =======================
export function geckoModel({ lists, os, cite, prefs }) {
  // PlatformDecoderModule support per OS (PDMFactory startup order: WMF on Windows, system FFmpeg on Linux,
  // AppleVT/AppleAT on macOS, bundled ffvpx and the agnostic module everywhere).
  const PDM = {
    windows: { h264: YES, aac: YES, mp3: YES, hevc: platform('HEVC via WMF needs the HEVC Video Extensions and DXVA hardware'), vp8: YES, vp9: YES, av1: YES, opus: YES, vorbis: YES, flac: YES, pcm: YES },
    linux: { h264: platform('H.264 needs a system FFmpeg (libavcodec) the Firefox build can load'), aac: platform('AAC needs a system FFmpeg (libavcodec)'), mp3: YES, hevc: platform('HEVC needs system FFmpeg with a hardware decoder (VA-API)'), vp8: YES, vp9: YES, av1: YES, opus: YES, vorbis: YES, flac: YES, pcm: YES },
    macos: { h264: YES, aac: YES, mp3: YES, hevc: platform('HEVC via VideoToolbox depends on the Mac'), vp8: YES, vp9: YES, av1: YES, opus: YES, vorbis: YES, flac: YES, pcm: YES },
  }[os];

  const aacStrings = new Set(lists.aac);
  const isH265 = (c) => /^(hev1|hvc1)\.[ABC]?\d+\.[0-9A-Fa-f]+\.[LH]\d+/.test(c);
  const isVp9 = (c) => c === 'vp9' || c === 'vp9.0' || /^vp09\.\d{2}\.\d{2}\.\d{2}/.test(c);
  const isVp8 = (c) => c === 'vp8' || c === 'vp8.0' || /^vp08\.\d{2}\.\d{2}\.\d{2}/.test(c);
  const isAv1 = (c) => c === 'av1' || /^av01\.[0-2]\.\d{2}[MH]\.(08|10|12)/.test(c);
  function allowedH264(c) {
    if (c.length !== 11 || !/^avc[13]\.[0-9A-Fa-f]{6}$/.test(c)) return false;
    const profile = parseInt(c.slice(5, 7), 16);
    let level = parseInt(c.slice(9, 11), 16);
    if (level === 9) level = 11; else if (level <= 5) level *= 10;
    return level >= 10 && level <= 62 && [66, 77, 88, 100].includes(profile);
  }

  // Track kinds the container's GetTracksInfo would create; null means "unknown codec" (canPlayType NO).
  function tracksMp4(c, isVideo) {
    if (aacStrings.has(c)) return 'aac';
    if (c === 'mp3') return 'mp3';
    if (['opus', 'Opus'].includes(c)) return 'opus';
    if (['flac', 'fLaC'].includes(c)) return 'flac';
    if (isVp9(c)) return 'vp9';
    if (prefs.av1 && isAv1(c)) return 'av1';
    if (prefs.hevc && isH265(c)) return 'hevc';
    if (isVideo && allowedH264(c)) return 'h264';
    return null;
  }
  function tracksWebm(c, isVideo) {
    if (c === 'opus' || c === 'vorbis') return c;
    if (isVideo && isVp9(c)) return 'vp9';
    if (isVideo && isVp8(c)) return 'vp8';
    if (prefs.av1 && isAv1(c)) return 'av1';
    return null;
  }
  function tracksMkv(c) {
    if (aacStrings.has(c)) return 'aac';
    if (c === 'opus') return 'opus';
    if (c === 'vorbis') return 'vorbis';
    if (c === 'mp3' || c.toLowerCase() === 'mp4a.40.34') return 'mp3';
    if (c.toLowerCase() === 'flac') return 'flac';
    if (c === 'pcm') return 'pcm';
    if (allowedH264(c)) return 'h264';
    if (prefs.hevc && isH265(c)) return 'hevc';
    if (isVp9(c)) return 'vp9';
    if (isVp8(c)) return 'vp8';
    if (prefs.av1 && isAv1(c)) return 'av1';
    return null;
  }

  const L = lists;
  const fam = (m) => (L.ogg.includes(m) ? 'ogg' : L.wave.includes(m) ? 'wave' : L.webm.includes(m) ? 'webm' : L.mp4.includes(m) ? 'mp4'
    : L.mp3.includes(m) ? 'mp3' : L.adts.includes(m) ? 'adts' : L.flac.includes(m) ? 'flac' : L.mkv.includes(m) ? 'mkv' : null);

  // Support of a set of tracks: every track needs a PDM.
  function pdmAll(tracks) {
    const out = [];
    for (const t of tracks) out.push(PDM[t] ?? NO);
    if (out.includes(NO)) return NO;
    const deps = out.filter(isPlatform);
    return deps.length ? platform(deps.map((d) => d.platform).join('; ')) : YES;
  }
  function pdmAny(tracks) {
    const out = tracks.map((t) => PDM[t] ?? NO);
    if (out.includes(YES)) return YES;
    const deps = out.filter(isPlatform);
    return deps.length ? platform(deps.map((d) => d.platform).join('; ')) : NO;
  }

  // Container-only support (IsSupportedType with no codecs).
  function containerSupport(f, m) {
    switch (f) {
      case 'ogg': case 'wave': case 'webm': case 'mp3': case 'flac': return YES;
      case 'adts': return PDM.aac;
      case 'mp4': return m.startsWith('audio/') ? PDM.aac : pdmAny(['h264', 'av1', 'hevc']);
      case 'mkv': return m.startsWith('audio/') ? pdmAny(['aac', 'mp3', 'flac', 'pcm', 'opus', 'vorbis']) : pdmAny(['h264', 'hevc', 'vp9', 'vp8', 'av1', 'aac', 'mp3', 'flac', 'pcm', 'opus', 'vorbis']);
      default: return NO;
    }
  }

  function and(a, b) {
    if (a === NO || b === NO) return NO;
    if (a === YES) return b;
    if (b === YES) return a;
    return platform(`${a.platform}; ${b.platform}`);
  }

  function canPlayType(type) {
    const { mime, codecs, hasCodecsParam } = splitType(type);
    const m = mime.toLowerCase();
    const f = fam(m);
    if (!f) return det('', `${m} matches no Gecko decoder`, cite.traits);
    const noCodecs = () => {
      const s = containerSupport(f, m);
      if (s === YES) return det('maybe', 'container supported, no codecs given', cite.traits);
      if (s === NO) return det('', 'container not supported on this OS', cite.traits);
      return depSimple('maybe', '', s.platform, cite.traits);
    };
    if (!hasCodecsParam || codecs.length === 0) return noCodecs();
    const joined = codecs.join(',');
    let s;
    switch (f) {
      case 'ogg': s = codecs.every((c) => ['opus', 'vorbis', 'flac'].includes(c)) ? YES : NO; break;
      case 'wave': s = ['1', '3', '6', '7'].includes(joined) ? YES : NO; break;
      case 'mp3': s = joined === 'mp3' ? YES : NO; break;
      case 'adts': s = joined === 'aac' ? PDM.aac : NO; break;
      case 'flac': s = YES; break; // FlacDecoder ignores the codecs parameter
      case 'webm': case 'mp4': case 'mkv': {
        const isVideo = m.startsWith('video/');
        const tracks = codecs.map((c) => (f === 'webm' ? tracksWebm(c, isVideo) : f === 'mp4' ? tracksMp4(c, isVideo) : tracksMkv(c)));
        s = tracks.includes(null) ? NO : pdmAll(tracks);
        // MP4 and Matroska first check the bare container (which guesses a default codec); if that fails,
        // CanHandleCodecsType falls through to CANPLAY_MAYBE and then the no-codecs path also fails: NO.
        if (f !== 'webm') s = and(containerSupport(f, m), s);
        break;
      }
    }
    if (s === YES) return det('probably', 'all codecs recognised and decodable', cite.traits);
    if (s === NO) return det('', 'a codec is unknown to the container or not decodable', cite.traits);
    // When the codec check fails, CanHandleCodecsType returns CANPLAY_NO (container known).
    return depSimple('probably', '', s.platform, cite.traits);
  }

  function decodingInfo(args) {
    if (args.type !== 'file' || args.keySystemConfiguration || !args.video || args.audio) return none('only clear video-only file configurations are modelled for Gecko');
    const r = canPlayType(args.video.contentType);
    const low = args.video.width * args.video.height <= 640 * 480;
    if (r.value === '' ) return { ...detObj({ supported: false, smooth: false, powerEfficient: false }, 'type not playable', cite.mc), confidence: 'unverified' };
    if (r.value === 'probably') {
      return { value: low ? { supported: true, smooth: true, powerEfficient: true } : null, partial: { supported: true, smooth: true, powerEfficient: low ? true : null }, basis: low ? 'source-model' : 'platform-dependent', confidence: 'unverified', dependsOn: low ? undefined : 'powerEfficient = hardware decode || width*height <= 640*480', rule: 'CreateVideoDecodingInfo: supported and smooth true; powerEfficient true for hardware decode or <= 640x480 (resistFingerprinting off)', sources: cite.mc };
    }
    return none('support depends on the platform decoder');
  }

  return { canPlayType, decodingInfo };
}

// ---------------- result helpers ----------------
function det(value, rule, sources) { return { value, basis: 'source-model', confidence: 'derived', rule, sources }; }
function detObj(value, rule, sources) { return { value, basis: 'source-model', confidence: 'derived', rule, sources }; }
function none(rule) { return { value: null, basis: 'no-model', rule }; }
function dep(branches, why, sources) {
  return { value: null, basis: 'platform-dependent', candidates: [...new Set(branches.map((b) => b.value))], dependsOn: why, rule: branches.map((b) => `${b.deps.join(' & ') || 'always'} -> "${b.value}"`).join(' | '), sources };
}
function depSimple(ifYes, ifNo, why, sources) {
  return { value: null, basis: 'platform-dependent', candidates: [ifYes, ifNo], dependsOn: why, rule: `platform decoder present -> "${ifYes}", absent -> "${ifNo}"`, sources };
}
export { det, none };
