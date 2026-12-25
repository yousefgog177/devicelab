// Port of Chromium's user-agent client-hint brand-list and GREASE algorithm.
//
// Source: chromium/src components/embedder_support/user_agent_utils.cc at 159.0.8154.112
//   GetUserAgentBrandList            lines 153-174
//   GetRandomOrder                   lines 210-239
//   ShuffleBrandList                 lines 241-256
//   GenerateBrandVersionList         lines 504-533
//   GetGreasedUserAgentBrandVersion  lines 535-552
// Serialization: third_party/blink/common/user_agent/user_agent_metadata.cc lines 38-66
//   (an RFC 8941 structured-header List of strings, each with a `v` string parameter).
// Brave override: brave/brave-core v1.101.67 chromium_src/components/embedder_support/user_agent_utils.cc
//   (brand "Brave"; the full-version list carries "<major>.0.0.0" for every non-GREASE brand).
//
// The constants below are checked against the source text by index.mjs on every run, so a change
// upstream fails the collector instead of silently drifting.

export const GREASEY_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
export const GREASED_VERSIONS = ['8', '99', '24'];

const ORDERS_3 = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
// All 24 permutations of 0..3 in lexicographic order, as listed in the source.
const ORDERS_4 = [];
for (const a of [0, 1, 2, 3]) for (const b of [0, 1, 2, 3]) for (const c of [0, 1, 2, 3]) for (const d of [0, 1, 2, 3]) {
  if (new Set([a, b, c, d]).size === 4) ORDERS_4.push([a, b, c, d]);
}
export const ORDERS = { 3: ORDERS_3, 4: ORDERS_4 };

/** @typedef {{ brand: string, version: string }} BrandVersion */
/** @typedef {'major' | 'full'} VersionType */

export function getRandomOrder(seed, size) {
  if (size < 2 || size > 4) throw new RangeError(`brand list size ${size} outside 2..4`);
  if (size === 2) return [seed % size, (seed + 1) % size];
  const orders = ORDERS[size];
  return orders[seed % orders.length].slice();
}

export function shuffleBrandList(list, seed) {
  const order = getRandomOrder(seed, list.length);
  const out = new Array(list.length);
  for (let i = 0; i < order.length; i++) out[order[i]] = list[i];
  return out;
}

/** @returns {BrandVersion} */
export function getGreasedBrandVersion(seed, type) {
  const brand = `Not${GREASEY_CHARS[seed % GREASEY_CHARS.length]}A${GREASEY_CHARS[(seed + 1) % GREASEY_CHARS.length]}Brand`;
  const v = GREASED_VERSIONS[seed % GREASED_VERSIONS.length];
  return { brand, version: type === 'full' ? `${v}.0.0.0` : v };
}

/**
 * GenerateBrandVersionList(seed, brand, version, type, additional)
 * @param {number} seed  the major version number
 * @param {string|null} brand  product brand, or null for an unbranded Chromium build
 * @param {string} version  version string placed on Chromium and the product brand
 * @param {VersionType} type
 * @param {BrandVersion|null} [additional]
 * @returns {BrandVersion[]}
 */
export function generateBrandVersionList(seed, brand, version, type, additional = null) {
  if (!Number.isInteger(seed) || seed < 0) throw new RangeError('seed must be a non-negative integer (DCHECK_GE(seed, 0))');
  const list = [getGreasedBrandVersion(seed, type), { brand: 'Chromium', version }];
  if (brand != null) list.push({ brand, version });
  if (additional) list.push({ ...additional });
  return shuffleBrandList(list, seed);
}

/** RFC 8941 sf-string serialization as used by net::structured_headers. */
function sfString(s) {
  if (!/^[\x20-\x7e]*$/.test(s)) throw new Error(`not serializable as sf-string: ${s}`);
  return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** UserAgentMetadata::SerializeBrand{Major,Full}VersionList */
export function serializeBrandList(list) {
  return list.map(({ brand, version }) => (version === '' ? sfString(brand) : `${sfString(brand)};v=${sfString(version)}`)).join(', ');
}

/**
 * Brand lists a browser build would send, by product.
 * Chrome and Brave follow the open source exactly. Edge is closed source: its list is modelled as the same
 * algorithm with brand "Microsoft Edge", the Chromium brand carrying `chromiumFullVersion` and the Edge brand
 * carrying Edge's own full version in the full-version list. That Edge model is unverified until probed.
 * @param {{ product: 'chromium'|'chrome'|'edge'|'brave', fullVersion: string, chromiumFullVersion?: string }} opts
 */
export function brandLists({ product, fullVersion, chromiumFullVersion }) {
  const major = fullVersion.split('.')[0];
  const seed = Number.parseInt(major, 10);
  const brand = { chromium: null, chrome: 'Google Chrome', edge: 'Microsoft Edge', brave: 'Brave' }[product];
  if (brand === undefined) throw new Error(`unknown product ${product}`);
  // Brave: BRAVE_BRAND_VERSION_OVERRIDE_FOR_FULL_BRAND_VERSION_TYPE replaces the full version with "<major>.0.0.0".
  const fullBrandVersion = product === 'brave' ? `${major}.0.0.0` : fullVersion;
  const majorList = generateBrandVersionList(seed, brand, major, 'major');
  let fullList = generateBrandVersionList(seed, brand, fullBrandVersion, 'full');
  if (product === 'edge' && chromiumFullVersion) {
    fullList = fullList.map((b) => (b.brand === 'Chromium' ? { ...b, version: chromiumFullVersion } : b));
  }
  return {
    brands: majorList,
    fullVersionList: fullList,
    secChUa: serializeBrandList(majorList),
    secChUaFullVersionList: serializeBrandList(fullList),
  };
}
