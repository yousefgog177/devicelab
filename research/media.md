# Media, audio and codecs (R10, first pass 2026-12-20)

This file explains the R10 records. The data lives in `research/media/`:

| File | Contents | Schema |
|---|---|---|
| `codec-matrix.json` | The 636 probe configurations (canPlayType, MSE, MediaCapabilities decode/encode, WebCodecs, EME, Web Audio) | `codec-matrix.schema.json` |
| `<browser>-<os>.json` | One record per configuration for chrome-{windows,linux,macos}, edge-windows, brave-windows, firefox-{windows,linux,macos}, safari-macos, with the source-derived expected answer and the captured answer (`needs-probe` in this pass) | `media-answer.schema.json` |
| `source-tables.json` | Tables extracted from the pinned sources: Chromium codec-string map and per-OS container/codec map, GN media defaults, key-system strings, MSE memory limits, Web Audio constants; Gecko container lists, media prefs, Widevine GMP prefs, resistFingerprinting audio values; WebKit key systems | `media-source-table.schema.json` |
| `key-systems.json` | R10.2 integration recipe per key system (Clear Key, Widevine, PlayReady, FairPlay) | `key-system-recipe.schema.json` |

The collector is `tools/collectors/media-types/` (`index.mjs` extracts and writes, `models.mjs` holds the answer models, `matrix.mjs` the matrix, `validate.mjs` the ajv check). The probe page is `tools/collectors/media-types/probe/codec-probe.html`, and `probe/apply-run.mjs` merges a saved run into the records. Pinned revisions: Chromium `159.0.8154.112`, Gecko `FIREFOX_162_0_1_RELEASE`, WebKit `WebKit-7625.2.8.18.3` (a stand-in for Safari until R2/R5 pin Safari; the same tag R11 uses).

## 1. How each record's expected answer is built

Each record in `<browser>-<os>.json` has `expected.basis`:

- `source-model`: the pinned source decides the answer by itself. The collector computes it by porting the decision code (rules below). `confidence: derived`, or `unverified` where a step was ported loosely or the browser only inherits the Chrome model (Edge, Brave).
- `platform-dependent`: the answer depends on the host (GPU decoder profiles, OS codec packs, a system FFmpeg, CDM downloads). `value` is null; `candidates` and `dependsOn` give the possible answers and what they depend on.
- `spec`: the spec fixes the value (Web Audio sample-rate range).
- `no-model`: the answer is not modelled (WebCodecs, encodingInfo, WebRTC, most EME, all of Safari) and comes only from the probe.

| Target | source-model | platform-dependent | spec | no-model |
|---|---|---|---|---|
| chrome-windows | 309 | 114 | 8 | 205 |
| chrome-linux | 340 | 100 | 8 | 188 |
| chrome-macos | 337 | 102 | 8 | 189 |
| edge-windows, brave-windows | 309 (unverified: Chrome model) | 114 | 8 | 205 |
| firefox-windows | 319 | 71 | 8 | 238 |
| firefox-linux | 281 | 95 | 8 | 252 |
| firefox-macos | 333 | 71 | 8 | 224 |
| safari-macos | 0 | 10 | 8 | 618 |

Captured answers are `needs-probe` everywhere. R10.1 completes when the probe runs on every M1 host.

## 2. Chromium: canPlayType and MediaCapabilities

Source path: `HTMLMediaElement::canPlayType` → `GetSupportsType` (empty string for `application/octet-stream`) → `MIMETypeRegistry::SupportsMediaMIMEType` → `media::IsSupportedMediaFormat` → `MimeUtil` in `media/base/mime_util_internal.cc`. `kSupported` maps to "probably", `kMaybeSupported` to "maybe", `kNotSupported` to "".

