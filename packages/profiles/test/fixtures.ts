import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMemoryRepository, type MemoryRepositoryInput } from '../src/index.js';

export const PROFILES_DIR = fileURLToPath(new URL('../../../profiles/', import.meta.url));

export function gpuPart(id: string): unknown {
  return JSON.parse(readFileSync(`${PROFILES_DIR}parts/gpu/${id}.json`, 'utf8'));
}

export const parts = {
  os: {
    kind: 'os',
    id: 'windows-11-26100',
    version: 1,
    data: { name: 'windows', version: '11', build: '26100' },
    provenance: { data: { record: 'test:os' }, 'data.build': { record: 'test:os-build', note: 'build record' } },
  },
  chrome: { kind: 'browser', id: 'chrome', version: 2, data: { name: 'chrome', family: 'chromium' } },
  edge: {
    kind: 'browser',
    id: 'edge',
    version: 1,
    data: { name: 'edge', family: 'chromium', settings: { trackingPrevention: 'balanced' } },
  },
  firefox: { kind: 'browser', id: 'firefox', version: 1, data: { name: 'firefox', family: 'gecko' } },
  theme: {
    kind: 'theme',
    id: 'windows-11-chromium',
    version: 3,
    data: { os: 'windows-11', family: 'chromium', colorScheme: 'light', accentColor: '#0078d4', scrollbarWidth: 17 },
    provenance: { data: { record: 'test:theme' } },
  },
  // Firefox draws its own widgets, so a Firefox profile needs a theme of the gecko family (rule theme.match-family).
  themeGecko: {
    kind: 'theme',
    id: 'windows-11-gecko',
    version: 1,
    data: { os: 'windows-11', family: 'gecko', colorScheme: 'light', accentColor: '#0078d4', scrollbarWidth: 17 },
    provenance: { data: { record: 'test:theme-gecko' } },
  },
  cpu: {
    kind: 'cpu',
    id: 'test-cpu-8c16t',
    version: 1,
    data: { vendor: 'Test', model: 'T8', cores: 8, threads: 16, arch: 'x64', isaExtensions: ['sse4.2', 'avx2'] },
    provenance: { 'data.threads': { record: 'test:cpu-threads' } },
  },
  display1080: {
    kind: 'display',
    id: '1080p-100pct',
    version: 1,
    data: { width: 1920, height: 1080, scaleFactor: 1, refreshRate: 60 },
  },
  display1440: {
    kind: 'display',
    id: '1440p-125pct',
    version: 1,
    data: { width: 2560, height: 1440, scaleFactor: 1.25, refreshRate: 144 },
  },
  camera: { kind: 'camera', id: 'integrated-hd', version: 1, data: { label: 'Integrated HD camera' } },
};

export const base = {
  id: 'win11-chromium-base',
  browser: { ref: 'browser/chrome' },
  os: { ref: 'os/windows-11-26100' },
  theme: { ref: 'theme/windows-11-chromium', colorScheme: 'light' },
  locale: 'en-US',
  timezone: 'America/New_York',
  tags: ['windows'],
};

export function repo(extra: MemoryRepositoryInput = {}) {
  return createMemoryRepository({
    parts: [...Object.values(parts), gpuPart('nvidia-rtx-5070-ti'), gpuPart('nvidia-rtx-5070'), ...(extra.parts ?? [])],
    profiles: [base, ...(extra.profiles ?? [])],
    matrices: extra.matrices ?? [],
  });
}
