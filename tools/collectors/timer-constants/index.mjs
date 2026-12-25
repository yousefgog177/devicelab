// timer-constants: extract timer clamping, throttling, time-coarsening and frame-pacing constants
// from Chromium, Gecko, WebKit and Brave sources at pinned tags, plus the timer-related launch
// defaults of Playwright and Puppeteer. Output: research/timing/timer-constants.json
// Usage: node tools/collectors/timer-constants/index.mjs
// Track R11 (plans/01-research.md). Deterministic: same tags -> byte-identical output.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';

const COLLECTOR = 'timer-constants';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));

const REV = {
  chromium: pins.browsers.chrome.sourceTag, // 159.0.8154.112
  gecko: pins.browsers.firefox.sourceTag, // FIREFOX_162_0_1_RELEASE
  // Safari's stable tag is unresolved in pins.json. WebKit-7625.2.8.18.3 is the highest
  // WebKit-<version> tag on the GitHub mirror on 2026-12-20 (git ls-remote). It is a
  // Safari-branch tag but its Safari marketing version is not yet confirmed (R2/R5).
  webkit: 'WebKit-7625.2.8.18.3',
  brave: pins.browsers.brave.sourceTag, // v1.101.67
  playwright: `v${pins.frameworks['playwright-core']}`,
  puppeteer: `puppeteer-v${pins.frameworks.puppeteer}`,
};

const REPO = {
  chromium: { mirror: 'chromium/chromium', cite: 'chromium/src' },
  gecko: { mirror: 'mozilla-firefox/firefox', cite: 'mozilla-firefox/firefox' },
  webkit: { mirror: 'WebKit/WebKit', cite: 'WebKit/WebKit' },
  brave: { mirror: 'brave/brave-core', cite: 'brave/brave-core' },
  playwright: { mirror: 'microsoft/playwright', cite: 'microsoft/playwright' },
  puppeteer: { mirror: 'puppeteer/puppeteer', cite: 'puppeteer/puppeteer' },
};