1. **Container map.** `AddSupportedMediaFormats()` lists every MIME type Chromium knows and the codecs each allows. The collector runs that function under the build flags of an official Chrome build for each OS. `proprietary_codecs = is_chrome_branded || …` comes from `build/config/features.gni`; the other defaults come from `media/media_options.gni`.
   - Defaults: `enable_platform_hevc` is on for Windows, macOS and Linux; `enable_platform_dolby_vision` is on for Windows only; `enable_hls_demuxer` follows `proprietary_codecs`. `enable_platform_ac3_eac3_audio`, `enable_platform_dts_audio`, `enable_platform_ac4_audio` and `enable_platform_mpeg_h_audio` are off for desktop.
   - Result: desktop Chrome rejects AC-3, E-AC-3, DTS, AC-4 and MPEG-H strings outright. It accepts HLS MIME types (`application/x-mpegurl`, `application/vnd.apple.mpegurl`, `audio/mpegurl`, `audio/x-mpegurl`) with H.264, MP3 and AAC.
   - The extracted map is in `source-tables.json`, ids `chromium-media-format-map-<os>`.
2. **No codecs parameter.**
   - `audio/mpeg`, `audio/mp3`, `audio/x-mp3`, `audio/aac` and `audio/flac` imply a default codec, so they return "probably".
   - Every other known container returns "maybe".
   - A codecs parameter on a container with an empty codec set (`audio/flac; codecs="flac"`) returns "".
3. **Codec strings.** `kStringToCodecMap` handles the simple strings; parsers handle `avc1/avc3`, `vp09`, `av01`, `hev1/hvc1` and Dolby Vision.
   - Case matters: `AVC1.42E01E` fails, but the MIME type is lowercased.
   - The legacy `vp9` string is valid only in `video/webm`, and it stays "probably" there.
   - The H.264 profile byte is reduced by constraint flags: `avc1.42E01E` is Baseline, and `avc1.580028` with no flags is Extended.
4. **Maybe vs probably.** Ambiguous strings (`avc1`, `avc3`, `mp4a.40`, an H.264 level outside ISO 14496-10 table A-1 such as `avc1.640063`) downgrade to "maybe".
   - H.264 Extended, High 4:2:2, High 4:4:4 and the scalable, stereo and multiview profiles are "maybe".
   - High 10 is "probably" for clear content because FFmpeg decodes it in proprietary builds.
5. **Decoder support** (`IsDefaultDecoderSupported{Audio,Video}Type`).
   - Always supported: H.264, VP8, AV1 (dav1d, any colour space Chromium understands), VP9 profiles 0/1, and the audio codecs AAC-LC/HE, FLAC, MP3, Opus, Vorbis and PCM.
   - Platform-dependent:
     - VP9 profiles 2/3 need libvpx built with high bit depth.
     - HEVC and Dolby Vision decode profiles come from the GPU process (`platform_has_optional_hevc_decode_support` on Windows, macOS and Linux).
     - xHE-AAC (`mp4a.40.42`) needs the OS decoder on Windows and macOS, and is unsupported on Linux.
   - HDR metadata `smpteSt2094-10/40` is never supported; `smpteSt2086` requires the PQ transfer.
   - Theora is absent from every container set, so `video/ogg; codecs="theora"` is "", while `video/ogg; codecs="vp8"` is "probably".
6. **MediaCapabilities.decodingInfo.** It uses the same parsers with `allow_ambiguous_matches=false`, so `avc1` and `mp4a.40` give `supported:false`, unlike canPlayType's "maybe".
   - Audio-only clear configurations return supported, smooth and powerEfficient all equal to decoder support.
   - Video gets `supported` from the decoder check, and smooth and powerEfficient from the decode-performance history database and GPU factories. Those two are always needs-probe.
   - `media-source` adds an MSE check; that check is not modelled, so those records are needs-probe unless the codec string is invalid.

The matrix includes Edge and Brave, but their records reuse the Chrome model with `confidence: unverified`:

