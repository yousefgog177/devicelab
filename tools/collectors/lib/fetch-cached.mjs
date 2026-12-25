// Shared download helper for collectors: fetch once into .cache/sources, throttle, retry on 429.
// Usage: const text = await fetchCached('net-errors', '159.0.8154.112', url, 'net_error_list.h');
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..', '..');
export const CACHE = path.join(ROOT, '.cache', 'sources');
export const RESEARCH = path.join(ROOT, 'research');

let last = 0;
const MIN_INTERVAL_MS = 500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchCached(collector, revision, url, name, { base64 = false, retries = 6 } = {}) {
  const dir = path.join(CACHE, collector, String(revision).replace(/[^\w.-]/g, '_'));
  const file = path.join(dir, name.replace(/[\\/:*?"<>|]/g, '_'));
  if (existsSync(file)) return readFile(file, 'utf8');
  await mkdir(dir, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    const wait = last + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    let res;
    try {
      res = await fetch(url, { headers: { 'user-agent': 'devicelab-research-collector' } });
    } catch (e) {
      // Dropped connections and DNS hiccups: retry with the same backoff as 429/5xx.
      if (attempt >= retries) throw e;
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= retries) throw new Error(`${res.status} after ${retries} retries: ${url}`);
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    let text = await res.text();
    if (base64) text = Buffer.from(text, 'base64').toString('utf8');
    await writeFile(file, text);
    return text;
  }
}

export function raw(repo, revision, filePath) {
  return `https://raw.githubusercontent.com/${repo}/${revision}/${filePath}`;
}

export function googlesource(project, revision, filePath) {
  return `https://chromium.googlesource.com/${project}/+/${revision}/${filePath}?format=TEXT`;
}

// Stable JSON: sorted object keys, two-space indent, trailing newline.
export function stableStringify(value) {
  const sort = (v) =>
    Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]))
    : v;
  return JSON.stringify(sort(value), null, 2) + '\n';
}

export async function writeRecords(relPath, header, records) {
  const out = path.join(RESEARCH, relPath);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, stableStringify({ ...header, records }));
  return out;
}
