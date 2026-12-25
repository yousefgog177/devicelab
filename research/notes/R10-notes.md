# R10 notes (research sub-agent, 2026-12-20)

## What was searched and fetched
- **Chromium 159.0.8154.112.** About 30 files fetched with `fetchCached` into `.cache/sources/media-types/159.0.8154.112/`:
  - `media/base/supported_types.cc`, `mime_util_internal.cc`, `video_codec_string_parsers.cc`, `video_codecs.h`, `media_switches.cc`, `key_systems_impl.cc`, `audio_latency.cc`, `demuxer_memory_limit.h`
  - `media/media_options.gni`, `media/BUILD.gn`, `build/config/features.gni`
  - Blink `html_media_element.cc`, `mime_type_registry.cc`, `media_capabilities.cc`, `audio_context.cc`
  - `content/renderer/media/render_media_client.cc`
  - Widevine `widevine.gni`, `widevine_cdm_common.h`, the component installer
  - `components/cdm/renderer/key_system_support_update.cc`, PlayReady `playready.gni`, `playready_cdm_common.h`, `playready_key_system_info.cc`
- **Gecko FIREFOX_162_0_1_RELEASE.** About 27 files:
  - `dom/media/DecoderTraits.cpp`; the MP4, WebM, Matroska, Ogg, Wave, FLAC, MP3 and ADTS decoders; `VideoUtils.cpp`
  - `PDMFactory.cpp`, the agnostic, FFmpeg and WMF decoder modules
  - `mediaelement/HTMLMediaElement.cpp`, `MediaCapabilities.cpp`
  - `eme/KeySystemConfig.cpp`, `KeySystemNames.h`, `EMEUtils.*`
  - `webaudio/AudioContext.cpp`, `CubebUtils.cpp`
  - `StaticPrefList.yaml`, `browser/app/profile/firefox.js`, `nsMimeTypes.h`
  - Paths that moved: HTMLMediaElement is under `dom/media/mediaelement/`; MatroskaDecoder is under `dom/media/webm/`.
- **WebKit `WebKit-7625.2.8.18.3`.** `CDMFairPlayStreaming.cpp` and `CDMClearKey.cpp`. This is the same stand-in tag R11 chose, because no Safari pin exists in `research/pins.json`. raw.githubusercontent.com returned 429 for WebKit; `github.com/<repo>/raw/<tag>/...` worked.
- **brave-core v1.101.67.** `build/args/brave_defaults.gni` and `build/commands/lib/config.ts`.
- **Specs and vendor docs** (read for prose, cached under `.cache/sources/media-types/docs/`):
  - Specs: EME (Clear Key §9.1), Web Audio 1.1 (§2.4 sample rates, latencyHint and renderSizeHint), MSE (Prepare Append, QuotaExceededError), Media Capabilities, the WebCodecs codec registry
  - Microsoft: PlayReady key-system strings, Hardware DRM
  - Apple: FairPlay Streaming page
  - widevine.com home page
- **Not usable:** two learn.microsoft.com PlayReady URLs returned 404.

## What was built
- **Collector** `tools/collectors/media-types/` (`index.mjs`, `sources.mjs`, `matrix.mjs`, `models.mjs`, `validate.mjs`). It ran, the output is deterministic (a re-run gives byte-identical files), and all 12 output files pass ajv.
  - **Downloads:** 50 source files.
  - **Extraction from source text:**
    - Chromium `kStringToCodecMap`.
    - The Chromium container map, by evaluating `AddSupportedMediaFormats()` (a small preprocessor/statement interpreter) under Chrome-branded flags per OS.
    - GN default expressions.
    - Key-system strings.
    - MSE memory limits.
    - Gecko container MIME lists and codec strings.
    - 19 Gecko media prefs.
    - Widevine GMP prefs.
    - WebKit key-system checks.
  - **Matrix:** 636 configurations in `matrix.mjs`. They cover 7 API families: canPlayType 290, MSE isTypeSupported 35, decodingInfo 148, encodingInfo 29, WebCodecs 60, EME 56, Web Audio 18.
  - **Models:**
    - Chromium canPlayType: a port of `ParseCodecHelper`, `AreSupportedCodecs`, `IsCodecSupported`, `IsDefaultDecoderSupported*Type` and `ParseAVCCodecId`, plus simplified VP9/AV1/HEVC/DV parsers.
    - Chromium decodingInfo: validity and audio-only rules.
    - Gecko canPlayType: `DecoderTraits` order, the per-container codec rules, and a per-OS PDM table.
    - Gecko decodingInfo: `CreateVideoDecodingInfo`.
    - EME: a subset of the Clear Key and registry rules.
    - Web Audio: the sample-rate range.