- **Edge** adds closed-source media components: PlayReady, OS codec extensions and possibly AC-3/E-AC-3.
- **Brave** is not Chrome-branded, and `build/args/brave_defaults.gni` at `v1.101.67` does not set `proprietary_codecs`. Whether Brave builds with proprietary codecs is unverified. The probe settles it: Brave without proprietary codecs would answer "" for every H.264 and AAC string.

## 3. Gecko: canPlayType and MediaCapabilities

Source path: `HTMLMediaElement::CanPlayType` (CANPLAY_YES→"probably", MAYBE→"maybe", NO→"") → `DecoderTraits::CanHandleContainerType`.

- **Container order.** With a codecs parameter, the first decoder whose bare MIME type matches decides YES or NO: Ogg (`audio/ogg`, `application/ogg`), Wave (`audio/wave`, `audio/x-wav`, `audio/wav`, `audio/x-pn-wav`), WebM, MP4 (`audio/mp4`, `audio/x-m4a`, `video/mp4`, `video/quicktime`, `video/x-m4v`), MP3, ADTS (`audio/aac`, `audio/aacp`, `audio/x-aac`), FLAC, then Matroska. Without codecs, a supported container gives "maybe". HLS types give "" on desktop (Android only).
- **String-only checks.**
  - Ogg accepts only `opus`, `vorbis` and `flac`, and `video/ogg` is not a Gecko type at all.
  - Wave accepts the whole codecs string `1`, `3`, `6` or `7`.
  - MP3 accepts `mp3`.
  - FLAC ignores the codecs parameter, so `audio/flac; codecs="opus"` is "probably".
- **MP4.**
  - Recognised strings: the six AAC strings in `IsAACCodecString` (`mp4a.40` and `mp4a.40.42` are not among them), `mp3`, `opus`/`Opus`, `flac`/`fLaC`, VP9 strings (including bare `vp9`), AV1, HEVC, and H.264 restricted to profiles 66/77/88/100 at levels 1 to 6.2.
  - So `avc1.6E0028` (High 10), `avc1.7A0028` and bare `avc1` give "". Any other string gives "".
  - Each track must have a platform decoder. The bare container must also pass its default-codec guess, so on Linux without FFmpeg `audio/mp4` fails for every codec.
- **WebM.** WebM takes `opus`, `vorbis`, VP8 and VP9 (video only), and AV1. Strings are exact: `Opus` is "".
- **Platform decoders** (`PDMFactory`):
  - Windows: Media Foundation for H.264, AAC and HEVC (HEVC needs the HEVC Video Extensions and DXVA).
  - Linux: system FFmpeg for H.264, AAC and HEVC.
  - macOS: AppleVT/AppleAT.
  - All OSes: bundled ffvpx/libvpx/dav1d for VP8, VP9, AV1, Opus, Vorbis, FLAC and MP3.
  - The Linux H.264/AAC answers therefore depend on whether the Firefox build on the reference host can load libavcodec: the Ubuntu snap or deb and its FFmpeg. They are `platform-dependent`.
- **decodingInfo.** `CreateVideoDecodingInfo` returns supported=true and smooth=true. powerEfficient is true for hardware decode or for at most 640×480 pixels, and is false under resistFingerprinting. The 640×360 rows are therefore fully modelled (`confidence: unverified`, because the support check behind it was not traced end to end).

## 4. Differences that profiles must reproduce

Chrome-Windows and Firefox-Windows disagree on 51 canPlayType configurations where both answers are decided by source. Examples:

