/**
 * Grouping of submissions for consensus: card (PCI vendor and device) x browser family and major version x backend
 * (ANGLE + WebGPU) x driver branch (phase0-plan.md section 5.4 items 3-4).
 */
import { isRecord } from './util.js';

/**
 * Driver branch from a Windows driver version as GPUInfo reports it.
 *   NVIDIA (0x10de): 32.0.16.2147 -> 621.47 -> "r620" (NVIDIA release branches step by 5).
 *   Others: the first three components (Intel 31.0.101.5590 -> "31.0.101"; AMD 32.0.21013.1000 -> "32.0.21013").
 */
export function driverBranch(pciVendor: string | null | undefined, driverVersion: string | null | undefined): string {
  if (!driverVersion) return 'unknown';
  const parts = driverVersion.split('.');
  if (pciVendor === '0x10de' && parts.length === 4) {
    const digits = `${(parts[2] ?? '').slice(-1)}${(parts[3] ?? '').padStart(4, '0')}`;
    const major = Number(digits.slice(0, 3));
    if (Number.isFinite(major) && major > 0) return `r${Math.floor(major / 5) * 5}`;
  }
  return parts.slice(0, 3).join('.') || 'unknown';
}

export interface GroupKey {
  pciVendor: string;
  pciDevice: string;
  browser: string;
  backend: string;
  driverBranch: string;
}

export function groupOf(capture: Record<string, unknown>): GroupKey {
  const md = isRecord(capture.metadata) ? capture.metadata : {};
  const gpu = isRecord(md.gpu) ? md.gpu : {};
  const browser = isRecord(md.browser) ? md.browser : {};
  const backend = isRecord(md.backend) ? md.backend : {};
  const pciVendor = typeof gpu.pciVendor === 'string' ? gpu.pciVendor : 'unknown';
  const pciDevice = typeof gpu.pciDevice === 'string' ? gpu.pciDevice : 'unknown';
  const major = String(browser.version ?? '').split('.')[0] || 'unknown';
  return {
    pciVendor,
    pciDevice,
    browser: `${String(browser.name ?? 'unknown')}-${major}`,
    backend: `${String(backend.angle ?? 'unknown')}+${String(backend.webgpu ?? 'unknown')}`,
    driverBranch: driverBranch(pciVendor, typeof gpu.driverVersion === 'string' ? gpu.driverVersion : null),
  };
}

export const groupKeyString = (g: GroupKey): string =>
  `${g.pciVendor}:${g.pciDevice}|${g.browser}|${g.backend}|${g.driverBranch}`;

/** A record-id and file-name safe slug of a group: `10de.2c05.chrome-159.d3d11+d3d12.r620`. */
export const groupSlug = (g: GroupKey): string =>
  [g.pciVendor.replace(/^0x/, ''), g.pciDevice.replace(/^0x/, ''), g.browser, g.backend, g.driverBranch]
    .join('.')
    .replace(/[^A-Za-z0-9._+-]/g, '_');
