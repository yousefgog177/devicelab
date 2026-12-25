// pci-ids: resolves PCI vendor and device names from the PCI ID repository (pci.ids), pinned to a
// commit of the pciutils/pciids GitHub mirror and recorded with the file's own Version/Date lines.
// Output: research/hardware/pci-ids.json with the three desktop GPU vendors, every assumed M1 GPU
// subject, and every GPU device id that Chromium's GPU lists reference for those vendors.
// Usage: node tools/collectors/pci-ids/index.mjs [commit]
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const COMMIT = process.argv[2] ?? '7ee17872000bb86239b3ab1cf980c4399a330907'; // HEAD of pciutils/pciids on 2026-12-20
const CHECKED = '2026-12-20';
const text = await fetchCached('pci-ids', COMMIT, raw('pciutils/pciids', COMMIT, 'pci.ids'), 'pci.ids');
const version = /^#\s*Version:\s*(\S+)/m.exec(text)?.[1];
const date = /^#\s*Date:\s*(.+)$/m.exec(text)?.[1]?.trim();
if (!version) throw new Error('pci.ids Version line missing');

// Parse vendors and devices (ignore subsystems and the class section after "C " lines).
const vendors = new Map();
let cur = null;
const lines = text.split('\n');
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (l.startsWith('C ')) break;
  let m;
  if ((m = /^([0-9a-f]{4})\s{2}(.+)$/.exec(l))) { cur = { name: m[2], line: i + 1, devices: new Map() }; vendors.set(m[1], cur); }
  else if (cur && (m = /^\t([0-9a-f]{4})\s{2}(.+)$/.exec(l))) cur.devices.set(m[1], { name: m[2], line: i + 1 });
}

const subjects = JSON.parse(await readFile(path.join(here, '..', 'gpu-lists', 'subjects.json'), 'utf8'));
const pins = JSON.parse(await readFile(path.join(here, '..', '..', '..', 'research', 'pins.json'), 'utf8'));
const TAG = pins.browsers.chrome.sourceTag;
// Device ids referenced by the GPU lists (read from the gpu-lists cache; run gpu-lists first).
const referenced = new Map();
for (const f of ['gpu/config/software_rendering_list.json', 'gpu/config/gpu_driver_bug_list.json']) {
  const j = JSON.parse(await fetchCached('gpu-lists', TAG, raw('chromium/chromium', TAG, f), f));
  for (const e of j.entries) for (const c of [e, ...(e.exceptions ?? [])]) {
    if (!c.vendor_id || !c.device_id) continue;
    for (const d of c.device_id) {
      const key = `${c.vendor_id.toLowerCase()}:${('0000' + parseInt(d, 16).toString(16)).slice(-4)}`;
      if (!referenced.has(key)) referenced.set(key, new Set());
      referenced.get(key).add(`${f.includes('software') ? 'software-rendering-list' : 'gpu-driver-bug-list'}#${e.id}`);
    }
  }
}

const dataset = (line) => ({ kind: 'dataset', name: 'pci.ids (PCI ID Repository)', url: `https://github.com/pciutils/pciids/blob/${COMMIT}/pci.ids${line ? `#L${line}` : ''}`, version: `${version} (${date})`, retrieved: CHECKED });
const records = [];
for (const vid of ['8086', '10de', '1002']) {
  const v = vendors.get(vid);
  records.push({ kind: 'vendor', vendor: `0x${vid}`, name: v.name, deviceCount: v.devices.size, sources: [dataset(v.line)], review: 'draft' });
}
for (const g of subjects.gpus) {
  const vid = g.vendor.slice(2).toLowerCase(), did = g.device.slice(2).toLowerCase();
  const d = vendors.get(vid)?.devices.get(did);
  if (!d) throw new Error(`subject ${g.id} not in pci.ids`);
  records.push({ kind: 'device', subject: g.id, vendor: g.vendor, device: g.device, vendorName: vendors.get(vid).name, name: d.name, sources: [dataset(d.line)], review: 'draft' });
}
for (const [key, refs] of [...referenced].sort()) {
  const [v, did] = key.split(':');
  const vid = v.slice(2);
  if (!['8086', '10de', '1002'].includes(vid)) continue;
  const d = vendors.get(vid)?.devices.get(did);
  records.push({ kind: 'device', vendor: v, device: `0x${did}`, vendorName: vendors.get(vid).name, name: d?.name ?? null, ...(d ? {} : { status: 'not-in-pci-ids' }), referencedBy: [...refs].sort(), sources: [dataset(d?.line)], review: 'draft' });
}
const out = await writeRecords('hardware/pci-ids.json', { collector: 'pci-ids', revision: COMMIT, pciIdsVersion: version, pciIdsDate: date, generated: CHECKED, licence: 'GPL-2.0-or-later OR BSD-3-Clause (per the pci.ids header)' }, records);
console.log('wrote', out, 'version', version, 'records', records.length);
