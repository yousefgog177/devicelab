/**
 * Chrome for Testing resolver (plans/04 §2.2).
 *
 * The pinned endpoint (research/pins.json `browsers.chrome.endpoint`) is
 * `.../chrome-for-testing/last-known-good-versions.json`; it resolves channels. Download URLs for a version come
 * from `known-good-versions-with-downloads.json` in the same directory. CfT publishes no digests, so the SHA-256 is
 * recorded in devicelab.lock on first download and enforced afterwards (see cache.ts).
 */
import { PINNED } from '../data/index.js';
import { DeviceLabError } from '../errors.js';
import type { Channel } from '../types.js';
import { compareVersions, majorOf } from '../version.js';
import { defaultFetch, type FetchLike, getJson } from './http.js';
import type { CftPlatform } from './platform.js';

export type CftArtifact = 'chrome' | 'chromedriver' | 'chrome-headless-shell';

interface CftDownload {
  platform: string;
  url: string;
}

export interface LastKnownGoodVersions {
  timestamp: string;
  channels: Record<string, { channel: string; version: string; revision: string }>;
}

export interface KnownGoodVersionsWithDownloads {
  timestamp: string;
  versions: { version: string; revision: string; downloads?: Partial<Record<CftArtifact, CftDownload[]>> }[];
}

export interface CftResolution {
  version: string;
  revision: string;
  platform: CftPlatform;
  artifact: CftArtifact;
  url: string;
  /** How the version spec was resolved. */
  resolvedFrom: 'exact' | 'major' | 'channel' | 'pin';
}

export interface CftOptions {
  fetch?: FetchLike;
  /** Defaults to the pinned endpoint. */
  lastKnownGoodUrl?: string;
  signal?: AbortSignal;
}

export function cftEndpoints(lastKnownGoodUrl = PINNED.browsers.chrome.endpoint): {
  lastKnownGood: string;
  knownGoodWithDownloads: string;
} {
  const base = lastKnownGoodUrl.slice(0, lastKnownGoodUrl.lastIndexOf('/') + 1);
  return { lastKnownGood: lastKnownGoodUrl, knownGoodWithDownloads: `${base}known-good-versions-with-downloads.json` };
}

const CHANNEL_KEYS: Partial<Record<Channel, string>> = { stable: 'Stable', beta: 'Beta', dev: 'Dev', canary: 'Canary' };

export class ChromeForTesting {
  private readonly fetchImpl: FetchLike;
  private readonly urls: ReturnType<typeof cftEndpoints>;
  private readonly signal: AbortSignal | undefined;
  private knownGood: Promise<KnownGoodVersionsWithDownloads> | undefined;

  constructor(opts: CftOptions = {}) {
    this.fetchImpl = opts.fetch ?? defaultFetch;
    this.urls = cftEndpoints(opts.lastKnownGoodUrl);
    this.signal = opts.signal;
  }

  async channelVersion(channel: Channel): Promise<string> {
    const key = CHANNEL_KEYS[channel];
    if (!key) throw new DeviceLabError('EB_PROFILE_INVALID', `Chrome for Testing has no ${channel} channel`);
    const d = await getJson<LastKnownGoodVersions>(this.fetchImpl, this.urls.lastKnownGood, this.signal);
    const v = d.channels[key]?.version;
    if (!v) throw new DeviceLabError('EB_COMPONENT_MISSING', `Chrome for Testing lists no ${key} version`);
    return v;
  }

  private versions(): Promise<KnownGoodVersionsWithDownloads> {
    this.knownGood ??= getJson<KnownGoodVersionsWithDownloads>(
      this.fetchImpl,
      this.urls.knownGoodWithDownloads,
      this.signal,
    );
    return this.knownGood;
  }

  /**
   * Resolves `159.0.8154.112`, `159`, `stable`, or `pinned` (the research pin) to one download.
   * `stable-1` and other relative aliases belong to the release watcher and are rejected here.
   */
  async resolve(spec: string, platform: CftPlatform, artifact: CftArtifact = 'chrome'): Promise<CftResolution> {
    let version: string;
    let resolvedFrom: CftResolution['resolvedFrom'];
    const list = await this.versions();
    if (spec === 'pinned') {
      version = PINNED.browsers.chrome.stable;
      resolvedFrom = 'pin';
    } else if (spec in CHANNEL_KEYS) {
      version = await this.channelVersion(spec as Channel);
      resolvedFrom = 'channel';
    } else if (/^\d+$/.test(spec)) {
      const major = Number(spec);
      const candidates = list.versions
        .filter((v) => majorOf(v.version) === major && v.downloads?.[artifact]?.some((d) => d.platform === platform))
        .map((v) => v.version)
        .sort(compareVersions);
      const newest = candidates.at(-1);
      if (!newest)
        throw new DeviceLabError('EB_COMPONENT_MISSING', `no Chrome for Testing ${major} build for ${platform}`);
      version = newest;
      resolvedFrom = 'major';
    } else if (/^\d+\.\d+\.\d+\.\d+$/.test(spec)) {
      version = spec;
      resolvedFrom = 'exact';
    } else {
      throw new DeviceLabError('EB_PROFILE_INVALID', `unsupported Chrome version spec "${spec}"`);
    }
    const entry = list.versions.find((v) => v.version === version);
    const dl = entry?.downloads?.[artifact]?.find((d) => d.platform === platform);
    if (!entry || !dl) {
      throw new DeviceLabError(
        'EB_COMPONENT_MISSING',
        `Chrome for Testing has no ${artifact} ${version} for ${platform} (${this.urls.knownGoodWithDownloads})`,
      );
    }
    return { version, revision: entry.revision, platform, artifact, url: dl.url, resolvedFrom };
  }
}
