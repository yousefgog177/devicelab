// r2-differences: builds research/browsers/differences.json from the R2 collector outputs plus a curated set of
// behaviour records whose citations are located in the cached sources at run time (a missing needle fails the
// build). Records that need the difference probe carry "status": "needs-probe" and the micro-test to run.
//
// Inputs: research/browsers/{bcd-diff,ua-ch,gecko-prefs,webkit-prefs,chromium-features,blink-features,
//         exception-messages,brave-diff,edge-policies}.json and the source files listed in SOURCES.
// Usage:  node tools/collectors/r2-differences/index.mjs   (run after the other R2 collectors)
// Output: research/browsers/differences.json
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, RESEARCH, ROOT, stableStringify } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const C = pins.browsers.chrome.sourceTag, G = pins.browsers.firefox.sourceTag, B = pins.browsers.brave.sourceTag;
const W = 'WebKit-7625.2.8.18.3'; // newest published tag on the Safari 27.2 branch; see webkit-prefs.json header
const load = async (n) => JSON.parse(await readFile(path.join(RESEARCH, 'browsers', `${n}.json`), 'utf8'));
const [bcd, uach, gecko, webkit, crf, blinkf, exc, brave, edge] = await Promise.all(
  ['bcd-diff', 'ua-ch', 'gecko-prefs', 'webkit-prefs', 'chromium-features', 'blink-features', 'exception-messages', 'brave-diff', 'edge-policies'].map(load));

// ---------- sources read for line citations ----------
const SOURCES = {
  domTimer: ['chromium/chromium', 'chromium/src', C, 'third_party/blink/renderer/core/scheduler/dom_timer.cc'],
  timeClamper: ['chromium/chromium', 'chromium/src', C, 'third_party/blink/renderer/core/timing/time_clamper.h'],
  uaUtils: ['chromium/chromium', 'chromium/src', C, 'components/embedder_support/user_agent_utils.cc'],
  geckoTimeout: ['mozilla-firefox/firefox', 'mozilla-firefox/firefox', G, 'dom/base/TimeoutManager.cpp'],
  geckoRFP: ['mozilla-firefox/firefox', 'mozilla-firefox/firefox', G, 'toolkit/components/resistfingerprinting/nsRFPService.cpp'],
  geckoHttp: ['mozilla-firefox/firefox', 'mozilla-firefox/firefox', G, 'netwerk/protocol/http/nsHttpHandler.cpp'],
  wkTimer: ['WebKit/WebKit', 'WebKit/WebKit', W, 'Source/WebCore/page/DOMTimer.cpp'],
  wkPerf: ['WebKit/WebKit', 'WebKit/WebKit', W, 'Source/WebCore/page/Performance.cpp'],
  wkSeconds: ['WebKit/WebKit', 'WebKit/WebKit', W, 'Source/WTF/wtf/Seconds.h'],
  wkUA: ['WebKit/WebKit', 'WebKit/WebKit', W, 'Source/WebCore/platform/mac/UserAgentMac.mm'],
};
const text = {};
for (const [k, [mirror, , rev, p]] of Object.entries(SOURCES)) text[k] = await fetchCached('r2-differences', rev, raw(mirror, rev, p), p);
function cite(k, needle, span = 0) {
  const [, repo, rev, p] = SOURCES[k];
  const idx = text[k].indexOf(needle);
  if (idx < 0) throw new Error(`needle not found in ${p}: ${needle}`);
  const a = text[k].slice(0, idx).split('\n').length;
  return { kind: 'source', repo, path: p, revision: rev, lines: span ? `${a}-${a + span}` : String(a), checked: CHECKED };
}
// Citations taken from collector records (their own sources already carry path + lines).
const firstSrc = (rec) => rec.sources[0];
const geckoPref = (name) => { const r = gecko.records.find((x) => x.name === name); if (!r) throw new Error(`gecko pref ${name}`); return r; };
const gv = (name) => geckoPref(name).effective['release-windows-x64']?.value;
const gsrc = (name) => { const r = geckoPref(name); const e = r.effective['release-windows-x64'] ?? r.effective['release-linux-x64']; return { kind: 'source', repo: 'mozilla-firefox/firefox', path: e.file, revision: G, lines: String(e.line), checked: CHECKED }; };
const wkPref = (name) => { const r = webkit.records.find((x) => x.name === name); if (!r) throw new Error(`webkit pref ${name}`); return r; };
const crFeat = (name) => { const r = crf.records.find((x) => x.name === name); if (!r) throw new Error(`chromium feature ${name}`); return r; };
const blinkFeat = (name) => { const r = blinkf.records.find((x) => x.name === name); if (!r) throw new Error(`blink feature ${name}`); return r; };
const braveRec = (id) => { const r = brave.records.find((x) => x.id === id); if (!r) throw new Error(`brave ${id}`); return r; };
const edgeRec = (name) => { const r = edge.records.find((x) => x.name === name); if (!r) throw new Error(`edge ${name}`); return r; };
const excRec = (id) => { const r = exc.records.find((x) => x.id === id); if (!r) throw new Error(`exception ${id}`); return r; };
const uaRec = (id) => uach.records.find((x) => x.id === id);
const bcdSrc = { kind: 'dataset', name: '@mdn/browser-compat-data', version: bcd.revision, url: `https://github.com/mdn/browser-compat-data/releases/tag/v${bcd.revision}`, retrieved: CHECKED };
const vdoc = (url) => ({ kind: 'vendor-doc', url, retrieved: CHECKED });

