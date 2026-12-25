/**
 * Resolvers for the other stock browsers' sources (plans/04 §2.2). Each returns a download URL and, where the vendor
 * publishes one, the expected digest; cache.ts verifies against it on first download.
 *
 * Response shapes: the Edge `Product`/`Releases`/`Platform`/`Architecture`/`ProductVersion` fields are the ones
 * tools/release-watch reads; the Edge `Artifacts` fields and the Brave asset naming are unverified against a live
 * response and must be checked before the first real download.
 */
import { PINNED } from '../data/index.js';
import { DeviceLabError } from '../errors.js';
import type { Channel } from '../types.js';
import { compareVersions } from '../version.js';
import { defaultFetch, type FetchLike, getJson } from './http.js';
import type { HostPlatform } from './platform.js';

export interface VendorDownload {
  version: string;
  url: string;
  format: 'zip' | 'msi' | 'pkg' | 'deb' | 'rpm' | 'dmg' | 'tar.xz' | 'exe';
  /** Vendor-published digest, when there is one. */
  digest?: { algorithm: 'sha256' | 'sha512'; value: string };
  /** Where the digest has to come from when the vendor response carries none. */
  digestSource: 'vendor-api' | 'vendor-checksums-file' | 'trust-on-first-download';
}

// --- Edge ------------------------------------------------------------------------------------------------------

export interface EdgeProduct {
  Product: string;
  Releases: {
    ReleaseId?: number;
    Platform: string;
    Architecture: string;
    ProductVersion: string;
    Artifacts?: {
      ArtifactName: string;
      Location: string;
      Hash?: string;
      HashAlgorithm?: string;
      SizeInBytes?: number;
    }[];
  }[];
}

const EDGE_PRODUCTS: Partial<Record<Channel, string>> = {
  stable: 'Stable',
  beta: 'Beta',
  dev: 'Dev',
  canary: 'Canary',
};

function edgePlatform(p: HostPlatform): {
  platform: string;
  arch: string;
  artifact: string;
  format: VendorDownload['format'];
} {
  const arch = p.arch === 'arm64' ? 'arm64' : p.arch === 'x86' ? 'x86' : 'x64';
  if (p.os === 'windows') return { platform: 'Windows', arch, artifact: 'msi', format: 'msi' };
  if (p.os === 'macos') return { platform: 'MacOS', arch: 'universal', artifact: 'pkg', format: 'pkg' };
  return { platform: 'Linux', arch: 'x64', artifact: 'deb', format: 'deb' };
}

export async function resolveEdge(
  spec: { channel: Channel; version?: string },
  host: HostPlatform,
  opts: { fetch?: FetchLike; url?: string } = {},
): Promise<VendorDownload> {
  const products = await getJson<EdgeProduct[]>(opts.fetch ?? defaultFetch, opts.url ?? PINNED.browsers.edge.endpoint);
  const name = EDGE_PRODUCTS[spec.channel];
  const product = products.find((p) => p.Product === name);
  if (!product) throw new DeviceLabError('EB_COMPONENT_MISSING', `Edge update API lists no ${spec.channel} product`);
  const want = edgePlatform(host);
  const releases = product.Releases.filter((r) => r.Platform === want.platform && r.Architecture === want.arch).sort(
    (a, b) => compareVersions(a.ProductVersion, b.ProductVersion),
  );
  const release = spec.version ? releases.find((r) => r.ProductVersion === spec.version) : releases.at(-1);
  if (!release) {
    throw new DeviceLabError(
      'EB_COMPONENT_MISSING',
      `Edge ${spec.channel} ${spec.version ?? 'latest'} is not offered for ${want.platform}/${want.arch} (the update API keeps recent releases only)`,
    );
  }
  const art = release.Artifacts?.find((a) => a.ArtifactName === want.artifact);
  if (!art)
    throw new DeviceLabError('EB_COMPONENT_MISSING', `Edge ${release.ProductVersion} has no ${want.artifact} artifact`);
  const out: VendorDownload = {
    version: release.ProductVersion,
    url: art.Location,
    format: want.format,
    digestSource: art.Hash ? 'vendor-api' : 'trust-on-first-download',
  };
  if (art.Hash && /sha256/i.test(art.HashAlgorithm ?? 'SHA256')) {
    // The API has been seen to return base64 or hex; normalise to lowercase hex.
    out.digest = { algorithm: 'sha256', value: normaliseDigest(art.Hash) };
  }
  return out;
}

