// ct-logs: trusted certificate-transparency logs per browser version.
//   Chromium in-tree list: components/certificate_transparency/data/log_list.json at the pinned tag
//     (compiled into Chrome; Chrome also receives newer lists through the component updater).
//   Google's live list: https://www.gstatic.com/ct/log_list/v3/log_list.json (version + timestamp recorded).
//   Firefox: security/ct/CTKnownLogs.h at the pinned tag (generated from Chrome's list by getCTKnownLogs.py).
// Usage: node tools/collectors/ct-logs/index.mjs
// Output: research/network/ct-logs.json
import { createHash } from 'node:crypto';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const CHROME = { tag: '159.0.8154.112', path: 'components/certificate_transparency/data/log_list.json' };
const FIREFOX = { tag: 'FIREFOX_162_0_1_RELEASE', path: 'security/ct/CTKnownLogs.h' };
const LIVE = 'https://www.gstatic.com/ct/log_list/v3/log_list.json';
const logIdOf = (b64key) => createHash('sha256').update(Buffer.from(b64key, 'base64')).digest('base64');

function fromV3(json, source, list, browsers, lineOf) {
  const d = JSON.parse(json);
  const out = [];
  for (const op of d.operators) {
    for (const [arr, format] of [[op.logs || [], 'rfc6962'], [op.tiled_logs || [], 'static-ct-api (tiled)']]) {
      for (const l of arr) {
        const [state, info] = Object.entries(l.state || {})[0] || ['(none)', {}];
        out.push({
          list, browsers, listVersion: d.version, listTimestamp: d.log_list_timestamp,
          operator: op.name, description: l.description, logId: l.log_id, keyDerBase64: l.key, format,
          url: l.url || null, submissionUrl: l.submission_url || null, monitoringUrl: l.monitoring_url || null,
          mmd: l.mmd ?? null, state, stateTimestamp: info.timestamp || null,
          temporalInterval: l.temporal_interval || null,
          sources: [source(lineOf ? lineOf(l.log_id) : null)],
          review: 'draft',
        });
      }
    }
  }
  return { version: d.version, timestamp: d.log_list_timestamp, logs: out };
}

function fromFirefox(text) {
  const ops = [...text.matchAll(/\{"([^"]+)", (\d+)\},/g)].map((m) => m[1]);
  const lines = text.split('\n');
  const exp = text.match(/kCTExpirationTime = INT64_C\((\d+)\)/);
  const out = [];
  const re = /\{"([^"]+)", CTLogState::(\w+), CTLogFormat::(\w+),\s*(\d+),[^\n]*\n\s*(\d+),[^\n]*\n((?:\s*"(?:[^"\\]|\\.)*"\s*\n?)+),\s*(\d+)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const bytes = [...m[6].matchAll(/\\x([0-9a-f]{2})/g)].map((x) => parseInt(x[1], 16));
    const key = Buffer.from(bytes);
    const startLine = text.slice(0, m.index).split('\n').length;
    out.push({
      name: m[1], state: m[2], format: m[3], stateTimestamp: new Date(Number(m[4])).toISOString().replace('.000Z', 'Z'),
      operator: ops[Number(m[5])] ?? `#${m[5]}`, keyDerBase64: key.toString('base64'), logId: logIdOf(key.toString('base64')),
      keyLength: Number(m[7]), lines: `${startLine}-${startLine + m[0].split('\n').length - 1}`,
    });
  }
  void lines;
  return { expiration: exp ? new Date(Number(BigInt(exp[1]) / 1000n)).toISOString() : null, logs: out };
}

const chromeText = await fetchCached('ct-logs', CHROME.tag, raw('chromium/chromium', CHROME.tag, CHROME.path), 'log_list.json');
const liveText = await fetchCached('ct-logs', 'gstatic-2026-12-20', LIVE, 'log_list.json');
const ffText = await fetchCached('ct-logs', FIREFOX.tag, raw('mozilla-firefox/firefox', FIREFOX.tag, FIREFOX.path), 'CTKnownLogs.h');

const lineIn = (text) => (needle) => { const i = text.indexOf(needle); return i < 0 ? null : String(text.slice(0, i).split('\n').length); };
const chrome = fromV3(chromeText, (lines) => ({ kind: 'source', repo: 'chromium/src', path: CHROME.path, revision: CHROME.tag, ...(lines ? { lines } : {}), checked: CHECKED }),
  'chromium-in-tree', ['chrome-159', 'edge-159 (unverified)', 'brave-1.101 (unverified)'], lineIn(chromeText));
const live = fromV3(liveText, () => ({ kind: 'dataset', name: 'Google CT log list v3', url: LIVE, version: JSON.parse(liveText).version, retrieved: CHECKED }),
  'google-live-v3', ['chrome (component-updater delivered)'], null);
const ff = fromFirefox(ffText);
const ffRecords = ff.logs.map((l) => ({
  list: 'firefox-ctknownlogs', browsers: ['firefox-162'], listVersion: null, listTimestamp: null,
  operator: l.operator, description: l.name, logId: l.logId, keyDerBase64: l.keyDerBase64,
  format: l.format === 'Tiled' ? 'static-ct-api (tiled)' : 'rfc6962', url: null, submissionUrl: null, monitoringUrl: null, mmd: null,
  state: l.state === 'Admissible' ? 'admissible (qualified, usable or readonly)' : 'retired', stateTimestamp: l.stateTimestamp,
  temporalInterval: null, debugBuildOnly: l.operator.startsWith('Mozilla Test'),
  sources: [{ kind: 'source', repo: 'mozilla-firefox/firefox', path: FIREFOX.path, revision: FIREFOX.tag, lines: l.lines, checked: CHECKED }],
  review: 'draft',
}));

const records = [...chrome.logs, ...live.logs, ...ffRecords]
  .sort((a, b) => a.list.localeCompare(b.list) || a.operator.localeCompare(b.operator) || a.description.localeCompare(b.description));
const count = (logs) => logs.reduce((o, l) => { o[l.state] = (o[l.state] || 0) + 1; return o; }, {});
const ids = (logs) => new Set(logs.map((l) => l.logId));
const ffIds = ids(ffRecords), chIds = ids(chrome.logs), liveIds = ids(live.logs);
const summary = {
  'chromium-in-tree': { version: chrome.version, timestamp: chrome.timestamp, logs: chrome.logs.length, byState: count(chrome.logs) },
  'google-live-v3': { version: live.version, timestamp: live.timestamp, logs: live.logs.length, byState: count(live.logs) },
  'firefox-ctknownlogs': { expiration: ff.expiration, logs: ffRecords.length, debugBuildOnlyTestLogs: ffRecords.filter((r) => r.debugBuildOnly).length, byState: count(ffRecords) },
  overlap: {
    'firefox in chromium-in-tree': [...ffIds].filter((x) => chIds.has(x)).length,
    'firefox in live': [...ffIds].filter((x) => liveIds.has(x)).length,
    'chromium-in-tree in live': [...chIds].filter((x) => liveIds.has(x)).length,
  },
};
const out = await writeRecords('network/ct-logs.json', {
  collector: 'ct-logs', revision: `${CHROME.tag},${FIREFOX.tag},gstatic-v3-${live.version}`, generated: CHECKED, summary,
}, records);
console.log('wrote', out, JSON.stringify(summary, null, 1));