// ---------- lite feature areas (plans/05-lite-engine.md section headings) ----------
// Each maps BCD feature ids by prefix so every area gets a sourced API-presence difference list.
const AREAS = {
  'platform-surface': [/^javascript\./, /^api\.(DOMException|structuredClone|queueMicrotask|globalThis|Window\.(self|globalThis|crossOriginIsolated|isSecureContext))/],
  dom: [/^api\.(Node|Element|Document|DocumentFragment|ShadowRoot|MutationObserver|Range|StaticRange|TreeWalker|NodeIterator|CharacterData|Text|Attr|NamedNodeMap|DOMTokenList|HTMLCollection|NodeList|CustomElementRegistry|EventTarget|Event|CustomEvent|AbortController|AbortSignal)(\.|$)/],
  'html-parser': [/^html\.(elements|global_attributes)\.(script|template|noscript|iframe|link|meta|base)\b/, /^api\.(HTMLScriptElement|HTMLTemplateElement|DOMParser|XMLSerializer|Document\.parseHTMLUnsafe|Element\.setHTMLUnsafe)/],
  forms: [/^html\.elements\.(input|select|textarea|button|form|fieldset|label|option|optgroup|datalist|output|progress|meter|selectedcontent)\b/, /^api\.(HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement|HTMLFormElement|ValidityState|FormData|ElementInternals|SubmitEvent|FormDataEvent)(\.|$)/],
  editing: [/^api\.(Selection|InputEvent|EditContext|Document\.execCommand|HTMLElement\.(contentEditable|isContentEditable|editContext))/, /^html\.global_attributes\.contenteditable/],
  'event-loop': [/^api\.(setTimeout|setInterval|clearTimeout|clearInterval|queueMicrotask|requestIdleCallback|Window\.(requestAnimationFrame|requestIdleCallback|setTimeout|setInterval|queueMicrotask)|Scheduler|TaskController|TaskSignal|TaskPriorityChangeEvent|MessageChannel|MessagePort)(\.|$)/],
  css: [/^css\.(selectors|at-rules|types|properties\.(color|font|text|background|border|margin|padding|width|height|position|z-index|opacity|visibility|transform|filter|mask|clip|overflow|cursor|content|counter|list|quotes|appearance|accent|caret|outline|box-shadow|word|white-space|letter|line|writing|direction|unicode|hyphens|tab-size|user-select|pointer-events|touch-action|will-change|contain|container|view-transition|anchor|position-anchor|inset|field-sizing|interpolate-size|reading))/, /^api\.(CSS|CSSStyleSheet|CSSRule|CSSStyleDeclaration|StyleSheet|MediaQueryList|CSSStyleValue|StylePropertyMap)/],
  animation: [/^css\.(properties\.(animation|transition|offset|scroll-timeline|view-timeline|animation-timeline|animation-range)|at-rules\.keyframes)/, /^api\.(Animation|KeyframeEffect|AnimationEvent|TransitionEvent|AnimationTimeline|DocumentTimeline|ScrollTimeline|ViewTimeline|Element\.animate|Document\.(startViewTransition|getAnimations)|ViewTransition)/],
  layout: [/^css\.properties\.(display|grid|flex|align|justify|place|gap|row-gap|column-gap|order|float|clear|aspect-ratio|box-sizing|min-|max-|inline-size|block-size|columns|column-|break-|orphans|widows|table-layout|vertical-align|text-align|masonry|grid-lanes)/],
  scrolling: [/^css\.properties\.(scroll|overscroll|scrollbar)/, /^api\.(Element\.(scroll|scrollTo|scrollBy|scrollIntoView|scrollTop|scrollLeft|onscrollend)|Window\.(scroll|scrollTo|scrollBy|onscrollend)|Document\.(onscrollend|scrollingElement))/],
  'fragmentation-print': [/^css\.(at-rules\.page|properties\.(page|break-|print-color-adjust|box-decoration-break))/, /^api\.Window\.(print|onbeforeprint|onafterprint)/],
  geometry: [/^api\.(DOMRect|DOMRectReadOnly|DOMPoint|DOMPointReadOnly|DOMQuad|DOMMatrix|DOMMatrixReadOnly|Element\.(getBoundingClientRect|getClientRects|checkVisibility)|ResizeObserver|IntersectionObserver|ResizeObserverEntry|IntersectionObserverEntry|VisualViewport)(\.|$)/],
  'text-fonts': [/^css\.(at-rules\.font-|properties\.(font|text-|letter-spacing|word-spacing|line-height|hyphen|white-space|text-wrap))/, /^api\.(FontFace|FontFaceSet|FontFaceSetLoadEvent|Document\.fonts|Window\.queryLocalFonts|FontData|Intl\.Segmenter)/],
  'paint-compositing': [/^css\.properties\.(opacity|filter|backdrop-filter|mix-blend-mode|isolation|clip-path|mask|box-shadow|will-change|paint-order|shape-)/, /^css\.types\.(filter-function|blend-mode)/],
  'color-management': [/^css\.types\.color/, /^css\.(properties\.(color-scheme|forced-color-adjust|print-color-adjust|dynamic-range-limit)|at-media\.(color-gamut|dynamic-range|forced-colors|prefers-color-scheme))/, /^api\.(CanvasRenderingContext2D\.colorSpace|ImageData\.colorSpace)/],
  images: [/^html\.elements\.(img|picture|source)\b/, /^api\.(HTMLImageElement|ImageDecoder|ImageBitmap|createImageBitmap|Window\.createImageBitmap|ImageData)(\.|$)/, /^mediatypes\.image/],
  screenshots: [/^api\.(MediaDevices\.getDisplayMedia|CaptureController|RestrictionTarget|CropTarget|BrowserCaptureMediaStreamTrack)/],
  canvas2d: [/^api\.(CanvasRenderingContext2D|OffscreenCanvas|OffscreenCanvasRenderingContext2D|HTMLCanvasElement|Path2D|CanvasGradient|CanvasPattern|TextMetrics)(\.|$)/],
  webgl: [/^api\.(WebGL|WEBGL_|EXT_|OES_|ANGLE_|KHR_|OVR_)/],
  webgpu: [/^api\.GPU/, /^api\.(Navigator|WorkerNavigator)\.gpu/],
  webnn: [/^api\.ML/, /^api\.(Navigator|WorkerNavigator)\.ml/],
  fetch: [/^api\.(fetch|Window\.fetch|Request|Response|Headers|XMLHttpRequest|WebSocket|WebSocketStream|WebTransport|EventSource|Navigator\.sendBeacon|ReadableStream|WritableStream|TransformStream)(\.|$)/, /^http\.(headers|methods|status|data-url|mixed-content|permissions-policy|resource-hints)/],
  cookies: [/^http\.headers\.(Set-Cookie|Cookie)/, /^api\.(CookieStore|CookieStoreManager|CookieChangeEvent|Document\.(cookie|requestStorageAccess|hasStorageAccess|requestStorageAccessFor|hasUnpartitionedCookieAccess))/],
  storage: [/^api\.(Storage|Window\.(localStorage|sessionStorage|indexedDB|caches)|IDB|CacheStorage|Cache|StorageManager|StorageEvent|FileSystem|FileSystemHandle|FileSystemFileHandle|FileSystemDirectoryHandle|FileSystemSyncAccessHandle|Navigator\.storage|StorageBucket)/],
  navigation: [/^api\.(Navigation|NavigateEvent|NavigationHistoryEntry|NavigationTransition|NavigationDestination|History|Location|PopStateEvent|HashChangeEvent|PageTransitionEvent|PageRevealEvent|PageSwapEvent|Window\.(open|history|location|onpagehide|onpageshow|onbeforeunload|onunload))(\.|$)/, /^html\.elements\.(a|area|form)\.(target|rel|referrerpolicy|download|ping)/],
  workers: [/^api\.(Worker|SharedWorker|ServiceWorker|ServiceWorkerContainer|ServiceWorkerRegistration|ServiceWorkerGlobalScope|DedicatedWorkerGlobalScope|SharedWorkerGlobalScope|WorkerGlobalScope|WorkerNavigator|WorkerLocation|Worklet|Clients|Client|WindowClient|ExtendableEvent|FetchEvent)(\.|$)/],
  input: [/^api\.(PointerEvent|MouseEvent|WheelEvent|KeyboardEvent|TouchEvent|Touch|TouchList|FocusEvent|CompositionEvent|DataTransfer|DragEvent|Clipboard|ClipboardEvent|ClipboardItem|Keyboard|KeyboardLayoutMap|Gamepad|GamepadEvent|Element\.(setPointerCapture|requestPointerLock))(\.|$)/],
  dialogs: [/^html\.elements\.dialog/, /^api\.(HTMLDialogElement|Window\.(alert|confirm|prompt)|HTMLElement\.(showPopover|hidePopover|togglePopover|popover)|ToggleEvent|CloseWatcher)/, /^html\.global_attributes\.popover/],
  accessibility: [/^api\.(Element\.(aria|role)|ElementInternals\.(aria|role))/, /^html\.global_attributes\.(aria|role|inert|hidden|tabindex|accesskey)/, /^css\.at-rules\.media\.(prefers-reduced-motion|prefers-contrast|forced-colors|prefers-reduced-transparency)/],
  media: [/^api\.(HTMLMediaElement|HTMLVideoElement|HTMLAudioElement|MediaSource|ManagedMediaSource|SourceBuffer|MediaStream|MediaStreamTrack|MediaRecorder|MediaDevices|RTC|VideoDecoder|VideoEncoder|AudioDecoder|AudioEncoder|VideoFrame|EncodedVideoChunk|MediaCapabilities|PictureInPicture|MediaSession|TextTrack|VTTCue)/, /^html\.elements\.(video|audio|track)\b/, /^mediatypes\.(audio|video)/],
  'web-audio': [/^api\.(AudioContext|BaseAudioContext|OfflineAudioContext|AudioNode|AudioParam|AudioBuffer|AudioWorklet|AudioWorkletNode|AudioWorkletProcessor|AudioWorkletGlobalScope|AnalyserNode|OscillatorNode|GainNode|BiquadFilterNode|ConvolverNode|DelayNode|DynamicsCompressorNode|PannerNode|StereoPannerNode|WaveShaperNode|ChannelMergerNode|ChannelSplitterNode|ConstantSourceNode|IIRFilterNode|AudioBufferSourceNode|MediaElementAudioSourceNode|MediaStreamAudioSourceNode|MediaStreamAudioDestinationNode|AudioDestinationNode|AudioListener|PeriodicWave|AudioScheduledSourceNode|OfflineAudioCompletionEvent|AudioProcessingEvent|ScriptProcessorNode)(\.|$)/],
  eme: [/^api\.(MediaKeys|MediaKeySession|MediaKeySystemAccess|MediaKeyStatusMap|MediaKeyMessageEvent|MediaEncryptedEvent|Navigator\.requestMediaKeySystemAccess|HTMLMediaElement\.(mediaKeys|setMediaKeys|onencrypted|onwaitingforkey))/],
  'webxr-speech': [/^api\.(XR|SpeechSynthesis|SpeechSynthesisUtterance|SpeechSynthesisVoice|SpeechSynthesisEvent|SpeechSynthesisErrorEvent|SpeechRecognition|SpeechGrammar|Navigator\.xr|Window\.speechSynthesis)/],
  permissions: [/^api\.(Permissions|PermissionStatus|Navigator\.(permissions|geolocation|bluetooth|usb|hid|serial|clipboard|mediaDevices|getBattery|requestMIDIAccess|wakeLock|credentials|share|canShare)|Geolocation|Bluetooth|USB|HID|Serial|BatteryManager|WakeLock|Sensor|Accelerometer|Gyroscope|Magnetometer|AmbientLightSensor|DeviceOrientationEvent|DeviceMotionEvent|PublicKeyCredential|CredentialsContainer|IdentityCredential|DigitalCredential|Notification|PushManager)(\.|$)/, /^http\.headers\.Permissions-Policy/],
  'browser-ui': [/^api\.(Window\.(screen|screenX|screenY|outerWidth|outerHeight|innerWidth|innerHeight|devicePixelRatio|matchMedia|getScreenDetails|documentPictureInPicture|navigator)|Screen|ScreenOrientation|ScreenDetails|ScreenDetailed|Element\.requestFullscreen|Document\.(fullscreenElement|exitFullscreen)|WindowControlsOverlay|DocumentPictureInPicture|BarProp|Navigator\.(windowControlsOverlay|setAppBadge|clearAppBadge))/, /^manifests\./],
  extensions: [/^webextensions\./],
  'profile-values': [/^api\.(Navigator\.(userAgent|userAgentData|platform|vendor|language|languages|hardwareConcurrency|deviceMemory|maxTouchPoints|oscpu|appVersion|connection|pdfViewerEnabled|plugins|mimeTypes|cookieEnabled|doNotTrack|globalPrivacyControl|webdriver)|NavigatorUAData|NetworkInformation)/, /^http\.headers\.(Sec-CH-|User-Agent|Accept-CH|Critical-CH|Device-Memory|DPR|Viewport-Width|Downlink|ECT|RTT|Save-Data|Sec-GPC)/],
  performance: [/^api\.(Performance|PerformanceObserver|PerformanceEntry|PerformanceMark|PerformanceMeasure|PerformanceResourceTiming|PerformanceNavigationTiming|PerformancePaintTiming|PerformanceEventTiming|LargestContentfulPaint|LayoutShift|PerformanceLongTaskTiming|PerformanceLongAnimationFrameTiming|PerformanceServerTiming|PerformanceElementTiming|Window\.performance)(\.|$)/, /^http\.headers\.(Server-Timing|Timing-Allow-Origin)/],
};
const FAMILIES = ['chromium', 'gecko', 'webkit'];
const records = [];
const add = (r) => records.push({ review: 'draft', ...r });

