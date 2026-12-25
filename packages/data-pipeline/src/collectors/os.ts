/**
 * OS collector: os parts for the pinned M1 OS versions (research/pins.json assumedM1ProfileSet.os, plans/03 section
 * 1.3).
 *
 * Name, version, build and distribution define the subject (the project chose these builds); they are unlabelled
 * values whose source is that decision. `uaPlatformVersion` is public where the UA-CH spec fixes it (the empty string
 * on Linux, research/specs/value-rules.curated.json); on Windows it depends on the build's UniversalApiContract
 * version, which research does not have, so it stays missing (needs-probe). `arch` comes from the cpu part (plans/03
 * section 1.3) and is not set here.
 *
 * `collectDevHostOs` adds the OS part of the development host (windows-11-26300): identity read on the host and the
 * UA-CH platformVersion its stock browsers report, measured and non-reference. That value is never carried to other
 * builds.
 */
import type { SecondSource } from '../crosscheck.js';
import {
  type MissingValue,
  measuredValue,
  missingValue,
  type NormalisedValue,
  type Origin,
  publicValue,
  type Subject,
  sortNormalised,
  subjectDefinition,
} from '../records.js';
import { sourceIdForCitation } from '../registry.js';
import { type ResearchCitation, type ResearchReview, toRecordSource, toRecordSources } from '../research.js';
import { type CollectedSubject, type CollectorOutput, partIdFor } from './types.js';

export const PINS_FILE = 'research/pins.json';
export const VALUE_RULES_FILE = 'research/specs/value-rules.curated.json';
export const HARVEST_STATUS_FILE = 'research/os/harvest-status.json';

export interface OsCollectorInput {
  pins: { checked?: string; assumedM1ProfileSet?: { os?: string[] } };
  /** research/specs/value-rules.curated.json */
  valueRules?: {
    records?: Record<string, { valueRules?: { algorithm?: string }; sources?: ResearchCitation[] }>;
  };
  /** research/os/harvest-status.json, for the list of probes each OS still needs. */
  harvestStatus?: { records?: { os: string; browser?: string; status?: string }[] };
}

interface ParsedOs {
  name: 'windows' | 'linux';
  version: string;
  build?: string;
  distribution?: 'ubuntu';
}

/** `windows-11-26100` -> windows 11 build 26100; `ubuntu-24.04` -> linux ubuntu 24.04. */
export function parseOsId(id: string): ParsedOs | undefined {
  const win = /^windows-(\d+)-(\d+)$/.exec(id);
  if (win) return { name: 'windows', version: win[1] as string, build: win[2] as string };
  const ubuntu = /^ubuntu-(\d+\.\d+)$/.exec(id);
  if (ubuntu) return { name: 'linux', version: ubuntu[1] as string, distribution: 'ubuntu' };
  return undefined;
}

const PLATFORM_VERSION_RULE = 'UADataValues.platformVersion';

export function collectOs(input: OsCollectorInput): CollectorOutput {
  const out: CollectorOutput = { subjects: [], skipped: [] };
  const generated = input.pins.checked ?? '';
  for (const id of [...(input.pins.assumedM1ProfileSet?.os ?? [])].sort()) {
    const parsed = parseOsId(id);
    if (!parsed) {
      out.skipped.push({ kind: 'os', subjectId: id, status: 'unparsed', note: 'OS id format not recognised' });
      continue;
    }
    out.subjects.push(collectOne(id, parsed, input, generated));
  }
  return out;
}