| Query | Chrome | Firefox |
|---|---|---|
| `audio/mpeg`, `audio/mp3`, `audio/flac`, `audio/aac` (bare) | probably | maybe |
| `video/ogg` (bare), `video/ogg; codecs="vp8"` | maybe / probably | "" |
| `audio/wave`, `audio/x-aac`, `audio/aacp`, `audio/x-flac`, `video/quicktime` | "" | maybe |
| `video/3gpp`, `application/x-mpegurl` | maybe | "" |
| `video/mp4; codecs="vp9"` | "" | probably |
| `video/mp4; codecs="avc1"`, `audio/mp4; codecs="mp4a.40"` | maybe | "" |
| `video/mp4; codecs="avc1.6E0028"` (High 10) | probably | "" |
| `video/mp4; codecs="avc1.580028"` (Extended) | maybe | probably |
| `audio/webm; codecs="Opus"`, `audio/ogg; codecs="fLaC"` | probably | "" |
| `audio/wav; codecs="3"` / `"6"` / `"7"` | "" | probably |
| `audio/flac; codecs="flac"` | "" | probably |

## 5. MSE buffering rules

- The spec runs the coded frame eviction algorithm in Prepare Append. When not enough data can be evicted, `appendBuffer()` throws `QuotaExceededError`, and the application must call `remove()` (MSE §5.5.4 Prepare Append).
- Chromium's per-stream demuxer memory limits:
  - Defaults: 12 MiB audio and 150 MiB video.
  - Medium and low settings: 5/80 MiB and 2/30 MiB.
  - Android Go "very low": 1/15 MiB.
  - These are in `source-tables.json`, id `chromium-mse-demuxer-memory-limits`.
- Gecko's eviction thresholds were not extracted in this pass (left for the living-track re-run; prefs `media.mediasource.eviction_threshold.*`, unverified).
- `MediaSource.isTypeSupported` answers are needs-probe (`mse-*` configurations); Chromium's `StreamParserFactory` was not ported.

## 6. Web Audio defaults

From the spec (Web Audio 1.1):

- `latencyHint` defaults to `"interactive"`.
- Without `sampleRate`, the output device's preferred rate is used. Rates must be 3000 to 768000 Hz, otherwise `NotSupportedError`.
- The render quantum is 128 frames unless `renderSizeHint` asks otherwise.

Per browser (`source-tables.json`):

| | Chromium 159 | Gecko 162 |
|---|---|---|
| default sampleRate | device preferred rate | cubeb preferred rate; 44100 when it cannot be read or under resistFingerprinting |
| baseLatency | `max(frames per buffer, renderQuantumSize) / sampleRate`; interactive = hardware buffer size on desktop | device/graph dependent |
| high-latency buffer (`GetHighLatencyBufferSize`; which latency hint uses it was not traced) | Windows: 20 ms rounded up to a multiple of the hardware buffer; Linux/macOS: 20 ms rounded up to a power of two | not extracted |
| outputLatency | quantised to 8 ms without microphone permission, 1 ms with it | graph latency; under resistFingerprinting fixed at 0.04 s (Windows), 0.025 s (Linux), 512/sampleRate (macOS) |
| maxChannelCount | device | device; 2 under resistFingerprinting |
| autoplay | `--autoplay-policy` switch or the unified autoplay feature (document user activation) | `media.autoplay.default` = 1 |

Device-dependent values (default sampleRate, baseLatency, outputLatency, maxChannelCount) are `wa-*` records marked needs-probe. They must be captured per reference host and audio device. The R13 virtual audio devices (PipeWire, SysVAD, AudioServerPlugIn) decide what the browser sees.

## 7. EME (R10.2)

`key-systems.json` has one recipe per key system:

| Key system | Chrome | Edge | Firefox | Safari | Lite mode |
|---|---|---|---|---|---|
| Clear Key `org.w3.clearkey` | yes (cenc and cbcs; no persistent-license) | unverified | yes (persistent-license behind a pref; Linux EME pref off) | needs-probe | implement in lite (spec licence formats) |
| Widevine `com.widevine.alpha` | bundled component | needs-probe | downloaded GMP; L3 robustness | no | blocked by licence |
| PlayReady `com.microsoft.playready.recommendation[.3000]` | Windows, hardware-secure only, not in incognito | documented by Microsoft | Windows, behind the release origin filter | no | Windows only, via Media Foundation (needs-probe) |
| FairPlay `com.apple.fps[.*]` | no | no | no | macOS (sinf/skd/cenc; cbcs/cenc) | blocked (AVFoundation only) |