// ---------- 1. BCD-derived API-presence difference lists, one per area ----------
for (const [area, res] of Object.entries(AREAS)) {
  const hits = bcd.records.filter((r) => res.some((re) => re.test(r.feature)));
  const per = {};
  for (const fam of FAMILIES) {
    const key = fam === 'chromium' ? 'chrome' : fam === 'gecko' ? 'firefox' : 'safari';
    const unsupported = hits.filter((r) => r.stateAtCurrent[key] !== 'yes');
    const onlyHere = hits.filter((r) => r.stateAtCurrent[key] === 'yes' && Object.entries(r.stateAtCurrent).filter(([b]) => b !== 'edge').every(([b, s]) => b === key || s !== 'yes'));
    per[fam] = { notFullySupported: unsupported.length, onlyThisFamily: onlyHere.length, examplesOnlyThisFamily: onlyHere.slice(0, 8).map((r) => r.feature), examplesNotSupported: unsupported.slice(0, 8).map((r) => `${r.feature} (${r.stateAtCurrent[key]})`) };
  }
  const edgeDiff = hits.filter((r) => r.stateAtCurrent.chrome !== r.stateAtCurrent.edge).map((r) => r.feature);
  add({
    id: `diff-bcd-${area}`,
    area,
    kind: hits.length ? 'difference' : 'no-known-difference',
    description: hits.length
      ? `API presence differences in the ${area} area among current stable Chrome ${bcd.currentStable.chrome.version}, Edge ${bcd.currentStable.edge.version}, Firefox ${bcd.currentStable.firefox.version} and Safari ${bcd.currentStable.safari.version} (BCD features matched by the area's prefix rules: ${hits.length}). Full list: research/browsers/bcd-diff.json filtered by these prefixes.`
      : `No BCD feature matched this area's prefix rules; behaviour differences, if any, need the difference probe.`,
    values: { chromium: per.chromium, gecko: per.gecko, webkit: per.webkit, ...(edgeDiff.length ? { edge: { differsFromChrome: edgeDiff.slice(0, 20), count: edgeDiff.length } } : {}) },
    status: hits.length ? 'sourced' : 'needs-probe',
    ...(hits.length ? {} : { probe: { test: `difference probe: feature-detect every interface in the ${area} area`, expect: 'identical presence in all three families, or a list of differences' } }),
    sources: [bcdSrc],
  });
}

