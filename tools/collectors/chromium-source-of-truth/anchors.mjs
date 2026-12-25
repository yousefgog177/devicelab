// Shared helper: fetch a source file at a revision and locate anchor regexes,
// returning line numbers and the matched line text as evidence.
import { fetchCached } from '../lib/fetch-cached.mjs';

export async function locate(collector, revision, url, cacheName, anchors) {
  let text;
  try { text = await fetchCached(collector, revision, url, cacheName); }
  catch (e) { if (/^404/.test(e.message)) return { fileFound: false, anchors: anchors.map((a) => ({ label: a.label, found: false })) }; throw e; }
  const lines = text.split(/\r?\n/);
  return {
    fileFound: true,
    lineCount: lines.length,
    anchors: anchors.map((a) => {
      const re = a.re instanceof RegExp ? a.re : new RegExp(a.re);
      const idx = lines.findIndex((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && re.test(l));
      return idx < 0 ? { label: a.label, pattern: String(re), found: false }
        : { label: a.label, pattern: String(re), found: true, line: idx + 1, text: lines[idx].trim().slice(0, 180) };
    }),
  };
}
