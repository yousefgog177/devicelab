// R10 codec probe: runs every configuration of research/media/codec-matrix.json in the current browser.
// Output shape (also saved by the harness as harvest/<date>/<host>/<browser>/codec-probe.json):
// { meta: { userAgent, userAgentData, href, started, finished }, results: [ { id, api, ok, value | error, ms } ] }
(async () => {
  const q = new URLSearchParams(location.search);
  const matrixUrl = q.get('matrix') || '../../../../research/media/codec-matrix.json';
  const only = q.get('only') || '';
  const timeout = Number(q.get('timeout') || 5000);
  const status = (s) => { document.getElementById('status').textContent = s; };

  const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeout))]);
  const errName = (e) => (e && e.name ? `${e.name}: ${e.message}` : String(e));

  async function runEntry(c) {
    const a = c.args;
    switch (c.api) {
      case 'canPlayType': return document.createElement(a.type.startsWith('audio/') ? 'audio' : 'video').canPlayType(a.type);
      case 'MediaSource.isTypeSupported': {
        const MS = self.MediaSource || self.ManagedMediaSource;
        return MS ? MS.isTypeSupported(a.type) : 'no MediaSource';
      }
      case 'MediaCapabilities.decodingInfo': {
        const r = await navigator.mediaCapabilities.decodingInfo(a);
        return { supported: r.supported, smooth: r.smooth, powerEfficient: r.powerEfficient, keySystemAccess: r.keySystemAccess ? r.keySystemAccess.keySystem : null };
      }
      case 'MediaCapabilities.encodingInfo': {
        const r = await navigator.mediaCapabilities.encodingInfo(a);
        return { supported: r.supported, smooth: r.smooth, powerEfficient: r.powerEfficient };
      }
      case 'VideoDecoder.isConfigSupported': case 'VideoEncoder.isConfigSupported':
      case 'AudioDecoder.isConfigSupported': case 'AudioEncoder.isConfigSupported': {
        const ctor = self[c.api.split('.')[0]];
        if (!ctor) return 'no ' + c.api.split('.')[0];
        const r = await ctor.isConfigSupported(a);
        return { supported: r.supported };
      }
      case 'requestMediaKeySystemAccess': {
        const access = await navigator.requestMediaKeySystemAccess(a.keySystem, a.configs);
        const cfg = access.getConfiguration();
        return { keySystem: access.keySystem, configuration: { initDataTypes: cfg.initDataTypes, sessionTypes: cfg.sessionTypes, distinctiveIdentifier: cfg.distinctiveIdentifier, persistentState: cfg.persistentState,
          videoCapabilities: (cfg.videoCapabilities || []).map((v) => ({ contentType: v.contentType, robustness: v.robustness, encryptionScheme: v.encryptionScheme })),
          audioCapabilities: (cfg.audioCapabilities || []).map((v) => ({ contentType: v.contentType, robustness: v.robustness, encryptionScheme: v.encryptionScheme })) } };
      }
      case 'AudioContext': {
        const ctx = new AudioContext(a.options);
        try {
          switch (a.read) {
            case 'destination.maxChannelCount': return ctx.destination.maxChannelCount;
            case 'state-before-gesture': return ctx.state;
            case 'renderQuantumSize': return 'renderQuantumSize' in ctx ? ctx.renderQuantumSize : 'not exposed';
            default: return ctx[a.read];
          }
        } finally { ctx.close(); }
      }
      default: throw new Error('unknown api ' + c.api);
    }
  }

  const started = new Date().toISOString();
  let matrix;
  try {
    matrix = (await (await fetch(matrixUrl)).json()).records;
  } catch (e) {
    status('cannot load matrix: ' + errName(e)); document.title = 'done'; return;
  }
  const entries = matrix.filter((c) => c.id.startsWith(only));
  const results = [];
  for (const [i, c] of entries.entries()) {
    status(`${i + 1}/${entries.length} ${c.id}`);
    const t0 = performance.now();
    try {
      const value = await withTimeout(Promise.resolve().then(() => runEntry(c)));
      results.push({ id: c.id, api: c.api, ok: true, value, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      results.push({ id: c.id, api: c.api, ok: false, error: errName(e), ms: Math.round(performance.now() - t0) });
    }
  }
  let uaData = null;
  if (navigator.userAgentData) {
    try { uaData = await navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'platformVersion', 'architecture']); } catch { uaData = null; }
  }
  const out = { meta: { userAgent: navigator.userAgent, userAgentData: uaData, href: location.href, started, finished: new Date().toISOString(), count: results.length }, results };
  window.__codecProbeResult = out;
  document.getElementById('result').textContent = JSON.stringify(out, null, 1);
  status('done');
  document.title = 'done';
})();