export function normaliseDigest(value: string): string {
  if (/^[0-9a-f]+$/i.test(value)) return value.toLowerCase();
  return Buffer.from(value, 'base64').toString('hex');
}

// --- Firefox ---------------------------------------------------------------------------------------------------

export function firefoxArchivePlatform(p: HostPlatform): string {
  if (p.os === 'windows') return p.arch === 'arm64' ? 'win64-aarch64' : p.arch === 'x86' ? 'win32' : 'win64';
  if (p.os === 'macos') return 'mac';
  return p.arch === 'arm64' ? 'linux-aarch64' : 'linux-x86_64';
}

export function firefoxArchive(
  version: string,
  host: HostPlatform,
  locale = 'en-US',
): VendorDownload & { sums: string; sumsSignature: string; keyUrl: string; path: string } {
  const base = `https://archive.mozilla.org/pub/firefox/releases/${version}/`;
  const platform = firefoxArchivePlatform(host);
  let file: string;
  let format: VendorDownload['format'];
  if (host.os === 'windows') {
    file = `Firefox Setup ${version}.exe`;
    format = 'exe';
  } else if (host.os === 'macos') {
    file = `Firefox ${version}.dmg`;
    format = 'dmg';
  } else {
    file = `firefox-${version}.tar.xz`;
    format = 'tar.xz';
  }
  const rel = `${platform}/${locale}/${file}`;
  return {
    version,
    url: base + rel.split('/').map(encodeURIComponent).join('/'),
    format,
    digestSource: 'vendor-checksums-file',
    path: rel,
    sums: `${base}SHA512SUMS`,
    sumsSignature: `${base}SHA512SUMS.asc`,
    keyUrl: `${base}KEY`,
  };
}

/** Parses Mozilla's `SHA512SUMS` (`<hex>  <path>` per line). The GPG check of SHA512SUMS.asc is not implemented. */
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64,128})\s+\*?(.+)$/i.exec(line.trim());
    if (m?.[1] && m[2]) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}

// --- Brave -----------------------------------------------------------------------------------------------------

export interface GithubRelease {
  tag_name: string;
  assets: { name: string; browser_download_url: string; digest?: string | null }[];
}

export function braveReleaseApi(version: string): string {
  return `https://api.github.com/repos/brave/brave-browser/releases/tags/v${version}`;
}

export async function resolveBrave(
  version: string,
  host: HostPlatform,
  opts: { fetch?: FetchLike; assetPattern?: RegExp } = {},
): Promise<VendorDownload> {
  const rel = await getJson<GithubRelease>(opts.fetch ?? defaultFetch, braveReleaseApi(version));
  const pattern =
    opts.assetPattern ??
    (host.os === 'windows'
      ? new RegExp(`win32-${host.arch === 'arm64' ? 'arm64' : 'x64'}\\.zip$`)
      : host.os === 'macos'
        ? /\.dmg$/
        : /amd64\.deb$/);
  const asset = rel.assets.find((a) => pattern.test(a.name));
  if (!asset) throw new DeviceLabError('EB_COMPONENT_MISSING', `Brave ${version} has no asset matching ${pattern}`);
  const format: VendorDownload['format'] = asset.name.endsWith('.zip')
    ? 'zip'
    : asset.name.endsWith('.dmg')
      ? 'dmg'
      : 'deb';
  const out: VendorDownload = {
    version,
    url: asset.browser_download_url,
    format,
    digestSource: 'trust-on-first-download',
  };
  // GitHub exposes `sha256:<hex>` digests on release assets.
  const d = asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : undefined;
  if (d) {
    out.digest = { algorithm: 'sha256', value: d.toLowerCase() };
    out.digestSource = 'vendor-api';
  }
  return out;
}
