/**
 * Network conditions both engines present for a profile's `network.shaping`: the link a preset describes (plans/11
 * Part 12), Chromium's effective connection type for it, and what `navigator.connection` reports. Full mode sends the
 * link to the browser (`Network.emulateNetworkConditions`); lite mode has no network stack to shape and reports the
 * values through its own `navigator.connection` and `navigator.onLine`.
 */
import type { NetworkSection } from '@devicelab/schema';

type Shaping = NonNullable<NetworkSection['shaping']>;
type ShapingPreset = NonNullable<Shaping['preset']>;
type ShapingCustom = NonNullable<Shaping['custom']>;

/**
 * plans/11 Part 12 preset table (down and up in kbit/s, round-trip time in ms, loss as a rate, jitter in ms). The
 * schema's `satellite` is the table's geostationary row.
 */
export const SHAPING_PRESETS: Readonly<
  Record<
    Exclude<ShapingPreset, 'offline' | 'custom'>,
    { downKbps: number; upKbps: number; rttMs: number; loss?: number; jitterMs?: number }
  >
> = {
  fiber: { downKbps: 500_000, upKbps: 250_000, rttMs: 5 },
  cable: { downKbps: 50_000, upKbps: 10_000, rttMs: 20 },
  dsl: { downKbps: 12_000, upKbps: 1_000, rttMs: 40 },
  '4g': { downKbps: 12_000, upKbps: 6_000, rttMs: 70, loss: 0.001, jitterMs: 10 },
  '3g': { downKbps: 1_600, upKbps: 750, rttMs: 300, loss: 0.01, jitterMs: 30 },
  'slow-3g': { downKbps: 400, upKbps: 400, rttMs: 400, loss: 0.01 },
  satellite: { downKbps: 25_000, upKbps: 3_000, rttMs: 600, loss: 0.005 },
};

export type ShapingLink = { offline: true } | ({ offline: false } & ShapingCustom);

/** The link a `network.shaping` value describes: a preset, with `custom` values over it (or on their own). */
export function shapingLink(shaping: Pick<Shaping, 'preset' | 'custom'>): ShapingLink | undefined {
  if (shaping.preset === 'offline') return { offline: true };
  const base = shaping.preset && shaping.preset !== 'custom' ? SHAPING_PRESETS[shaping.preset] : undefined;
  if (!base && !shaping.custom) return undefined;
  return { offline: false, ...base, ...shaping.custom };
}

/**
 * Chromium's effective connection type from the emulated round-trip time and downlink (net/nqe thresholds:
 * 2,010 / 1,420 / 272 ms; the NetInfo spec's 50 / 70 / 700 kbit/s).
 */
export function effectiveTypeFor(rttMs: number, downKbps: number | undefined): string {
  const down = downKbps ?? Number.POSITIVE_INFINITY;
  if (rttMs >= 2010 || down < 50) return 'slow-2g';
  if (rttMs >= 1420 || down < 70) return '2g';
  if (rttMs >= 272 || down < 700) return '3g';
  return '4g';
}

/** What `navigator.connection` and `navigator.onLine` report. */
export interface NetworkInformationValues {
  onLine: boolean;
  effectiveType: string;
  /** Milliseconds. */
  rtt: number;
  /** Mbit/s. */
  downlink: number;
  saveData: boolean;
}

/** Chromium's buckets and caps (network_information.cc `RoundRtt`, `RoundMbps`): 50 ms up to 3 s, 50 kbit/s up to 10 Mbit/s. */
const RTT_BUCKET_MS = 50;
const RTT_MAX_MS = 3000;
const DOWNLINK_BUCKET_KBPS = 50;
const DOWNLINK_MAX_KBPS = 10_000;

/**
 * The `navigator.connection` values for a link, with Chromium's rounding and caps but without its per-host noise
 * (up to ±10%): `rtt` in 50 ms steps up to 3,000, `downlink` in 50 kbit/s steps up to 10 Mbit/s. Without a link (no
 * `network.shaping`) the values are an unthrottled link's (rtt 0, downlink at the 10 Mbit/s cap, 4g). Offline: rtt 0,
 * downlink 0.
 */
export function networkInformationValues(link: ShapingLink | undefined): NetworkInformationValues {
  if (link?.offline)
    return { onLine: false, effectiveType: effectiveTypeFor(0, 0), rtt: 0, downlink: 0, saveData: false };
  const rttMs = link?.rttMs ?? 0;
  const downKbps = link?.downKbps !== undefined && link.downKbps > 0 ? link.downKbps : undefined;
  const rtt = Math.round(Math.min(rttMs, RTT_MAX_MS) / RTT_BUCKET_MS) * RTT_BUCKET_MS;
  const kbps = Math.min(downKbps ?? DOWNLINK_MAX_KBPS, DOWNLINK_MAX_KBPS);
  const downlink = (Math.round(kbps / DOWNLINK_BUCKET_KBPS) * DOWNLINK_BUCKET_KBPS) / 1000;
  return { onLine: true, effectiveType: effectiveTypeFor(rttMs, downKbps), rtt, downlink, saveData: false };
}
