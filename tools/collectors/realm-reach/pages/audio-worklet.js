// FIRST STATEMENT of the audio worklet realm.
const SEEN = typeof globalThis.__devicelabPreload !== 'undefined';
registerProcessor('devicelab-reach', class extends AudioWorkletProcessor {
  constructor() { super(); this.port.postMessage({ preloadFirst: SEEN }); }
  process() { return false; }
});