The `eme-*` matrix entries test each key system with seven configurations: mp4 cenc, webm, cbcs, persistent-license, robustness, HEVC and distinctiveIdentifier=required. The answers the source fixes:

- **Chromium Clear Key:** grants mp4, webm and cbcs. Rejects persistent-license, non-empty robustness and distinctiveIdentifier=required.
- **Chromium FairPlay strings and the legacy `com.microsoft.playready`:** rejected.
- **Chromium PlayReady on Linux and macOS:** rejected.
- **Gecko Clear Key on Windows and macOS:** rejects persistent-license and distinctiveIdentifier=required.

## 8. Lite-mode decoder routing (proposal, from source prior art)

Lite mode should route each codec as Gecko's `PDMFactory` does: the OS decoder first for patent-encumbered formats, bundled open-source decoders for the rest.

| Codec | Windows | macOS | Linux | Fallback |
|---|---|---|---|---|
| H.264 | Media Foundation | VideoToolbox | VA-API, else FFmpeg | FFmpeg (licensing decision needed) |
| HEVC | Media Foundation (HEVC Video Extensions + DXVA) | VideoToolbox | VA-API | none: report as the profile's browser does |
| AAC / xHE-AAC | Media Foundation | AudioToolbox | FFmpeg | FFmpeg |
| VP8 / VP9 | libvpx | libvpx | libvpx | n/a |
| AV1 | dav1d (hardware where present) | dav1d | dav1d | n/a |
| Opus, Vorbis, FLAC, MP3, PCM | bundled (FFmpeg/libopus/libvorbis) | bundled | bundled | n/a |
| AC-3/E-AC-3, DTS, AC-4 | profile-dependent; desktop Chrome and Firefox reject them | | | n/a |

The answers lite mode reports must come from the profile's records, not from what lite can decode. For example, lite must answer "" for `video/mp4; codecs="vp9"` in a Chrome profile even though it could decode it.

Codec patent licensing for bundling H.264, HEVC and AAC decoders, and the build of every codec into lite mode, belong to R7 and a decision record. They were not researched here.

## 9. The codec probe

`tools/collectors/media-types/probe/codec-probe.html` loads `research/media/codec-matrix.json` from the repository root served on `http://127.0.0.1` (a secure context). It runs each entry in order with a 5 s timeout and publishes `{ meta, results }` on `window.__codecProbeResult` and in `#result`.

Planned runs:

- **Coverage:** every M1 host (Windows 11 26100/26200 × Chrome/Edge/Brave × three GPUs; Ubuntu 24.04 × Chrome/Firefox × iGPU and dGPU) and a macOS host for Safari.
- **Session modes:** ordinary and `automation-defaults`.
- **Gesture:** after a click on `#gesture`, so Web Audio and autoplay are unlocked. One extra run without the gesture captures `state-before-gesture`.
- **Merging:** the harness saves the run under `harvest/<date>/<host>/<browser>/codec-probe.json`. `node tools/collectors/media-types/probe/apply-run.mjs <run> <browser>-<os> <host>` writes `captured` into the records and marks a record `conflict` when a probe contradicts a `source-model` answer.
- **Headless:** the probe must run headed on grid hosts. Headless sessions can lack the GPU decoders that HEVC, Dolby Vision and MediaCapabilities `powerEfficient` depend on.

## 10. Not covered in this pass

- WebXR Test API exposure and on-device speech recognition (plan question 6).
- WebCodecs and encodingInfo models.
- MSE `isTypeSupported` models and Gecko MSE eviction prefs.
- Safari answers (no pinned Safari; the WebKit stand-in tag is used only for key-system names).
- Lite-mode codec build and licensing (R7).

All are listed in `research/notes/R10-notes.md`.
