// FIRST STATEMENT of the worker realm.
const SEEN = typeof self.__devicelabPreload !== 'undefined';
const params = new URLSearchParams(location.search);
fetch('/report', { method: 'POST', body: JSON.stringify({ realm: params.get('realm'), preloadFirst: SEEN }) });
if (params.get('nest') === '1' && typeof Worker !== 'undefined') new Worker('/worker.js?realm=nested-dedicated-worker');
