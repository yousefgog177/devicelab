import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FullProfile, GpuPart, HostInfo } from '../src/types.js';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function readResearch<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(path.join(repoRoot, 'research', rel), 'utf8')) as T;
}

export const rtx5070ti = readResearch<GpuPart>('gpu-dataset/parts/gpu/nvidia-rtx-5070-ti.json');

/** Windows 11, Edge stable, RTX 5070 Ti desktop, 1440p at 125%. */
export function win11EdgeProfile(overrides: Partial<FullProfile> = {}): FullProfile {
  return {
    id: 'win11-edge-stable-rtx5070ti-1440p',
    browser: {
      name: 'edge',
      version: 'stable',
      settings: {
        thirdPartyCookies: 'block',
        trackingPrevention: 'balanced',
        languages: ['en-GB', 'en'],
        zoom: 1,
        popups: 'block',
        autoplay: 'block-audible',
        doNotTrack: false,
        defaultFontSize: 16,
      },
    },
    os: { name: 'windows', version: '11', build: '26100', arch: 'x64' },
    cpu: { hardwareConcurrency: 16 },
    gpu: { ref: 'gpu/nvidia-rtx-5070-ti', backend: 'd3d11', powerPreference: 'high-performance', part: rtx5070ti },
    display: {
      ref: 'display/1440p-125pct',
      width: 2048,
      height: 1152,
      scaleFactor: 1.25,
      availWidth: 2048,
      availHeight: 1104,
      colorDepth: 24,
      gamut: 'srgb',
      viewport: { width: 2048, height: 1010 },
    },
    memory: { deviceMemoryGB: 16 },
    locale: 'en-GB',
    timezone: 'Europe/London',
    input: { touch: false, pointer: 'fine', hover: true },
    theme: { colorScheme: 'dark', reducedMotion: false },
    network: {
      protocols: { http2: true, http3: 'off' },
      tls: { minVersion: '1.0', maxVersion: '1.3', postQuantumKeyAgreement: 'off', encryptedClientHello: 'on' },
      dns: { map: { 'app.test': '127.0.0.1' }, dnsOverHttps: 'off' },
    },
    permissions: { geolocation: 'granted', notifications: 'denied' },
    devices: { geolocation: { latitude: 51.5, longitude: -0.12 }, battery: { level: 0.5 } },
    ...overrides,
  };
}

/** Windows 11 host with an Intel Iris Xe (Tiger Lake) GPU: the profile's RTX 5070 Ti runs at the identity tier. */
export const windowsHostOther: HostInfo = {
  os: 'windows',
  osVersion: '10.0.26100',
  arch: 'x64',
  gpu: {
    vendorId: '0x8086',
    deviceId: '0x9a49',
    description: 'Intel(R) Iris(R) Xe Graphics',
    driverVersion: '31.0.101.5186',
    d3d11FeatureLevel: '12.1',
  },
};

/** The RTX 5070 Ti part's capture host (driver 32.0.16.2147): the hardware tier. */
export const windowsHostRtx5070ti: HostInfo = {
  os: 'windows',
  osVersion: '10.0.26300',
  arch: 'x64',
  gpu: { vendorId: '0x10DE', deviceId: '0x2C05', driverVersion: '32.0.16.2147', d3d11FeatureLevel: '12.1' },
};
