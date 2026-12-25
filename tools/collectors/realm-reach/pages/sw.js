// FIRST STATEMENT of the service worker realm.
const SEEN = typeof self.__devicelabPreload !== 'undefined';
fetch('/report', { method: 'POST', body: JSON.stringify({ realm: 'service-worker', preloadFirst: SEEN }) });
