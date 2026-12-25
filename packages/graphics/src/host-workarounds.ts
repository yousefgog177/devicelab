/**
 * Host-GPU stability workarounds kept on cross-vendor profiles (owner decision 7, docs/OWNER-QUESTIONS.md item 7 and
 * research/gpu-dataset/phase0-plan.md section 8.1, 2026-12-25).
 *
 * On a cross-vendor profile (an Intel profile on an NVIDIA host) the identity tier passes
 * --disable-gpu-driver-bug-workarounds and re-adds the profile vendor's workarounds, so the host vendor's own
 * workarounds are dropped. That is faithful to the profile but can make the real GPU unstable. The planner adds back
 * the workarounds listed here for the host's vendor, only when the host vendor differs from the profile vendor, and
 * reports each one as its own `approximate` entry with reason `host-workaround`.
 *
 * Keep the list short. Each entry is a Chromium driver-bug workaround name with the reason it is needed for stability
 * and a citation. `reviewed` stays false until a human has checked that the workaround only protects the host GPU and
 * changes nothing a page should observe for the profile.
 */
import type { OsName } from './types.js';

export interface HostStabilityWorkaround {
  /** Chromium driver-bug workaround name (gpu/config/gpu_driver_bug_list.json `features`). */
  id: string;
  /** Why the host GPU needs it for stability. */
  reason: string;
  /** Where the workaround and its condition come from. */
  citation: string;
  /** Host OSes it applies on (the list entry's `os.type`); every OS when omitted. */
  os?: OsName[];
  /** True once a human has reviewed the entry. */
  reviewed: boolean;
}

export type HostVendor = 'nvidia' | 'amd' | 'intel' | 'qualcomm' | 'apple';

/** PCI vendor id -> vendor key. */
export const HOST_VENDOR_IDS: Readonly<Record<number, HostVendor>> = Object.freeze({
  4318: 'nvidia', // 0x10de
  4098: 'amd', // 0x1002
  4130: 'amd', // 0x1022
  32902: 'intel', // 0x8086
  20803: 'qualcomm', // 0x5143
  4203: 'apple', // 0x106b
});

const BUG_LIST = 'chromium/src gpu/config/gpu_driver_bug_list.json @ 159.0.8154.112';

/** The reviewed list, per host vendor. Start minimal; add entries only with a citation. */
export const HOST_STABILITY_WORKAROUNDS: Readonly<Record<HostVendor, readonly HostStabilityWorkaround[]>> = {
  nvidia: [
    {
      id: 'disable_graphite_d3d11_delay_flush',
      reason: 'delaying the D3D11 flush causes flickering with Skia Graphite on NVIDIA GPUs',
      citation: `${BUG_LIST}, entry 506 (crbug.com/568041933)`,
      os: ['windows'],
      reviewed: false,
    },
  ],
  amd: [],
  intel: [],
  qualcomm: [],
  apple: [],
};

/** The listed workarounds for a host GPU vendor id on a host OS (empty for unknown vendors). */
export function hostStabilityWorkarounds(
  vendorId: number,
  hostOs: OsName,
  list: Readonly<Record<HostVendor, readonly HostStabilityWorkaround[]>> = HOST_STABILITY_WORKAROUNDS,
): HostStabilityWorkaround[] {
  const vendor = HOST_VENDOR_IDS[vendorId];
  if (!vendor) return [];
  return list[vendor].filter((w) => !w.os || w.os.includes(hostOs));
}