// Each extractor: id, name, regex (first capture group = value), unit, browsers it applies to,
// optional transform. `kind: 'present'` records that the regex matched (value true/false).
const FILES = [
  { tree: 'chromium', path: 'third_party/blink/renderer/core/scheduler/dom_timer.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.dom-timer.max-nesting-level', name: 'kSpecCompliantMaxTimerNestingLevel', re: /kSpecCompliantMaxTimerNestingLevel = (\d+);/, unit: 'count', note: 'Counter starts at 1, so clamp applies when nesting_level_ > 6, i.e. spec nesting level > 5' },
    { id: 'chromium.dom-timer.minimum-interval', name: 'kMinimumInterval', re: /kMinimumInterval = base::Milliseconds\((\d+)\);/, unit: 'ms' },
    { id: 'chromium.dom-timer.max-high-resolution-interval', name: 'GetMaxHighResolutionInterval (default branch)', re: /features::kLowerHighResolutionTimerThreshold\)\s*\?\s*base::Milliseconds\(\d+\)\s*:\s*base::Milliseconds\((\d+)\);/, unit: 'ms', note: 'Timers shorter than this request a precise (high-resolution) wake-up' },
    { id: 'chromium.dom-timer.setinterval-1ms-clamp-gate', name: 'setInterval 1 ms clamp gated by IsSetIntervalWithoutClampEnabled', re: /if \(!single_shot && !blink::features::IsSetIntervalWithoutClampEnabled\(\)\) \{\s*timeout = std::max\(timeout, base::Milliseconds\((\d+)\)\);/, unit: 'ms' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/renderer/core/timing/time_clamper.h', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.time-clamper.coarse-us', name: 'kCoarseResolutionMicroseconds', re: /kCoarseResolutionMicroseconds = (\d+);/, unit: 'us', note: 'performance.now() resolution when not cross-origin isolated' },
    { id: 'chromium.time-clamper.fine-us', name: 'kFineResolutionMicroseconds', re: /kFineResolutionMicroseconds = (\d+);/, unit: 'us', note: 'performance.now() resolution when cross-origin isolated' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/renderer/core/timing/time_clamper.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.time-clamper.jitter', name: 'random per-interval threshold (MurmurHash3 of clamped time xor per-process secret)', re: /(MurmurHash3\(clamped_time \^ secret_\))/, kind: 'present' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/renderer/platform/scheduler/main_thread/page_scheduler_impl.h', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.page-scheduler.throttled-wakeup-interval', name: 'kDefaultThrottledWakeUpInterval', re: /kDefaultThrottledWakeUpInterval =\s*base::Seconds\((\d+)\);/, unit: 's' },
    { id: 'chromium.page-scheduler.intensive-wakeup-interval', name: 'kIntensiveThrottledWakeUpInterval', re: /kIntensiveThrottledWakeUpInterval =\s*base::Minutes\((\d+)\);/, unit: 'min' },
    { id: 'chromium.page-scheduler.recent-audio-delay', name: 'kRecentAudioDelay', re: /kRecentAudioDelay = base::Seconds\((\d+)\);/, unit: 's', note: 'A page counts as audible for this long after audio stops' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/renderer/platform/scheduler/main_thread/page_scheduler_impl.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.page-scheduler.cpu-budget-fraction', name: 'kDefaultBackgroundBudgetAsCPUFraction', re: /kDefaultBackgroundBudgetAsCPUFraction = ([\d.]+);/, unit: 'fraction' },
    { id: 'chromium.page-scheduler.cpu-budget-max-level', name: 'kDefaultMaxBackgroundBudgetLevelInSeconds', re: /kDefaultMaxBackgroundBudgetLevelInSeconds = ([\d.]+);/, unit: 's' },
    { id: 'chromium.page-scheduler.cpu-budget-initial', name: 'kDefaultInitialBackgroundBudgetInSeconds', re: /kDefaultInitialBackgroundBudgetInSeconds = ([\d.]+);/, unit: 's' },
    { id: 'chromium.page-scheduler.cpu-throttling-delay', name: 'kThrottlingDelayAfterBackgrounding', re: /kThrottlingDelayAfterBackgrounding =\s*base::Seconds\((\d+)\);/, unit: 's' },
    { id: 'chromium.page-scheduler.freeze-delay', name: 'kDefaultDelayForBackgroundTabFreezing', re: /kDefaultDelayForBackgroundTabFreezing =\s*base::Minutes\((\d+)\);/, unit: 'min', note: 'Only used when kStopInBackground is enabled' },
    { id: 'chromium.page-scheduler.throttled-wakeup-duration', name: 'kThrottledWakeUpDuration', re: /kThrottledWakeUpDuration = base::Milliseconds\((\d+)\);/, unit: 'ms' },
    { id: 'chromium.page-scheduler.title-favicon-inhibit', name: 'kTimeToInhibitIntensiveThrottlingOnTitleOrFaviconUpdate', re: /kTimeToInhibitIntensiveThrottlingOnTitleOrFaviconUpdate = base::Seconds\((\d+)\);/, unit: 's' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/renderer/platform/scheduler/common/features.h', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.intensive.grace-period-loading', name: 'kIntensiveWakeUpThrottling_GracePeriodSeconds_Default', re: /kIntensiveWakeUpThrottling_GracePeriodSeconds_Default = ([\d *]+);/, unit: 's', transform: 'product', note: 'Used while the page is still loading (feature param grace_period_seconds)' },
    { id: 'chromium.intensive.grace-period-loaded', name: 'kIntensiveWakeUpThrottling_GracePeriodSecondsLoaded_Default', re: /kIntensiveWakeUpThrottling_GracePeriodSecondsLoaded_Default = (\d+);/, unit: 's', note: 'Used once the page has finished loading (see GetIntensiveWakeUpThrottlingGracePeriod in features.cc)' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/renderer/platform/scheduler/common/features.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.intensive.loaded-uses-short-grace', name: 'non-loading pages use the Loaded grace period', re: /\} else \{\s*seconds = (kIntensiveWakeUpThrottling_GracePeriodSecondsLoaded_Default);/, kind: 'present' },
  ] },
  { tree: 'chromium', path: 'third_party/blink/common/features.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.feature.IntensiveWakeUpThrottling', name: 'kIntensiveWakeUpThrottling', re: /BASE_FEATURE\(kIntensiveWakeUpThrottling, base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
    { id: 'chromium.feature.SetIntervalWithoutClamp', name: 'kSetIntervalWithoutClamp', re: /BASE_FEATURE\(kSetIntervalWithoutClamp, base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
    { id: 'chromium.feature.LowerHighResolutionTimerThreshold', name: 'kLowerHighResolutionTimerThreshold', re: /BASE_FEATURE\(kLowerHighResolutionTimerThreshold,\s*base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
    { id: 'chromium.feature.ThrottleUnimportantFrameTimers', name: 'kThrottleUnimportantFrameTimers', re: /BASE_FEATURE\(kThrottleUnimportantFrameTimers,\s*base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
    { id: 'chromium.feature.ThrottleUnimportantFrameTimers.interval', name: 'unimportant_frame_timers_throttled_wake_up_interval_millis', re: /"unimportant_frame_timers_throttled_wake_up_interval_millis",\s*(\d+)\);/, unit: 'ms' },
    { id: 'chromium.feature.ThrottleFullscreenVideoActiveTab', name: 'kThrottleFullscreenVideoActiveTab', re: /BASE_FEATURE\(kThrottleFullscreenVideoActiveTab,\s*base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default', note: 'Energy-saver gated: throttles a visible tab with fullscreen video to 1 Hz timers' },
    { id: 'chromium.feature.StopInBackground.desktop', name: 'kStopInBackground (non-Android branch)', re: /BASE_FEATURE\(kStopInBackground,[\s\S]*?#else\s*base::FEATURE_(\w+)_BY_DEFAULT/, unit: 'feature-default', note: 'Enabled by default only on Android (non-Cast, non-desktop-Android)' },
  ] },
  { tree: 'chromium', path: 'base/task/task_features.h', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.base.leeway.windows', name: 'kDefaultLeeway (Windows)', re: /#if BUILDFLAG\(IS_WIN\)\s*constexpr TimeDelta kDefaultLeeway = Milliseconds\((\d+)\);/, unit: 'ms' },
    { id: 'chromium.base.leeway.other', name: 'kDefaultLeeway (non-Windows)', re: /#else\s*constexpr TimeDelta kDefaultLeeway = Milliseconds\((\d+)\);/, unit: 'ms' },
    { id: 'chromium.base.max-precise-delay', name: 'kDefaultMaxPreciseDelay', re: /kDefaultMaxPreciseDelay = Milliseconds\((\d+)\);/, unit: 'ms' },
  ] },
  { tree: 'chromium', path: 'base/task/task_features.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.feature.AlignWakeUps', name: 'kAlignWakeUps', re: /BASE_FEATURE\(kAlignWakeUps, FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
  ] },
  { tree: 'chromium', path: 'content/child/runtime_features.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.switch.disable-background-timer-throttling.effect', name: '--disable-background-timer-throttling turns off RuntimeEnabledFeature TimerThrottlingForBackgroundTabs', re: /\{wrf::(EnableTimerThrottlingForBackgroundTabs),\s*switches::kDisableBackgroundTimerThrottling, false\}/, kind: 'present' },
  ] },
  { tree: 'chromium', path: 'content/public/common/content_features.cc', browsers: ['chrome', 'edge', 'brave'], ex: [
    { id: 'chromium.feature.BatterySaverModeAlignWakeUps', name: 'kBatterySaverModeAlignWakeUps', re: /BASE_FEATURE\(kBatterySaverModeAlignWakeUps, base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
  ] },
  { tree: 'gecko', path: 'modules/libpref/init/StaticPrefList.yaml', browsers: ['firefox'], prefs: [
    'dom.clamp.timeout.nesting.level', 'dom.min_timeout_value', 'dom.min_background_timeout_value',
    'dom.min_background_timeout_value_without_budget_throttling', 'dom.timeout.background_budget_regeneration_rate',
    'dom.timeout.foreground_budget_regeneration_rate', 'dom.timeout.background_throttling_max_budget',
    'dom.timeout.foreground_throttling_max_budget', 'dom.timeout.budget_throttling_max_delay',
    'dom.timeout.enable_budget_timer_throttling', 'dom.timeout.throttling_delay', 'dom.timeout.defer_during_load',
    'dom.timeout.max_consecutive_callbacks_ms', 'dom.suspend_inactive.enabled', 'layout.frame_rate',
    'layout.throttled_frame_rate', 'privacy.reduceTimerPrecision', 'privacy.reduceTimerPrecision.unconditional',
    'privacy.resistFingerprinting', 'privacy.resistFingerprinting.reduceTimerPrecision.jitter',
    'privacy.resistFingerprinting.reduceTimerPrecision.microseconds',
  ] },
  { tree: 'gecko', path: 'toolkit/components/resistfingerprinting/nsRFPService.cpp', browsers: ['firefox'], ex: [
    { id: 'gecko.rfp.unconditional-us', name: 'RFP_TIMER_UNCONDITIONAL_VALUE', re: /#define RFP_TIMER_UNCONDITIONAL_VALUE (\d+)/, unit: 'us', note: 'Resolution for cross-origin-isolated callers and the unconditional clamp' },
    { id: 'gecko.rfp.time-atom-ms', name: 'RFP_TIME_ATOM_MS', re: /constexpr double RFP_TIME_ATOM_MS = ([\d.]+);/, unit: 'ms', note: 'Minimum resolution under privacy.resistFingerprinting' },
    { id: 'gecko.rfp.coi-uses-unconditional', name: 'CrossOriginIsolated callers get UnconditionalAKAHighRes', re: /aRTPCallerType == RTPCallerType::CrossOriginIsolated\) \{\s*return (UnconditionalAKAHighRes);/, kind: 'present' },
  ] },
  { tree: 'gecko', path: 'dom/base/TimeoutManager.cpp', browsers: ['firefox'], ex: [
    { id: 'gecko.timeout.clamp-comparison', name: 'clamp applies when mNestingLevel >= dom.clamp.timeout.nesting.level', re: /aTimeout->mNestingLevel (>=)\s*StaticPrefs::dom_clamp_timeout_nesting_level\(\)/, kind: 'present' },
    { id: 'gecko.timeout.audio-exempt', name: 'a window playing audio is active (not throttled)', re: /if \((mGlobalObject\.IsPlayingAudio\(\))\) \{\s*return true;/, kind: 'present' },
  ] },
  { tree: 'webkit', path: 'Source/WebCore/page/DOMTimer.cpp', browsers: ['safari'], ex: [
    { id: 'webkit.dom-timer.non-observable-min', name: 'minIntervalForNonUserObservableChangeTimers', re: /minIntervalForNonUserObservableChangeTimers \{ (\d+)_s \}/, unit: 's' },
    { id: 'webkit.dom-timer.one-shot-min', name: 'minIntervalForOneShotTimers', re: /minIntervalForOneShotTimers \{ (\d+)_ms \}/, unit: 'ms' },
    { id: 'webkit.dom-timer.repeating-min', name: 'minIntervalForRepeatingTimers', re: /minIntervalForRepeatingTimers \{ (\d+)_ms \}/, unit: 'ms' },
    { id: 'webkit.dom-timer.max-nesting', name: 'maxTimerNestingLevel', re: /static constexpr int maxTimerNestingLevel = (\d+);/, unit: 'count' },
    { id: 'webkit.dom-timer.max-nesting-one-shot', name: 'maxTimerNestingLevelForOneShotTimers', re: /maxTimerNestingLevelForOneShotTimers = (\d+);/, unit: 'count' },
    { id: 'webkit.dom-timer.max-nesting-repeating', name: 'maxTimerNestingLevelForRepeatingTimers', re: /maxTimerNestingLevelForRepeatingTimers = (\d+);/, unit: 'count' },
  ] },
  { tree: 'webkit', path: 'Source/WebCore/page/DOMTimer.h', browsers: ['safari'], ex: [
    { id: 'webkit.dom-timer.default-minimum', name: 'defaultMinimumInterval', re: /defaultMinimumInterval\(\) \{ return (\d+)_ms; \}/, unit: 'ms' },
    { id: 'webkit.dom-timer.nested-alignment', name: 'minimumAlignmentForMaximallyNestedTimers', re: /minimumAlignmentForMaximallyNestedTimers\(\) \{ return (\d+)_ms; \}/, unit: 'ms' },
    { id: 'webkit.dom-timer.default-alignment', name: 'defaultAlignmentInterval', re: /defaultAlignmentInterval\(\) \{ return (\d+)_s; \}/, unit: 's' },
    { id: 'webkit.dom-timer.low-power-alignment', name: 'defaultAlignmentIntervalInLowPowerOrThermallyMitigatedMode', re: /defaultAlignmentIntervalInLowPowerOrThermallyMitigatedMode\(\) \{ return (\d+)_ms; \}/, unit: 'ms' },
    { id: 'webkit.dom-timer.cross-origin-alignment', name: 'nonInteractedCrossOriginFrameAlignmentInterval', re: /nonInteractedCrossOriginFrameAlignmentInterval\(\) \{ return (\d+)_ms; \}/, unit: 'ms' },
    { id: 'webkit.dom-timer.hidden-alignment', name: 'hiddenPageAlignmentInterval', re: /hiddenPageAlignmentInterval\(\) \{ return (\d+)_s; \}/, unit: 's' },
  ] },
  { tree: 'webkit', path: 'Source/WebCore/page/Performance.cpp', browsers: ['safari'], ex: [
    { id: 'webkit.performance.time-precision', name: 'timePrecision (default)', re: /static Seconds timePrecision \{ (\d+)_ms \};/, unit: 'ms' },
  ] },
  { tree: 'webkit', path: 'Source/WTF/wtf/Seconds.h', browsers: ['safari'], ex: [
    { id: 'webkit.performance.high-time-precision', name: 'Seconds::highTimePrecision (used by Performance::allowHighPrecisionTime)', re: /highTimePrecision\(\)\s*\{\s*return Seconds::fromMicroseconds\((\d+)\);/, unit: 'us' },
  ] },
  { tree: 'webkit', path: 'Source/WebCore/platform/graphics/AnimationFrameRate.h', browsers: ['safari'], ex: [
    { id: 'webkit.frame-rate.full-speed-fps', name: 'FullSpeedFramesPerSecond', re: /FullSpeedFramesPerSecond = (\d+);/, unit: 'fps' },
    { id: 'webkit.frame-rate.half-speed-fps', name: 'HalfSpeedThrottlingFramesPerSecond', re: /HalfSpeedThrottlingFramesPerSecond = (\d+);/, unit: 'fps' },
    { id: 'webkit.frame-rate.aggressive-interval', name: 'AggressiveThrottlingAnimationInterval', re: /AggressiveThrottlingAnimationInterval \{ (\d+)_s \};/, unit: 's', note: 'Used for OutsideViewport throttling' },
  ] },
  { tree: 'webkit', path: 'Source/WebCore/platform/graphics/AnimationFrameRate.cpp', browsers: ['safari'], ex: [
    { id: 'webkit.frame-rate.half-speed-reasons', name: 'halfSpeedThrottlingReasons', re: /halfSpeedThrottlingReasons \{ ([^}]+) \};/, unit: 'list' },
  ] },
  { tree: 'webkit', path: 'Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml', browsers: ['safari'], webkitPrefs: [
    'DOMTimersThrottlingEnabled', 'HiddenPageDOMTimerThrottlingEnabled', 'HiddenPageDOMTimerThrottlingAutoIncreases',
    'HiddenPageCSSAnimationSuspensionEnabled', 'PreferPageRenderingUpdatesNear60FPSEnabled',
  ] },
  { tree: 'brave', path: 'chromium_src/third_party/blink/renderer/core/timing/time_clamper.cc', browsers: ['brave'], ex: [
    { id: 'brave.time-clamper.round-us', name: 'kBraveTimerResolutionMicroseconds', re: /kBraveTimerResolutionMicroseconds = (\d+);/, unit: 'us', note: 'Applies to both coarse and fine resolution only when kBraveRoundTimeStamps is enabled' },
  ] },
  { tree: 'brave', path: 'chromium_src/third_party/blink/common/features.cc', browsers: ['brave'], ex: [
    { id: 'brave.feature.BraveRoundTimeStamps', name: 'kBraveRoundTimeStamps', re: /BASE_FEATURE\(kBraveRoundTimeStamps, base::FEATURE_(\w+)_BY_DEFAULT\);/, unit: 'feature-default' },
  ] },
  { tree: 'playwright', path: 'packages/playwright-core/src/server/chromium/chromiumSwitches.ts', browsers: ['chrome', 'edge', 'brave'], switches: true, framework: 'playwright' },
  { tree: 'puppeteer', path: 'packages/puppeteer-core/src/node/ChromeLauncher.ts', browsers: ['chrome', 'edge', 'brave'], switches: true, framework: 'puppeteer' },
  { tree: 'playwright', path: 'browser_patches/firefox/preferences/playwright.cfg', browsers: ['firefox'], ffPrefs: 'cfg', framework: 'playwright' },
  { tree: 'puppeteer', path: 'packages/browsers/src/browser-data/firefox.ts', browsers: ['firefox'], ffPrefs: 'ts', framework: 'puppeteer' },
];

const TIMER_SWITCHES = [
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding', '--disable-ipc-flooding-protection', '--disable-back-forward-cache',
  '--disable-hang-monitor', '--enable-automation',
];
const TIMER_FF_PREFS = [
  'focusmanager.testmode', 'widget.windows.window_occlusion_tracking.enabled',
  'threads.lower_mainthread_priority_in_background.enabled', 'dom.ipc.processPriorityManager.enabled',
  'dom.min_background_timeout_value', 'dom.timeout.enable_budget_timer_throttling',
];

const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const src = (tree, p, lines) => ({ kind: 'source', repo: REPO[tree].cite, path: p, revision: REV[tree], lines, checked: CHECKED });
const parseValue = (s, transform) => {
  if (transform === 'product') return s.split('*').map((x) => Number(x.trim())).reduce((a, b) => a * b, 1);
  if (/^-?(\d+(\.\d+)?|\.\d+)$/.test(s)) return Number(s);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'ENABLED') return 'enabled';
  if (s === 'DISABLED') return 'disabled';
  return s.trim();
};

const records = [];
const problems = [];
for (const f of FILES) {
  const url = raw(REPO[f.tree].mirror, REV[f.tree], f.path);
  const text = await fetchCached(COLLECTOR, `${f.tree}-${REV[f.tree]}`, url, f.path);
  const base = { browsers: f.browsers, review: 'draft' };
  if (f.ex) {
    for (const e of f.ex) {
      const m = e.re.exec(text);
      if (!m) { problems.push(`${e.id}: no match in ${f.path}`); continue; }
      const start = lineOf(text, m.index); const end = lineOf(text, m.index + m[0].length);
      records.push({ ...base, id: e.id, name: e.name, value: e.kind === 'present' ? true : parseValue(m[1], e.transform),
        ...(e.unit ? { unit: e.unit } : {}), ...(e.note ? { note: e.note } : {}), matched: m[0].replace(/\s+/g, ' ').slice(0, 200),
        sources: [src(f.tree, f.path, start === end ? `${start}` : `${start}-${end}`)] });
    }
  }
  if (f.prefs) {
    for (const name of f.prefs) {
      const re = new RegExp(`^- name: ${name.replace(/\./g, '\\.')}\\n  type: (\\S+)\\n  value: (.+)\\n`, 'm');
      const m = re.exec(text);
      if (!m) { problems.push(`gecko pref ${name}: no match`); continue; }
      const start = lineOf(text, m.index);
      records.push({ ...base, id: `gecko.pref.${name}`, name, value: parseValue(m[2].trim() === 'true' ? 'true' : m[2].trim()), unit: 'pref', prefType: m[1],
        matched: m[0].replace(/\s+/g, ' ').trim(), sources: [src(f.tree, f.path, `${start}-${start + 3}`)] });
    }
  }
  if (f.webkitPrefs) {
    for (const name of f.webkitPrefs) {
      const re = new RegExp(`^${name}:\\n[\\s\\S]*?\\n  defaultValue:\\n[\\s\\S]*?\\n    WebKit:\\n((?:      .*\\n)+)`, 'm');
      const m = re.exec(text);
      if (!m) { problems.push(`webkit pref ${name}: no match`); continue; }
      const start = lineOf(text, m.index); const end = lineOf(text, m.index + m[0].length) - 1;
      const values = Object.fromEntries(m[1].trim().split('\n').map((l) => { const i = l.lastIndexOf(':'); return [l.slice(0, i).trim().replace(/^"|"$/g, ''), parseValue(l.slice(i + 1).trim())]; }));
      records.push({ ...base, id: `webkit.pref.${name}`, name, value: values, unit: 'webkit-preference-default (WebKit key)',
        matched: `defaultValue.WebKit: ${m[1].trim().replace(/\s+/g, ' ')}`, sources: [src(f.tree, f.path, `${start}-${end}`)] });
    }
  }
  if (f.switches) {
    for (const sw of TIMER_SWITCHES) {
      const i = text.indexOf(`'${sw}'`);
      const present = i >= 0;
      records.push({ ...base, id: `${f.framework}.chromium-switch.${sw.replace(/^--/, '')}`, name: sw, value: present, unit: 'default-launch-switch',
        matched: present ? text.split('\n')[lineOf(text, i) - 1].trim() : 'absent',
        sources: [src(f.tree, f.path, present ? `${lineOf(text, i)}` : undefined)].map((s) => (s.lines ? s : (({ lines, ...r }) => r)(s))) });
    }
  }
  if (f.ffPrefs) {
    for (const name of TIMER_FF_PREFS) {
      const re = f.ffPrefs === 'cfg' ? new RegExp(`pref\\("${name.replace(/\./g, '\\.')}",\\s*([^)]+)\\);`) : new RegExp(`'${name.replace(/\./g, '\\.')}':\\s*([^,\\n]+),`);
      const m = re.exec(text);
      records.push({ ...base, id: `${f.framework}.firefox-pref.${name}`, name, value: m ? parseValue(m[1].trim().replace(/^'|'$/g, '')) : null, unit: 'default-profile-pref',
        matched: m ? m[0] : 'absent', sources: [src(f.tree, f.path, m ? `${lineOf(text, m.index)}` : undefined)].map((s) => (s.lines ? s : (({ lines, ...r }) => r)(s))) });
    }
  }
}
records.sort((a, b) => a.id.localeCompare(b.id));
const out = await writeRecords('timing/timer-constants.json', {
  collector: COLLECTOR,
  revision: Object.entries(REV).map(([k, v]) => `${k}@${v}`).sort().join(' '),
  generated: CHECKED,
  problems,
}, records);
console.log(`${records.length} records -> ${out}`);
if (problems.length) { console.error('Unmatched extractors:\n  ' + problems.join('\n  ')); process.exitCode = 1; }
