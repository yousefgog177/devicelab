// edge-policies collector: Microsoft Edge policies from Microsoft's published policy reference, compared with
// Chromium's policy list (components/policy/resources/templates/policies.yaml) at the pinned Chromium tag.
// Edge-only = an Edge policy name that Chromium's list does not contain. For a curated set of
// compatibility-relevant policies the per-policy page is fetched for "Supported versions" and the options.
//
// Usage: node tools/collectors/edge-policies/index.mjs
// Output: research/browsers/edge-policies.json
//
// Source note: the MicrosoftDocs/Edge-Enterprise GitHub repository is not publicly readable (git ls-remote:
// "Repository not found", 2026-12-20), so the rendered learn.microsoft.com pages are the source. The index page
// carries its docs git_commit_id and updated_at, recorded in the output header.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const CHROMIUM = pins.browsers.chrome.sourceTag;
const EDGE_INDEX = 'https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies';
const policyUrl = (slug) => `https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/${slug}`;
const TP_DOC = 'https://learn.microsoft.com/en-us/microsoft-edge/web-platform/tracking-prevention';

// Compatibility-relevant policies whose detail pages are fetched (Edge-only and shared alike).
const DETAIL = [
  'TrackingPrevention', 'TrackingPreventionExceptions' /* may not exist; reported if absent */, 'AutomaticHttpsDefault',
  'SmartScreenEnabled', 'SmartScreenPuaEnabled', 'InternetExplorerIntegrationLevel', 'EnhanceSecurityMode',
  'ImplicitSignInEnabled', 'EdgeShoppingAssistantEnabled', 'PersonalizationReportingEnabled', 'DiagnosticData',
  'BlockThirdPartyCookies', 'UserAgentReduction', 'UserAgentClientHintsGREASEUpdateEnabled', 'ForceLegacyDefaultReferrerPolicy',
  'HttpsUpgradesEnabled', 'MixedContentAutoupgradeEnabled', 'BlockTruncatedCookies', 'AddressBarMicrosoftSearchInBingProviderEnabled',
];

const text = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// ---- Edge index ----
const indexHtml = await fetchCached('edge-policies', 'learn-microsoft-com', EDGE_INDEX, 'microsoft-edge-policies.html');
const docCommit = /git_commit_id" content="([0-9a-f]+)"/.exec(indexHtml)?.[1] ?? null;
const docUpdated = /"updated_at" content="([^"]+)"/.exec(indexHtml)?.[1] ?? null;
const edge = new Map();
const sections = [...indexHtml.matchAll(/<h3 id="([^"]+)">([^<]+)<\/h3>/g)];
for (let i = 0; i < sections.length; i++) {
  const body = indexHtml.slice(sections[i].index, sections[i + 1]?.index ?? indexHtml.length);
  for (const m of body.matchAll(/<a id="([a-z0-9]+)" href="microsoft-edge-policies\/([a-z0-9]+)"[^>]*>([A-Za-z0-9_]+)<\/a><\/td>\s*<td>([\s\S]*?)<\/td>/g)) {
    if (!edge.has(m[3])) edge.set(m[3], { name: m[3], slug: m[2], category: text(sections[i][2]), caption: text(m[4]) });
  }
}
if (edge.size < 300) throw new Error(`only ${edge.size} Edge policies parsed; page layout changed?`);

// ---- Chromium list ----
const P = 'components/policy/resources/templates/policies.yaml';
const yamlText = await fetchCached('edge-policies', CHROMIUM, raw('chromium/chromium', CHROMIUM, P), P);
const polBlock = yamlText.slice(0, yamlText.indexOf('\natomic_groups:'));
const chromium = new Map();
for (const m of polBlock.matchAll(/^  (\d+): (\w+)\s*$/gm)) chromium.set(m[2], { id: Number(m[1]), line: polBlock.slice(0, m.index).split('\n').length + 1 });
const chromiumLower = new Map([...chromium.keys()].map((k) => [k.toLowerCase(), k]));

// ---- details ----
const details = {};
for (const name of DETAIL) {
  const e = edge.get(name);
  if (!e) { details[name] = { absent: true }; continue; }
  const html = await fetchCached('edge-policies', 'learn-microsoft-com', policyUrl(e.slug), `policy-${e.slug}.html`);
  const t = text(html);
  const sv = /Supported versions (.*?) Description/.exec(t)?.[1] ?? null;
  const desc = /Description (.*?)(?: Supported features|$)/.exec(t)?.[1] ?? null;
  const win = sv ? /Windows: ≥ ([\d.]+)/.exec(sv)?.[1] ?? null : null;
  details[name] = { supportedVersions: sv, windowsSince: win, description: desc ? desc.slice(0, 900) : null };
}
const tpHtml = await fetchCached('edge-policies', 'learn-microsoft-com', TP_DOC, 'tracking-prevention.html');
const tpText = text(tpHtml);
const tpDefault = /(Balanced|Basic|Strict)[^.]{0,40}\(?\s*[Dd]efault\)?|[Dd]efault[^.]{0,60}?(Balanced|Basic|Strict)/.exec(tpText);
const tpSentence = tpDefault ? tpText.slice(Math.max(0, tpDefault.index - 160), tpDefault.index + tpDefault[0].length + 120) : null;

// ---- records ----
const edgeSrc = (slug) => ({ kind: 'vendor-doc', url: slug ? policyUrl(slug) : EDGE_INDEX, retrieved: CHECKED });
const records = [];
for (const e of [...edge.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  const exact = chromium.get(e.name);
  const ci = !exact && chromiumLower.get(e.name.toLowerCase());
  const d = details[e.name];
  records.push({
    name: e.name,
    edgeOnly: !exact && !ci,
    chromiumName: exact ? e.name : ci || null,
    ...(exact ? { chromiumId: exact.id } : {}),
    category: e.category,
    caption: e.caption,
    supportedOn: d && !d.absent ? d.supportedVersions : null,
    ...(d && !d.absent ? { windowsSince: d.windowsSince, description: d.description } : {}),
    sources: [
      edgeSrc(null),
      ...(d && !d.absent ? [edgeSrc(e.slug)] : []),
      { kind: 'source', repo: 'chromium/src', path: P, revision: CHROMIUM, ...(exact ? { lines: String(exact.line) } : {}), checked: CHECKED },
    ],
    review: 'draft',
  });
}
const edgeOnly = records.filter((r) => r.edgeOnly);
const header = {
  collector: 'edge-policies',
  revision: { chromium: CHROMIUM, edgeDocsCommit: docCommit, edgeDocsUpdated: docUpdated },
  generated: CHECKED,
  summary: { edgePolicies: records.length, edgeOnly: edgeOnly.length, sharedWithChromium: records.length - edgeOnly.length, chromiumPolicies: chromium.size },
  detailsAbsent: Object.entries(details).filter(([, v]) => v.absent).map(([k]) => k),
  trackingPreventionDefault: { evidence: tpSentence, source: { kind: 'vendor-doc', url: TP_DOC, retrieved: CHECKED } },
  note: '"supportedOn" is filled only for the curated DETAIL set (per-policy pages); the index page does not list versions. Edge-only is by exact name, with a case-insensitive fallback recorded in chromiumName.',
};
const out = await writeRecords('browsers/edge-policies.json', header, records);
console.error(`wrote ${out}: ${records.length} Edge policies, ${edgeOnly.length} Edge-only, Chromium ${chromium.size}; absent details: ${header.detailsAbsent.join(', ')}`);