- **Probe page** `tools/collectors/media-types/probe/codec-probe.html` + `codec-probe.js`, and a merge tool `probe/apply-run.mjs`. Neither was run (no reference hosts; the optional local run was skipped).
- **Hand-written records:** `research/media/key-systems.json` (R10.2).
- **Prose:** `research/media.md`.

## Assumptions
- **Chrome build flags.** They are not read from an args.gn of the official build. They are derived from GN defaults: `proprietary_codecs` follows `is_chrome_branded`, and `enable_platform_hevc` and `platform_has_optional_hevc_decode_support` are on for Windows, macOS and Linux. `ENABLE_FFMPEG_VIDEO_DECODERS` is true on desktop (`media_use_ffmpeg && !(android && arm)`). `ENABLE_IAMF_TOOLS` follows `media_use_iamf_tools = true`. Official-build overrides are possible: unverified.
- **Edge and Brave** reuse the Chrome model with `confidence: unverified`. Brave `proprietary_codecs` is **unverified**: `brave_defaults.gni` does not set it, Brave is not `is_chrome_branded`, and no other brave-core file checked sets it. The Brave records mark every inherited answer unverified, and the probe settles it.
- **Chromium VP9 profile 2/3** depends on libvpx high-bit-depth capability; recorded as platform-dependent.
- **Chromium HLS:** `application/x-mpegurl` etc. are answered from the container map ("maybe" bare, "probably" with H.264/AAC). No runtime feature gate was found in the files read. Needs probe confirmation.
- **Gecko PDM table per OS** is a model of `PDMFactory` startup order, not a full trace:
  - Windows: H.264/AAC are YES (WMF), assuming a non-N Windows edition.
  - Linux: H.264/AAC/HEVC depend on system FFmpeg.
  - macOS: HEVC is platform-dependent.
- **Gecko decodingInfo** "supported" was not traced through `CreateNonWebRTCDecodingInfo`, so those records are `unverified`.
- **Gecko Clear Key on Linux** (EME pref false by default) is left as no-model; whether Clear Key bypasses `media.eme.enabled` was not confirmed.
- **The Chromium HEVC parser port** checks only the shape of the string. The matrix uses well-formed strings, so this does not change answers.

## Blocked / left for re-runs
- **R10.1 captures:** the probe has to run on every M1 host, headed, in ordinary and automation-default sessions.
- **WebCodecs, encodingInfo, WebRTC and MSE isTypeSupported models:** not ported, so they come from probes only. Next sources to port: Chromium `media/base/stream_parser_factory.cc` (MSE), `third_party/blink/renderer/modules/webcodecs/*` and `media/video/gpu_video_accelerator_factories`.
- **Gecko MSE eviction prefs** (`media.mediasource.eviction_threshold.*`) and **Gecko Web Audio latency** were not extracted.
- **WebXR Test API and on-device speech recognition** (question 7) were not researched.
- **Safari:** all answers are needs-probe. When R2/R5 pin Safari, re-run with the matching WebKit tag and add a WebKit model (`MediaPlayerPrivateAVFoundationObjC::supportsType`, `AVAssetMIMETypeCache`).
- **Lite-mode codec builds and patent licensing** for H.264/HEVC/AAC belong to R7 and a decision record.
- **Decision needed** (`research/decisions.md`, not written by this agent): the lite-mode behaviour for Widevine and FairPlay, which are blocked by licensing.
- **Local probe:** optional on this Windows host (Edge 159.0.4402.55 and Brave 1.101.67 are installed); skipped as allowed.