function collectOne(id: string, os: ParsedOs, input: OsCollectorInput, generated: string): CollectedSubject {
  const subject: Subject = { kind: 'os', id };
  const values: NormalisedValue[] = [];
  const missing: MissingValue[] = [];
  const pinOrigin: Origin = { file: PINS_FILE, key: 'assumedM1ProfileSet.os', field: id };
  const decision = `${PINS_FILE} assumedM1ProfileSet.os "${id}" (assumed M1 profile set, plans/03 section 8)`;
  const define = (path: string, value: string) =>
    values.push(
      subjectDefinition({
        subject,
        path,
        value,
        origin: pinOrigin,
        sourceIds: ['devicelab-pins'],
        decision,
        note: 'subject definition: the pinned OS build chosen for the M1 profile set, not a measured or vendor-stated value',
      }),
    );
  define('name', os.name);
  define('version', os.version);
  if (os.build !== undefined) define('build', os.build);
  if (os.distribution !== undefined) define('distribution', os.distribution);

  // uaPlatformVersion from the UA-CH spec rule.
  const rule = input.valueRules?.records?.[PLATFORM_VERSION_RULE];
  const algorithm = rule?.valueRules?.algorithm ?? '';
  const ruleOrigin: Origin = {
    file: VALUE_RULES_FILE,
    key: `records.${PLATFORM_VERSION_RULE}`,
    field: 'valueRules.algorithm',
  };
  if (os.name === 'linux' && /''\s*for Linux/i.test(algorithm) && rule?.sources !== undefined) {
    const cs = rule.sources;
    values.push(
      publicValue({
        subject,
        path: 'uaPlatformVersion',
        value: '',
        sources: toRecordSources(cs),
        sourceIds: [
          ...new Set(cs.map((c) => sourceIdForCitation(c as Record<string, unknown>)).filter((s) => s !== undefined)),
        ],
        origin: ruleOrigin,
        basis: 'UA-CH spec "get the platform version": the empty string on Linux',
        note: 'applies to browsers that implement User-Agent Client Hints (Chromium family); Firefox exposes no navigator.userAgentData',
      }),
    );
  } else if (os.name === 'windows') {
    missing.push(
      missingValue(
        subject,
        'uaPlatformVersion',
        'needs-probe',
        `the UA-CH spec takes it from the Windows.Foundation.UniversalApiContract version of the build; research records no value for build ${os.build}`,
        ruleOrigin,
        "navigator.userAgentData.getHighEntropyValues(['platformVersion']) on a reference host of this build",
      ),
    );
  }

  const seconds: SecondSource[] = [];
  const harvests = (input.harvestStatus?.records ?? []).filter((r) => r.os === id);
  const pendingHarvests = harvests.filter((r) => r.status === 'needs-probe').map((r) => r.browser ?? 'unknown');
  const meta: Record<string, unknown> = {
    label: `${os.name === 'windows' ? `Windows ${os.version} build ${os.build}` : `Ubuntu ${os.version}`} (generated from research)`,
    subject: { file: PINS_FILE, id },
    reference: false,
    note: 'Generated from research by @devicelab/data-pipeline. Identity values define the pinned OS; arch comes from the cpu part.',
  };
  if (pendingHarvests.length > 0) {
    meta.harvest = {
      file: HARVEST_STATUS_FILE,
      status: 'needs-probe',
      browsers: [...pendingHarvests].sort(),
      note: 'theme, system colours, fonts, voices, keyboard and wheel captures for this OS need the harvest probe on a reference host',
    };
  }
  return {
    kind: 'os',
    subjectId: id,
    partId: partIdFor('os', id),
    normalised: sortNormalised({ values, missing }),
    seconds,
    meta,
    generated,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Dev-host OS (windows-11-26300): identity read on the host, UA-CH platformVersion read from stock browsers there
// ---------------------------------------------------------------------------------------------------------------

export const UA_CH_OBSERVATION_FILE = 'research/gpu-dataset/pilot/ua-ch-dev-host-2026-12-25.json';
export const DEV_HOST_OS_INFO_FILE = 'research/os/probes/dev-win11-local/os-info.json';

/** research/gpu-dataset/pilot/ua-ch-*.json (kind `ua-ch-observation`). */
export interface UaChObservationFile {
  kind: 'ua-ch-observation';
  host: {
    label: string;
    isReference: boolean;
    os: { name: string; version?: string; build?: string; displayVersion?: string };
  };
  date: string;
  method?: string;
  observations: {
    browser: string;
    /** `Edg/159.0.4402.78`, `Chrome/158.0.8127.110`. */
    product: string;
    headless?: boolean;
    values?: { platform?: string; platformVersion?: string };
  }[];
  sources?: ResearchCitation[];
  review?: ResearchReview;
}

/** research/os/probes/<host>/os-info.json (Node os module plus registry CurrentVersion values). */
export interface OsInfoProbe {
  platform?: string;
  /** `os.version()`, e.g. `Windows 11 Pro`. */
  version?: string;
  currentBuild?: string;
  ubr?: number;
  displayVersion?: string;
  productName?: string;
  release?: string;
}

export interface DevHostOsInput {
  uaCh: UaChObservationFile;
  osInfo?: OsInfoProbe;
}

/** `windows-11-26300` from the host's os-info probe; undefined when the probe does not say. */
export function devHostOsId(osInfo: OsInfoProbe | undefined): string | undefined {
  const major = /^Windows (\d+)\b/.exec(osInfo?.version ?? '')?.[1];
  if (osInfo?.platform !== 'win32' || major === undefined || !/^\d+$/.test(osInfo.currentBuild ?? '')) return undefined;
  return `windows-${major}-${osInfo.currentBuild}`;
}

function browserVersionOf(product: string): string | undefined {
  return /\/(\d+(?:\.\d+){0,3})$/.exec(product)?.[1];
}

/**
 * The OS part of the development host. Name, version, build and display name are measured on the host (os-info
 * probe, cross-checked against the UA-CH file's host block). `uaPlatformVersion` is measured when every stock browser
 * observation that has values reports the same string; it holds for this build only and is never carried to others.
 */
export function collectDevHostOs(input: DevHostOsInput): CollectorOutput {
  const { uaCh, osInfo } = input;
  const host = uaCh.host.label;
  const id = devHostOsId(osInfo);
  if (uaCh.host.os.name !== 'windows' || id === undefined || osInfo === undefined) {
    return {
      subjects: [],
      skipped: [
        { kind: 'os', subjectId: host, status: 'needs-probe', note: `no Windows os-info probe for host ${host}` },
      ],
    };
  }
  const subject: Subject = { kind: 'os', id };
  const reference = uaCh.host.isReference;
  const hostWord = reference ? 'reference' : 'NON-REFERENCE';
  const values: NormalisedValue[] = [];
  const missing: MissingValue[] = [];
  const seconds: SecondSource[] = [];
  const osInfoSource = toRecordSources([{ kind: 'probe', run: DEV_HOST_OS_INFO_FILE, host }], { os: id });
  const osInfoIds = ['S8'];
  const measured = (path: string, value: string, field: string, basis: string, note: string) =>
    values.push(
      measuredValue({
        subject,
        path,
        value,
        sources: osInfoSource,
        sourceIds: osInfoIds,
        origin: { file: DEV_HOST_OS_INFO_FILE, key: host, field },
        reference,
        basis,
        validFor: { os: [id] },
        note: `${hostWord} host ${host} (${id}): ${note}`,
      }),
    );
  measured('name', 'windows', 'platform', 'os.platform() on the host', 'os.platform() is win32');
  measured(
    'version',
    /^Windows (\d+)/.exec(osInfo.version ?? '')?.[1] as string,
    'version',
    'os.version() on the host',
    `os.version() reads "${osInfo.version}" (the registry ProductName reads "${osInfo.productName ?? '?'}"; research/notes/R9-notes.md records both)`,
  );
  measured(
    'build',
    osInfo.currentBuild as string,
    'currentBuild',
    'registry CurrentBuild on the host',
    `CurrentBuild ${osInfo.currentBuild}, UBR ${osInfo.ubr ?? '?'}`,
  );
  const hostBuild = uaCh.host.os.build?.split('.')[0];
  if (hostBuild !== undefined) {
    seconds.push({
      subject,
      path: 'build',
      value: hostBuild,
      sources: toRecordSources(uaCh.sources ?? []),
      label: `${UA_CH_OBSERVATION_FILE} host.os.build`,
    });
  }
  if (osInfo.displayVersion !== undefined && osInfo.ubr !== undefined) {
    measured(
      'displayName',
      `Windows ${/^Windows (\d+)/.exec(osInfo.version ?? '')?.[1]} ${osInfo.displayVersion} (build ${osInfo.currentBuild}.${osInfo.ubr})`,
      'displayVersion',
      'os.version(), DisplayVersion, CurrentBuild and UBR on the host',
      'display name composed from os.version(), DisplayVersion, CurrentBuild and UBR',
    );
  }

  // UA-CH platformVersion from the stock-browser observations on this host.
  const observed = uaCh.observations.filter((o) => typeof o.values?.platformVersion === 'string');
  const without = uaCh.observations.filter((o) => typeof o.values?.platformVersion !== 'string');
  const distinct = [...new Set(observed.map((o) => o.values?.platformVersion as string))];
  const uaOrigin: Origin = { file: UA_CH_OBSERVATION_FILE, key: 'observations', field: 'values.platformVersion' };
  if (observed.length === 0) {
    missing.push(
      missingValue(
        subject,
        'uaPlatformVersion',
        'needs-probe',
        `no browser observation in ${UA_CH_OBSERVATION_FILE} carries platformVersion`,
        uaOrigin,
        "navigator.userAgentData.getHighEntropyValues(['platformVersion'])",
      ),
    );
  } else if (distinct.length > 1) {
    missing.push(
      missingValue(
        subject,
        'uaPlatformVersion',
        'needs-decision',
        `browsers on host ${host} disagree: ${observed.map((o) => `${o.browser} ${o.values?.platformVersion}`).join(', ')}`,
        uaOrigin,
      ),
    );
  } else {
    const value = distinct[0] as string;
    const runs = observed.map((o) => {
      const version = browserVersionOf(o.product);
      return { o, version, label: `${o.browser} ${version ?? o.product}` };
    });
    const sources = runs.map((r) =>
      toRecordSource(
        { kind: 'probe', run: UA_CH_OBSERVATION_FILE, host },
        { os: id, browser: r.label, date: uaCh.date },
      ),
    );
    const majors = runs.map((r) => `${r.o.browser}-${r.version?.split('.')[0] ?? '?'}`);
    const headless = observed.every((o) => o.headless === true);
    values.push(
      measuredValue({
        subject,
        path: 'uaPlatformVersion',
        value,
        sources,
        sourceIds: ['S8'],
        origin: uaOrigin,
        ...(uaCh.review === undefined ? {} : { review: uaCh.review }),
        reference,
        basis: `navigator.userAgentData.getHighEntropyValues(['platformVersion']) in ${runs.length} stock browsers on host ${host}`,
        validFor: { os: [id], browsers: majors },
        capture: {
          captureIds: runs.map((r) => `${UA_CH_OBSERVATION_FILE}#${r.o.browser}-${r.version ?? 'unknown'}`),
          browser: runs.map((r) => r.o.browser).join(', '),
          browserVersion: runs.map((r) => r.version ?? r.o.product).join(', '),
          os: id,
          ...(uaCh.host.os.version === undefined
            ? {}
            : { osVersion: `${uaCh.host.os.version}.${osInfo.ubr ?? ''}`.replace(/\.$/, '') }),
          date: uaCh.date,
          reference,
          agreement: `${runs.length} of ${runs.length} browsers with values report "${value}"${without.length > 0 ? `; no values recorded for ${without.map((o) => o.browser).join(', ')}` : ''}`,
        },
        note: `${hostWord} host ${host} (${id}): ${runs.map((r) => r.label).join(' and ')} report platformVersion "${value}"${headless ? ' (headless runs)' : ''}; holds for build ${osInfo.currentBuild} only, not inferred for other builds`,
      }),
    );
    for (const r of runs.slice(1)) {
      seconds.push({
        subject,
        path: 'uaPlatformVersion',
        value: r.o.values?.platformVersion,
        sources: [
          toRecordSource(
            { kind: 'probe', run: UA_CH_OBSERVATION_FILE, host },
            { os: id, browser: r.label, date: uaCh.date },
          ),
        ],
        label: `${r.label} observation (independent browser build, same host)`,
      });
    }
  }

  const meta: Record<string, unknown> = {
    label: `Windows ${/^Windows (\d+)/.exec(osInfo.version ?? '')?.[1]} build ${osInfo.currentBuild} (dev host ${host}, generated from research)`,
    subject: { file: UA_CH_OBSERVATION_FILE, id: host },
    reference,
    note: `Generated from research by @devicelab/data-pipeline from measurements on the ${hostWord.toLowerCase()} development host ${host}; not an M1 build. arch comes from the cpu part.`,
  };
  return {
    subjects: [
      {
        kind: 'os',
        subjectId: id,
        partId: partIdFor('os', id),
        normalised: sortNormalised({ values, missing }),
        seconds,
        meta,
        generated: uaCh.date,
      },
    ],
    skipped: [],
  };
}