// ---------- 2. Curated behaviour records ----------
// Timers: nesting clamp
add({
  id: 'diff-timer-nesting-clamp', area: 'event-loop', kind: 'difference',
  description: 'Minimum delay applied to nested setTimeout/setInterval. HTML: when nesting level > 5, a timeout below 4 ms becomes 4 ms.',
  values: {
    chromium: { clampMs: 4, appliesWhen: 'nesting_level_ > 6 (Blink counts from 1, equivalent to the spec\'s > 5)', setTimeoutZeroUnnested: 'not clamped' },
    gecko: { clampMs: gv('dom.min_timeout_value'), appliesWhen: `nesting level >= dom.clamp.timeout.nesting.level (${gv('dom.clamp.timeout.nesting.level')})` },
    webkit: { oneShotTimers: 'clamped only from nesting level 10 (maxTimerNestingLevelForOneShotTimers)', repeatingTimers: 'clamped from nesting level 5; minimum interval 1 ms', clampMs: 'ScriptExecutionContext::minimumDOMTimerInterval() — value not in the cited file' },
  },
  status: 'needs-probe',
  probe: { test: 'Chain setTimeout(f, 0) 20 times and record performance.now() deltas per level; same for setInterval(f, 0) over 20 ticks. Run on the same host in Chrome, Firefox and Safari.', expect: 'Chromium and Gecko: ~0 ms for levels 1-5, >= 4 ms afterwards. WebKit: confirm the level (10 for one-shot) and the clamp value.' },
  sources: [cite('domTimer', 'constexpr int kSpecCompliantMaxTimerNestingLevel = 6;', 1), cite('domTimer', 'if (nesting_level_ > max_timer_nesting_level && timeout < kMinimumInterval) {', 2), cite('geckoTimeout', 'TimeDuration TimeoutManager::CalculateDelay(Timeout* aTimeout) const {', 12), gsrc('dom.clamp.timeout.nesting.level'), gsrc('dom.min_timeout_value'), cite('wkTimer', 'static constexpr Seconds minIntervalForOneShotTimers { 0_ms };', 4), cite('wkTimer', 'Seconds DOMTimer::intervalClampedToMinimum() const', 16)],
});
add({
  id: 'diff-timer-setinterval-1ms', area: 'event-loop', kind: 'difference',
  description: 'Historical 1 ms floor on setInterval.',
  values: {
    chromium: { floorMs: crFeat('SetIntervalWithoutClamp').defaultByPlatform.win === 'enabled' ? 0 : 1, via: `SetIntervalWithoutClamp ${crFeat('SetIntervalWithoutClamp').defaultByPlatform.win}` },
    gecko: { floorMs: 'none in CalculateDelay (only the nesting clamp)' },
    webkit: { floorMs: 1, via: 'minIntervalForRepeatingTimers { 1_ms }' },
  },
  status: 'sourced',
  sources: [firstSrc(crFeat('SetIntervalWithoutClamp')), cite('domTimer', 'if (!single_shot && !blink::features::IsSetIntervalWithoutClampEnabled()) {', 2), cite('geckoTimeout', 'TimeDuration TimeoutManager::CalculateDelay(Timeout* aTimeout) const {', 12), cite('wkTimer', 'static constexpr Seconds minIntervalForRepeatingTimers { 1_ms };')],
});
add({
  id: 'diff-timer-background-throttling', area: 'event-loop', kind: 'difference',
  description: 'Throttling of timers in background or hidden pages.',
  values: {
    chromium: { intensiveWakeUpThrottling: crFeat('IntensiveWakeUpThrottling').defaultByPlatform.win },
    gecko: { 'dom.min_background_timeout_value': gv('dom.min_background_timeout_value'), 'dom.timeout.enable_budget_timer_throttling': gv('dom.timeout.enable_budget_timer_throttling'), 'dom.timeout.throttling_delay': gv('dom.timeout.throttling_delay'), 'dom.timeout.background_throttling_max_budget': gv('dom.timeout.background_throttling_max_budget') },
    webkit: { HiddenPageDOMTimerThrottlingEnabled: wkPref('HiddenPageDOMTimerThrottlingEnabled').webkitDefault, conditional: wkPref('HiddenPageDOMTimerThrottlingEnabled').webkitDefaultIsConditional, DOMTimersThrottlingEnabled: wkPref('DOMTimersThrottlingEnabled').webkitDefault },
  },
  status: 'needs-probe',
  probe: { test: 'In a hidden tab for 10 minutes, run setInterval(f, 100) and record the observed periods per minute.', expect: 'Per-family wake-up alignment (Chromium: 1 s, then 1 min after 5 min hidden with chained timers); Gecko budget-based throttling after 30 s; WebKit per platform.' },
  sources: [firstSrc(crFeat('IntensiveWakeUpThrottling')), gsrc('dom.min_background_timeout_value'), gsrc('dom.timeout.enable_budget_timer_throttling'), gsrc('dom.timeout.throttling_delay'), firstSrc(wkPref('HiddenPageDOMTimerThrottlingEnabled')), firstSrc(wkPref('DOMTimersThrottlingEnabled'))],
});
// Performance.now resolution
add({
  id: 'diff-performance-now-resolution', area: 'performance', kind: 'difference',
  description: 'Resolution of performance.now() and other high-resolution timestamps.',
  values: {
    chromium: { notIsolatedUs: 100, crossOriginIsolatedUs: 5, method: 'clamped with a per-interval pseudorandom transition threshold (TimeClamper)' },
    gecko: { notIsolatedUs: gv('privacy.resistFingerprinting.reduceTimerPrecision.microseconds'), crossOriginIsolatedUs: 20, prefs: { 'privacy.reduceTimerPrecision': gv('privacy.reduceTimerPrecision'), 'privacy.reduceTimerPrecision.unconditional': gv('privacy.reduceTimerPrecision.unconditional'), 'privacy.resistFingerprinting.reduceTimerPrecision.jitter': gv('privacy.resistFingerprinting.reduceTimerPrecision.jitter') } },
    webkit: { notIsolatedUs: 1000, highPrecisionUs: 20, method: 'Performance::allowHighPrecisionTime() switches to Seconds::highTimePrecision()' },
  },
  status: 'sourced',
  sources: [cite('timeClamper', 'static constexpr int kCoarseResolutionMicroseconds = 100;', 1), gsrc('privacy.reduceTimerPrecision'), gsrc('privacy.resistFingerprinting.reduceTimerPrecision.microseconds'), gsrc('privacy.reduceTimerPrecision.unconditional'), cite('geckoRFP', '#define RFP_TIMER_UNCONDITIONAL_VALUE 20'), cite('geckoRFP', 'aRTPCallerType == RTPCallerType::CrossOriginIsolated) {', 2), cite('wkPerf', 'static Seconds timePrecision { 1_ms };'), cite('wkPerf', 'void Performance::allowHighPrecisionTime()', 3), cite('wkSeconds', 'static constexpr Seconds highTimePrecision()', 3)],
});
// Identity
const chromeStable = uaRec('ua-ch-chrome-stable'), braveStable = uaRec('ua-ch-brave-stable'), edgeStable = uaRec('ua-ch-edge-stable');
add({
  id: 'diff-ua-string-format', area: 'profile-values', kind: 'difference',
  description: 'User-Agent string format on desktop.',
  values: {
    chromium: { windowsPlatformToken: 'Windows NT 10.0; Win64; x64', macPlatformToken: 'Macintosh; Intel Mac OS X 10_15_7', version: '<major>.0.0.0 (kReduceUserAgentMinorVersion, runtime feature status "stable")' },
    edge: { suffix: 'Edg/<major>.0.0.0', note: 'Edge doc: same as the Chromium UA with an added Edg token' },
    gecko: { tokens: ['rv:<MOZILLA_UAVERSION>', 'Gecko/20100101', 'Firefox/<MOZILLA_UAVERSION>'], windowsPlatformToken: 'Windows NT 10.0; Win64; x64' },
    webkit: { macPrefix: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' },
  },
  status: 'sourced',
  sources: [cite('uaUtils', 'return "Macintosh; Intel Mac OS X 10_15_7";', 2), cite('uaUtils', 'std::string GetProductAndVersion() {', 5), { ...firstSrc(blinkFeat('ReduceUserAgentMinorVersion')) }, vdoc('https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance'), cite('geckoHttp', 'mCompatFirefox.AssignLiteral("Firefox/" MOZILLA_UAVERSION);'), cite('geckoHttp', 'mMisc.AssignLiteral("rv:" MOZILLA_UAVERSION);'), cite('geckoHttp', '#  define OSCPU_WINDOWS "Windows NT 10.0"', 1), cite('wkUA', 'return makeString("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"_s, appNameSuffix);')],
});
add({
  id: 'diff-ua-client-hints', area: 'profile-values', kind: 'difference',
  description: 'User-Agent Client Hints (Sec-CH-UA headers, navigator.userAgentData) and the low-entropy brand list at the pinned versions.',
  values: {
    chrome: { secChUa: chromeStable.secChUa },
    brave: { secChUa: braveStable.secChUa, note: 'Brave replaces "Brave" with "Google Chrome" for sites on brave-checks.txt' },
    edge: { secChUa: edgeStable.secChUa, note: 'modelled from the upstream algorithm; Microsoft\'s v120 sample matches the port' },
    gecko: { supported: false },
    webkit: { supported: false },
  },
  status: 'needs-probe',
  probe: { test: 'Request a page from the network lab in each browser with Accept-CH: Sec-CH-UA-Full-Version-List and record Sec-CH-UA, Sec-CH-UA-Full-Version-List and navigator.userAgentData.brands.', expect: 'Chrome and Brave equal the ua-ch.json values; Edge confirms the modelled list; Firefox and Safari send no Sec-CH-UA.', families: ['chromium', 'gecko', 'webkit'] },
  sources: [...chromeStable.sources.slice(0, 1), ...braveStable.sources.filter((s) => s.repo === 'brave/brave-core'), vdoc('https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance'), bcdSrc],
});
add({
  id: 'diff-history-ua-reduction', area: 'profile-values', kind: 'version-history',
  description: 'User-agent reduction history (only steps confirmed in fetched sources).',
  values: {
    chromium: { at159: 'reduced: frozen platform tokens, <major>.0.0.0' },
    edge: { reducedSince: '119', userAgentReductionPolicy: edgeRec('UserAgentReduction').supportedOn },
    brave: { kReduceUserAgentMinorVersion: braveRec('brave-override-blink.features.kReduceUserAgentMinorVersion').value },
    gecko: { note: 'no reduction programme in the cited source; the UA carries rv:<version> and a fixed OS token' },
    webkit: { note: 'macOS token frozen at 10_15_7 in UserAgentMac.mm' },
  },
  history: [
    { family: 'edge', version: '119', change: 'User-Agent header reduced by default (Edge UserAgentReduction policy page).' },
    { family: 'edge', version: '144', change: 'Last version supporting the UserAgentReduction policy (supported 99-144).' },
    { family: 'edge', version: '133', change: 'Last version supporting UserAgentClientHintsGREASEUpdateEnabled (102-133); the updated GREASE algorithm is no longer optional.' },
    { family: 'chromium', version: '159', change: 'ReduceUserAgentMinorVersion is a stable runtime feature; the UA uses <major>.0.0.0.' },
  ],
  status: 'sourced',
  sources: [vdoc('https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/useragentreduction'), vdoc('https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/useragentclienthintsgreaseupdateenabled'), firstSrc(blinkFeat('ReduceUserAgentMinorVersion')), firstSrc(braveRec('brave-override-blink.features.kReduceUserAgentMinorVersion')), cite('wkUA', 'Intel Mac OS X 10_15_7')],
});
// Cookies and storage
add({
  id: 'diff-third-party-cookies-default', area: 'cookies', kind: 'difference',
  description: 'Default third-party cookie handling in a fresh profile.',
  values: {
    chrome: { forceThirdPartyCookieBlocking: crFeat('ForceThirdPartyCookieBlockingEnabled').defaultByPlatform.win, note: 'compile-time feature default only; the user setting and policy BlockThirdPartyCookies are separate' },
    edge: { trackingPreventionDefault: 'Balanced', note: 'effect on third-party cookies needs the probe' },
    brave: { note: 'Shields cookie default not confirmed in the fetched files; needs probe' },
    gecko: { 'network.cookie.cookieBehavior': gv('network.cookie.cookieBehavior'), meaning: 'BEHAVIOR_PARTITION_FOREIGN (dynamic first-party isolation / Total Cookie Protection), per the firefox.js comment' },
    webkit: { StorageBlockingPolicy: wkPref('StorageBlockingPolicy').webkitDefault, OptInPartitionedCookiesEnabled: wkPref('OptInPartitionedCookiesEnabled').webkitDefault, IsThirdPartyCookieBlockingDisabled: wkPref('IsThirdPartyCookieBlockingDisabled').webkitDefault },
  },
  status: 'needs-probe',
  probe: { test: 'Top-level page on site A embeds an iframe from site B that sets a cookie (with and without Partitioned) and reads it back; then visit B top-level and read document.cookie. Also try document.requestStorageAccess() from the iframe.', expect: 'Firefox: partitioned per top-level site; Safari: blocked unless Partitioned/SAA; Chrome: allowed unless the user or policy blocks; Edge and Brave: record.' },
  sources: [firstSrc(crFeat('ForceThirdPartyCookieBlockingEnabled')), gsrc('network.cookie.cookieBehavior'), firstSrc(wkPref('StorageBlockingPolicy')), firstSrc(wkPref('OptInPartitionedCookiesEnabled')), firstSrc(wkPref('IsThirdPartyCookieBlockingDisabled')), vdoc('https://learn.microsoft.com/en-us/microsoft-edge/web-platform/tracking-prevention')],
});
add({
  id: 'diff-samesite-lax-by-default', area: 'cookies', kind: 'difference',
  description: 'Cookies without a SameSite attribute treated as SameSite=Lax.',
  values: { chromium: { laxByDefault: true, since: '80 (BCD)' }, edge: { since: '86 (BCD)' }, gecko: { laxByDefault: gv('network.cookie.sameSite.laxByDefault'), note: 'BCD: behind a flag since 69' }, webkit: { laxByDefault: false } },
  status: 'sourced',
  sources: [{ ...bcdSrc, url: `https://github.com/mdn/browser-compat-data/blob/v${bcd.revision}/http/headers/Set-Cookie.json` }, gsrc('network.cookie.sameSite.laxByDefault')],
});
add({
  id: 'diff-history-storage-partitioning', area: 'storage', kind: 'version-history',
  description: 'Third-party storage partitioning state at the pinned versions.',
  values: {
    chromium: { ThirdPartyStoragePartitioning: crFeat('ThirdPartyStoragePartitioning').defaultByPlatform.win, PartitionConnectionsByNetworkIsolationKey: crFeat('PartitionConnectionsByNetworkIsolationKey').defaultByPlatform.win },
    brave: { PartitionConnectionsByNetworkIsolationKey: braveRec('brave-override-net.features.kPartitionConnectionsByNetworkIsolationKey').value, kPartitionBlinkMemoryCache: braveRec('brave-feature-kPartitionBlinkMemoryCache').value, kBraveFirstPartyEphemeralStorage: braveRec('brave-feature-kBraveFirstPartyEphemeralStorage').value },
    gecko: { 'network.cookie.cookieBehavior': gv('network.cookie.cookieBehavior'), 'privacy.dynamic_firstparty.use_site': gv('privacy.dynamic_firstparty.use_site') },
    webkit: { note: 'partitioning is not a preference in UnifiedWebPreferences.yaml; needs probe' },
  },
  history: [{ family: 'gecko', version: '162', change: 'cookieBehavior 5 (partition foreign) is the firefox.js default.' }, { family: 'chromium', version: '159', change: 'ThirdPartyStoragePartitioning enabled by default.' }],
  status: 'needs-probe',
  probe: { test: 'Cross-site iframe writes localStorage, IndexedDB, Cache Storage and a BroadcastChannel message; the same origin opened top-level reads them.', expect: 'Partitioned (not visible top-level) in every family; record differences per storage type.' },
  sources: [firstSrc(crFeat('ThirdPartyStoragePartitioning')), firstSrc(crFeat('PartitionConnectionsByNetworkIsolationKey')), firstSrc(braveRec('brave-override-net.features.kPartitionConnectionsByNetworkIsolationKey')), firstSrc(braveRec('brave-feature-kPartitionBlinkMemoryCache')), gsrc('network.cookie.cookieBehavior'), gsrc('privacy.dynamic_firstparty.use_site')],
});
// HTTPS upgrades and mixed content
add({
  id: 'diff-mixed-content-autoupgrade', area: 'fetch', kind: 'difference',
  description: 'Mixed passive content (images, audio, video) on an https page.',
  values: {
    chromium: { AutoupgradeMixedContent: crFeat('AutoupgradeMixedContent').defaultByPlatform.win },
    gecko: { 'security.mixed_content.upgrade_display_content': gv('security.mixed_content.upgrade_display_content'), 'security.mixed_content.block_display_content': gv('security.mixed_content.block_display_content') },
    webkit: { note: 'only a testing preference (IPAddressAndLocalhostMixedContentUpgradeTestingEnabled) is visible; upgrade behaviour needs probe' },
  },
  status: 'needs-probe',
  probe: { test: 'https page loads <img src="http://...">, <audio>, <video> from the network lab; record whether the lab sees http or https requests and whether the element loads.', expect: 'Chromium and Gecko upgrade to https; WebKit: record.' },
  sources: [firstSrc(crFeat('AutoupgradeMixedContent')), gsrc('security.mixed_content.upgrade_display_content'), gsrc('security.mixed_content.block_display_content'), firstSrc(wkPref('IPAddressAndLocalhostMixedContentUpgradeTestingEnabled'))],
});
add({
  id: 'diff-history-https-upgrades', area: 'navigation', kind: 'version-history',
  description: 'Automatic HTTPS upgrade of top-level navigations.',
  values: {
    chrome: { HttpsUpgrades: crFeat('HttpsUpgrades').defaultByPlatform.win, HttpsFirstBalancedMode: crFeat('HttpsFirstBalancedMode').defaultByPlatform.win },
    edge: { note: 'Edge tries to upgrade HTTP navigations since 120 (HttpsUpgradesEnabled policy page); AutomaticHttpsDefault policy supported 92-139' },
    brave: { kBraveHttpsByDefault: braveRec('brave-feature-kBraveHttpsByDefault').value, shieldsDefault: braveRec('brave-shields-default-BRAVE_HTTPS_UPGRADE').value, HttpsFirstBalancedMode: braveRec('brave-override-features.kHttpsFirstBalancedMode').value },
    gecko: { 'dom.security.https_first': gv('dom.security.https_first'), 'dom.security.https_first_schemeless': gv('dom.security.https_first_schemeless'), 'dom.security.https_only_mode': gv('dom.security.https_only_mode') },
    webkit: { UpgradeKnownHostsToHTTPSEnabled: wkPref('UpgradeKnownHostsToHTTPSEnabled').webkitDefault, HTTPSByDefaultEnabled: wkPref('HTTPSByDefaultEnabled').webkitDefault },
  },
  history: [{ family: 'edge', version: '120', change: 'HTTP navigations upgraded to HTTPS when possible (HttpsUpgradesEnabled policy page).' }, { family: 'edge', version: '139', change: 'Last version supporting AutomaticHttpsDefault (92-139).' }],
  status: 'needs-probe',
  probe: { test: 'Navigate to http://<lab-host>/ where the lab serves both http and https, and to a host with https broken; record the final URL, fallback timing and any interstitial.', expect: 'Per-family upgrade and fallback behaviour.' },
  sources: [firstSrc(crFeat('HttpsUpgrades')), firstSrc(crFeat('HttpsFirstBalancedMode')), vdoc('https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/httpsupgradesenabled'), vdoc('https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/automatichttpsdefault'), firstSrc(braveRec('brave-feature-kBraveHttpsByDefault')), firstSrc(braveRec('brave-shields-default-BRAVE_HTTPS_UPGRADE')), firstSrc(braveRec('brave-override-features.kHttpsFirstBalancedMode')), gsrc('dom.security.https_first'), gsrc('dom.security.https_first_schemeless'), gsrc('dom.security.https_only_mode'), firstSrc(wkPref('UpgradeKnownHostsToHTTPSEnabled')), firstSrc(wkPref('HTTPSByDefaultEnabled'))],
});
add({
  id: 'diff-edge-tracking-prevention', area: 'fetch', kind: 'difference',
  description: 'Edge tracking prevention (Edge only): levels Off, Basic, Balanced (default), Strict; policy TrackingPrevention (Windows and macOS >= 78).',
  values: { edge: { default: 'Balanced', policy: 'TrackingPrevention', supportedOn: edgeRec('TrackingPrevention').supportedOn }, chrome: { equivalent: null }, gecko: { note: 'Enhanced Tracking Protection is configured by separate prefs' }, webkit: { note: 'ITP not modelled here' } },
  status: 'sourced',
  sources: [vdoc('https://learn.microsoft.com/en-us/microsoft-edge/web-platform/tracking-prevention'), vdoc('https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/trackingprevention')],
});
// Brave farbling records
for (const [area, id, what] of [['canvas2d', 'canvas', 'Canvas readback (getImageData/toDataURL)'], ['web-audio', 'audio', 'Web Audio output and AnalyserNode data'], ['profile-values', 'hardware-concurrency', 'navigator.hardwareConcurrency'], ['profile-values', 'device-memory', 'navigator.deviceMemory'], ['profile-values', 'languages', 'navigator.languages'], ['text-fonts', 'fonts', 'Local font availability'], ['input', 'pointer-screen-coordinates', 'Pointer screenX/screenY']]) {
  const r = braveRec(`brave-farbling-${id}`);
  add({
    id: `diff-brave-farbling-${id}`, area, kind: 'difference',
    description: `${what}: Brave perturbs it per site and session (Shields fingerprinting "standard" = BALANCED by default); Chrome and Edge return true values.`,
    values: { brave: { behaviour: r.value, detail: r.description }, chrome: { behaviour: 'true value' }, edge: { behaviour: 'true value' } },
    status: 'sourced',
    sources: r.sources,
  });
}
// Exception messages
const ex = (id) => excRec(id).template;
const exSrc = (...ids) => ids.map((id) => firstSrc(excRec(id)));
add({
  id: 'diff-exc-not-enough-arguments', area: 'platform-surface', kind: 'difference',
  description: 'TypeError text when a DOM method gets too few arguments, e.g. document.createElement().',
  values: {
    chromium: { template: `${ex('chromium-blink-FailedToExecute')} with detail ${ex('chromium-blink-NotEnoughArguments')}` },
    gecko: { template: ex('gecko-js-JSMSG_MORE_ARGS_NEEDED') },
    webkit: { template: 'not in the collected WebKit files (JSC "Not enough arguments" lives in generated bindings)' },
  },
  status: 'needs-probe',
  probe: { test: 'try { document.createElement() } catch (e) { record e.name, e.message }', expect: 'Chromium: "Failed to execute \'createElement\' on \'Document\': 1 argument required, but only 0 present."; Gecko: "Document.createElement: At least 1 argument required, but only 0 passed"; WebKit: record.' },
  sources: exSrc('chromium-blink-FailedToExecute', 'chromium-blink-NotEnoughArguments', 'gecko-js-JSMSG_MORE_ARGS_NEEDED'),
});
add({
  id: 'diff-exc-illegal-invocation', area: 'platform-surface', kind: 'difference',
  description: 'TypeError when a DOM method is called with a wrong this, e.g. Node.prototype.appendChild.call({}, x).',
  values: {
    chromium: { template: ex('chromium-v8-IllegalInvocation') },
    gecko: { template: ex('gecko-bindings-MSG_METHOD_THIS_DOES_NOT_IMPLEMENT_INTERFACE') },
    webkit: { template: ex('webkit-dom-bindings-makeThisTypeErrorMessage') },
  },
  status: 'needs-probe',
  probe: { test: 'try { Node.prototype.appendChild.call({}, document.body) } catch (e) { record e.name, e.message }', expect: 'TypeError in all three; message text per family as templated.' },
  sources: exSrc('chromium-v8-IllegalInvocation', 'gecko-bindings-MSG_METHOD_THIS_DOES_NOT_IMPLEMENT_INTERFACE', 'webkit-dom-bindings-makeThisTypeErrorMessage'),
});
add({
  id: 'diff-exc-property-of-undefined', area: 'platform-surface', kind: 'difference',
  description: 'TypeError text for reading a property of undefined (undefined.x).',
  values: {
    chromium: { template: ex('chromium-v8-NonObjectPropertyLoadWithProperty') },
    gecko: { candidateTemplates: exc.records.filter((r) => /^gecko-js-JSMSG_(UNEXPECTED_TYPE|NO_PROPERTIES)$/.test(r.id)).map((r) => `${r.key}: ${r.template}`) },
    webkit: { appender: ex('webkit-js-engine-defaultSourceAppender') },
  },
  status: 'needs-probe',
  probe: { test: 'try { let u; u.x } catch (e) { record e.message }', expect: 'Chromium: "Cannot read properties of undefined (reading \'x\')"; Gecko and WebKit: record (templates listed).' },
  sources: [...exSrc('chromium-v8-NonObjectPropertyLoadWithProperty', 'webkit-js-engine-defaultSourceAppender'), ...exc.records.filter((r) => /^gecko-js-JSMSG_(UNEXPECTED_TYPE|NO_PROPERTIES)$/.test(r.id)).map(firstSrc)],
});
add({
  id: 'diff-exc-domexception-defaults', area: 'dom', kind: 'difference',
  description: 'Default DOMException messages (used when the throw site passes none), e.g. HierarchyRequestError.',
  values: {
    chromium: { HierarchyRequestError: ex('chromium-domexception-HierarchyRequestError'), NotFoundError: ex('chromium-domexception-NotFoundError'), InvalidCharacterError: ex('chromium-domexception-InvalidCharacterError') },
    gecko: { HierarchyRequestError: ex('gecko-domerr-HierarchyRequestError-NS_ERROR_DOM_HIERARCHY_REQUEST_ERR'), NotFoundError: ex('gecko-domerr-NotFoundError-NS_ERROR_DOM_NOT_FOUND_ERR'), InvalidCharacterError: ex('gecko-domerr-InvalidCharacterError-NS_ERROR_DOM_INVALID_CHARACTER_ERR') },
    webkit: { HierarchyRequestError: ex('webkit-domexception-HierarchyRequestError'), NotFoundError: ex('webkit-domexception-NotFoundError'), InvalidCharacterError: ex('webkit-domexception-InvalidCharacterError') },
  },
  status: 'needs-probe',
  probe: { test: 'document.body.appendChild(document.documentElement); document.body.removeChild(document.createElement("p")); document.createElement("1") — record e.name and e.message for each.', expect: 'Names identical; messages may be call-site specific rather than these defaults.' },
  sources: exSrc('chromium-domexception-HierarchyRequestError', 'gecko-domerr-HierarchyRequestError-NS_ERROR_DOM_HIERARCHY_REQUEST_ERR', 'webkit-domexception-HierarchyRequestError'),
});
add({
  id: 'diff-exc-json-parse', area: 'platform-surface', kind: 'difference',
  description: 'SyntaxError text from JSON.parse("{").',
  values: {
    chromium: { templates: exc.records.filter((r) => /^chromium-v8-JsonParse(UnexpectedEOS|ExpectedPropNameOrRBrace)$/.test(r.id)).map((r) => r.template) },
    gecko: { template: ex('gecko-js-JSMSG_JSON_BAD_PARSE') },
    webkit: { template: 'not in the collected WebKit files' },
  },
  status: 'needs-probe',
  probe: { test: 'try { JSON.parse("{") } catch (e) { record e.message }', expect: 'Per-family text.' },
  sources: [...exc.records.filter((r) => /^chromium-v8-JsonParse(UnexpectedEOS|ExpectedPropNameOrRBrace)$/.test(r.id)).map(firstSrc), firstSrc(excRec('gecko-js-JSMSG_JSON_BAD_PARSE'))],
});
// Event-order micro-tests that need the difference probe, at least one per interactive area.
const EVENT_TESTS = [
  ['input', 'pointer-click-order', 'Event order for a primary-button click on a focusable element', 'pointerover, pointerenter, mouseover, mouseenter, pointermove, mousemove, pointerdown, mousedown, focus, focusin, pointerup, mouseup, click'],
  ['editing', 'text-input-order', 'Event order when typing one character into a focused <input>', 'keydown, keypress, beforeinput, input, keyup (plus selectionchange timing)'],
  ['forms', 'select-change-order', 'input vs change on <select> and checkbox activation', 'input then change'],
  ['dialogs', 'dialog-close-order', '<dialog> closed by Escape: cancel, close, and focus restoration order', 'cancel, close'],
  ['navigation', 'unload-order', 'Order of visibilitychange, pagehide, unload on same-origin navigation', 'pagehide, visibilitychange, unload (spec order)'],
  ['scrolling', 'scroll-scrollend', 'scroll and scrollend firing for a programmatic smooth scroll', 'scroll... then one scrollend'],
  ['animation', 'transition-events', 'transitionrun, transitionstart, transitionend ordering and timing with a delay', 'transitionrun, transitionstart, transitionend'],
  ['media', 'media-load-order', 'loadstart, durationchange, loadedmetadata, loadeddata, canplay, canplaythrough ordering', 'spec order'],
  ['dom', 'focus-selectionchange', 'Order of focus and selectionchange when clicking into a text input (plan sample record)', 'focus, selectionchange (per the plan sample, WebKit may differ)'],
  ['workers', 'worker-error', 'Error event and message for an uncaught exception in a dedicated worker', 'ErrorEvent with filename, lineno, colno'],
  ['storage', 'storage-event', 'storage event delivery to same-origin documents in other tabs and iframes', 'other documents only'],
  ['html-parser', 'script-order', 'Execution order of async, defer and module scripts relative to DOMContentLoaded and load', 'spec order'],
  ['layout', 'resizeobserver-timing', 'ResizeObserver callback timing relative to requestAnimationFrame and paint', 'after rAF, before paint'],
  ['accessibility', 'focus-visible', ':focus-visible matching after mouse click versus keyboard focus', 'no match after mouse click on a button'],
];
for (const [area, id, desc, expectSpec] of EVENT_TESTS) {
  add({
    id: `diff-probe-${id}`, area, kind: 'pending-probe',
    description: desc,
    values: {},
    status: 'needs-probe',
    probe: { test: `Difference probe micro-test "${id}": record the event sequence with timestamps in Chrome, Edge, Brave, Firefox and Safari on the same host.`, expect: `Spec expectation: ${expectSpec}. Record per-family sequences; no value is assumed until probed.`, families: ['chromium', 'gecko', 'webkit'] },
    sources: [{ kind: 'spec', url: 'https://html.spec.whatwg.org/multipage/', section: 'see probe', checked: CHECKED }],
  });
}

records.sort((a, b) => a.id.localeCompare(b.id));
const ids = new Set();
for (const r of records) { if (ids.has(r.id)) throw new Error(`duplicate ${r.id}`); ids.add(r.id); }
const areasCovered = Object.keys(AREAS).map((a) => ({ area: a, records: records.filter((r) => r.area === a).length }));
const out = {
  generated: CHECKED,
  revisions: { chromium: C, firefox: G, webkit: W, brave: B, bcd: bcd.revision, edgeDocs: edge.revision.edgeDocsCommit },
  featureAreas: Object.keys(AREAS),
  note: 'Each record lists values per family (chromium/gecko/webkit) and, where the Chromium-based browsers differ, per product (chrome/edge/brave). status "sourced" = backed by source or BCD; "needs-probe" = the difference probe must confirm or fill it. Record citations are in "sources" (the plan sample calls this field "evidence").',
  summary: { records: records.length, byStatus: records.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {}), byKind: records.reduce((a, r) => ({ ...a, [r.kind]: (a[r.kind] ?? 0) + 1 }), {}), areasCovered },
  records,
};
await writeFile(path.join(RESEARCH, 'browsers', 'differences.json'), stableStringify(out));
console.error(`wrote differences.json: ${records.length} records ${JSON.stringify(out.summary.byStatus)}`);
