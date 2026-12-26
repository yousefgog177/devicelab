/**
 * Consent, privacy and allow-list handling of a community capture (phase0-plan.md sections 5.1-5.3, schema
 * research/schemas/gpu-dataset-capture.schema.json).
 *
 * Three steps, in this order:
 *
 *   1 {@link findForbidden}   rejects a document that carries a personal or machine identifier anywhere (machine or
 *                             user names, serials, UUIDs, LUIDs, IP addresses, cookies, storage, user paths, e-mail
 *                             addresses, the user-data-dir or remote-debugging switch). A kit that sends these is
 *                             broken or modified, so the upload is refused rather than silently cleaned.
 *   2 {@link checkConsent}    community-opt-in, personalDataCollected false, licence CDLA-Permissive-2.0 and a known
 *                             consent-text version (owner decision 8.1).
 *   3 {@link sanitiseCapture} parses the metadata against a closed allow-list (unknown members are dropped) and rebuilds
 *                             the stored document: random capture id and host label, date-only capture time, OS
 *                             version cut to major.minor, browser name and version only (no user-agent string), no
 *                             launch profile text, server-written privacy, sources and review.
 */
import * as z from 'zod';
import { isRecord } from './util.js';

export const COMMUNITY_LICENCE = 'CDLA-Permissive-2.0';

/** Schema versions the public endpoint accepts. 0.3.0 adds runner-only screenshots (renders), not a page upload. */
export const DEFAULT_ACCEPTED_SCHEMA_VERSIONS = ['0.1.0', '0.2.0', '0.2.1'] as const;

/**
 * metadata.launch.pageOrigin values (schema enum): file://, the loopback COOP/COEP server (serve.mjs), or the hosted
 * submission page on an https: origin that is not a loopback host. Categories only; no URL, host name or port.
 */
export const PAGE_ORIGINS = ['file', 'http-loopback-coop-coep', 'https-hosted'] as const;

export interface Finding {
  path: string;
  reason: string;
}

// Keys compared after lower-casing and removing "-", "_" and spaces.
const FORBIDDEN_KEYS = new Set([
  'machinename',
  'computername',
  'hostname',
  'username',
  'userprofile',
  'homedir',
  'email',
  'emailaddress',
  'ip',
  'ipaddress',
  'remoteaddress',
  'clientip',
  'xforwardedfor',
  'cookie',
  'cookies',
  'localstorage',
  'sessionstorage',
  'indexeddb',
  'history',
  'browsinghistory',
  'serial',
  'serialnumber',
  'uuid',
  'deviceuuid',
  'driveruuid',
  'luid',
  'deviceluid',
  'adapterluid',
  'instancepath',
  'pciinstancepath',
  'userdatadir',
  'commandline',
  'cmdline',
  'timezone',
  'locale',
  'screen',
  'screenwidth',
  'screenheight',
  'screensize',
]);

/**
 * Value patterns refused anywhere in a string value. The allow-list parse drops unknown members, but the measurement
 * payload (browserCapture) and a few text fields are kept as measured, so their strings are scanned too. The patterns
 * are heuristics for what a broken or modified kit would leak; none of them occurs in a capture the kit makes (the
 * tests run them over every pilot and reference capture).
 */
export const FORBIDDEN_VALUES: readonly (readonly [RegExp, string])[] = [
  [/[A-Za-z]:\\(Users|Documents and Settings)\\/i, 'a Windows user path'],
  [/(^|[^A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|*?]/, 'a Windows file path'],
  [/(^|[\s"'(=:])\/(home|Users|root)\/[^/\s]+/, 'a user home path'],
  [/(^|[\s"'(=:])\/(tmp|var|etc|opt|private|mnt|media|Volumes|usr|srv|run)\/[^\s]/, 'a file path'],
  [/(^|[\s"'(=])~[\\/]/, 'a home-relative path'],
  [/\bfile:\/\//i, 'a file: URL'],
  [/(^|[\s"'(=])\\\\[A-Za-z0-9.-]+\\/, 'a UNC path'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/, 'an e-mail address'],
  [/\b(DESKTOP|LAPTOP)-[A-Z0-9]{6,8}\b/, 'a machine name (Windows default name)'],
  [/\bWIN-[A-Z0-9]{8,12}\b/, 'a machine name (Windows Server default name)'],
  [/\b[A-Za-z0-9][A-Za-z0-9-]*\.local\b/, 'a machine name (.local host name)'],
  [/\b[A-Za-z0-9]+(?:'s|\u2019s|s)[- ](?:MacBook|iMac|Mac[- ]mini|Mac[- ]Studio|Mac[- ]Pro)\b/, 'a machine name'],
  [/\b(?:USERNAME|USERPROFILE|COMPUTERNAME|HOSTNAME|LOGNAME|USER|HOME|HOMEPATH)=\S/, 'a user or machine name variable'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, 'a UUID'],
  [/\bluid\b/i, 'a LUID'],
  [/\b0x[0-9a-f]{8}[:_-]0x[0-9a-f]{8}\b/i, 'a LUID'],
  [/\b(?:PCI|USB|ACPI|HID|DISPLAY)\\(?:VEN|VID)_[0-9A-F]{4}/i, 'a device instance path'],
  [/\b(?:serial(?:\s*(?:number|no\.?|#))?|s\/n)\s*[:#=]\s*\S/i, 'a serial number'],
];

const FORBIDDEN_SWITCH = /user-data-dir|remote-debugging/i;

/** Every forbidden key or value in the document (JSON pointer paths). Stops after 20 findings. */
export function findForbidden(doc: unknown): Finding[] {
  const out: Finding[] = [];
  let nodes = 0;
  const walk = (v: unknown, path: string, depth: number): void => {
    if (out.length >= 20) return;
    if (++nodes > 2_000_000 || depth > 64) {
      out.push({ path, reason: 'document too deep or too large to scan' });
      return;
    }
    if (typeof v === 'string') {
      // data: URLs (scene PNGs) are base64 and cannot carry text a person typed; skip the regexes on them.
      if (v.startsWith('data:image/png;base64,')) return;
      for (const [rx, what] of FORBIDDEN_VALUES) if (rx.test(v)) out.push({ path, reason: `value contains ${what}` });
      return;
    }
    if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) walk(x, `${path}/${i}`, depth + 1);
      return;
    }
    if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        const norm = k.toLowerCase().replace(/[-_\s]/g, '');
        if (FORBIDDEN_KEYS.has(norm)) out.push({ path: `${path}/${k}`, reason: `field "${k}" is never collected` });
        else walk(x, `${path}/${k}`, depth + 1);
      }
    }
  };
  walk(doc, '', 0);
  const md = isRecord(doc) && isRecord(doc.metadata) ? doc.metadata : undefined;
  const launch = md && isRecord(md.launch) ? md.launch : undefined;
  if (launch && Array.isArray(launch.switches)) {
    launch.switches.forEach((s, i) => {
      if (typeof s !== 'string') return;
      if (FORBIDDEN_SWITCH.test(s))
        out.push({
          path: `/metadata/launch/switches/${i}`,
          reason: 'user-data-dir and remote-debugging switches are never recorded',
        });
      if (/[A-Za-z]:[\\/]|(^|=)\//.test(s))
        out.push({ path: `/metadata/launch/switches/${i}`, reason: 'switch carries a file path' });
    });
  }
  return out;
}

export type ConsentCode =
  'consent-missing' | 'consent-mode-not-accepted' | 'licence-not-accepted' | 'unknown-consent-text-version';

export interface Consent {
  mode: 'community-opt-in';
  personalDataCollected: false;
  uploaded: true;
  licence: typeof COMMUNITY_LICENCE;
  consentTextVersion: string;
}

export function checkConsent(
  doc: unknown,
  knownConsentTextVersions: ReadonlySet<string>,
): { ok: true; consent: Consent } | { ok: false; code: ConsentCode; reason: string } {
  const c = isRecord(doc) ? doc.consent : undefined;
  if (!isRecord(c)) return { ok: false, code: 'consent-missing', reason: 'the capture carries no consent block' };
  if (c.mode !== 'community-opt-in') {
    return {
      ok: false,
      code: 'consent-mode-not-accepted',
      reason: `consent.mode "${String(c.mode)}": the public endpoint accepts community-opt-in only`,
    };
  }
  if (c.personalDataCollected !== false) {
    return { ok: false, code: 'consent-missing', reason: 'consent.personalDataCollected must be false' };
  }
  if (c.licence !== COMMUNITY_LICENCE) {
    return {
      ok: false,
      code: 'licence-not-accepted',
      reason: `consent.licence must be ${COMMUNITY_LICENCE} (got ${JSON.stringify(c.licence ?? null)})`,
    };
  }
  if (typeof c.consentTextVersion !== 'string' || !knownConsentTextVersions.has(c.consentTextVersion)) {
    return {
      ok: false,
      code: 'unknown-consent-text-version',
      reason: `consent.consentTextVersion ${JSON.stringify(c.consentTextVersion ?? null)} is not a published consent text`,
    };
  }
  return {
    ok: true,
    consent: {
      mode: 'community-opt-in',
      personalDataCollected: false,
      uploaded: true,
      licence: COMMUNITY_LICENCE,
      consentTextVersion: c.consentTextVersion,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Allow-list (z.object drops unknown members; z.looseObject keeps the measurement payload as measured)
// ---------------------------------------------------------------------------------------------------------------

const hex4 = z.string().regex(/^0x[0-9a-f]{4}$/);
const hex8 = z.string().regex(/^0x[0-9a-f]{8}$/);
const shortText = (n: number) => z.string().max(n);
const nullableText = (n: number) => shortText(n).nullable().optional();

const HostGpu = z.object({
  source: z.enum(['native', 'cdp-systeminfo-unprofiled', 'cdp-systeminfo-preflight', 'unavailable']),
  pciVendor: hex4.nullable(),
  pciDevice: hex4.nullable(),
  subSysId: hex8.nullable().optional(),
  revision: z.number().int().nullable().optional(),
  driverVendor: nullableText(64),
  driverVersion: nullableText(64),
  name: nullableText(128),
  d3d11FeatureLevel: z
    .string()
    .regex(/^\d+\.\d+$/)
    .nullable()
    .optional(),
  adapters: z
    .array(
      z.object({
        pciVendor: hex4.nullable().optional(),
        pciDevice: hex4.nullable().optional(),
        subSysId: hex8.nullable().optional(),
        revision: z.number().int().nullable().optional(),
        name: nullableText(128),
        d3d11FeatureLevel: z
          .string()
          .regex(/^\d+\.\d+$/)
          .nullable()
          .optional(),
      }),
    )
    .max(16)
    .optional(),
});

const Metadata = z.object({
  capturedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  host: z.object({
    label: shortText(200),
    isReference: z.boolean(),
    os: z.object({
      name: z.enum(['windows', 'linux', 'macos', 'chromeos', 'android', 'unknown']),
      version: shortText(40),
      arch: shortText(16).optional(),
    }),
    gpu: HostGpu.optional(),
  }),
  browser: z.object({
    name: z.enum(['chrome', 'edge', 'brave', 'chromium', 'firefox', 'safari', 'other']),
    version: z.string().regex(/^\d+(\.\d+){0,3}$/, 'browser version is digits and dots'),
  }),
  launch: z.object({
    headless: z.boolean(),
    switches: z.array(shortText(200)).max(64),
    // A category only: the hosted page sends 'https-hosted', never its URL or host name (anything else is refused).
    pageOrigin: z.enum(PAGE_ORIGINS).optional(),
  }),
  gpu: z.object({
    pciVendor: hex4.nullable(),
    pciDevice: hex4.nullable(),
    subSysId: hex8.nullable().optional(),
    revision: z.number().int().nullable().optional(),
    driverVendor: nullableText(64),
    driverVersion: shortText(64).nullable(),
  }),
  backend: z.object({
    angle: z.enum(['d3d11', 'd3d11on12', 'd3d9', 'vulkan', 'gl', 'gles', 'metal', 'swiftshader', 'unknown']),
    webgpu: z.enum(['d3d12', 'vulkan', 'metal', 'd3d11', 'opengles', 'swiftshader', 'unknown']),
    glImplementationParts: nullableText(200),
    skiaBackendType: nullableText(64),
  }),
});

const Kit = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  buildSha256: z.string().regex(/^[0-9a-f]{64}$/),
  files: z.array(shortText(200)).max(50).optional(),
  signed: z.boolean(),
  signature: shortText(4000).optional(),
});

const BrowserCapture = z.looseObject({
  kitVersion: z.string(),
  layers: z.looseObject({ A: z.looseObject({}) }),
  timingsMs: z.record(z.string(), z.unknown()),
  totalMs: z.number(),
  errors: z.record(z.string(), z.unknown()),
});

const SystemInfo = z.object({
  devices: z
    .array(
      z.object({
        vendorId: z.number().int(),
        deviceId: z.number().int(),
        subSysId: z.number().int().optional(),
        revision: z.number().int().optional(),
        vendorString: shortText(200).optional(),
        deviceString: shortText(200).optional(),
        driverVendor: shortText(200).optional(),
        driverVersion: shortText(64).optional(),
      }),
    )
    .max(16)
    .optional(),
  featureStatus: z.record(z.string(), z.string()).nullable().optional(),
  driverBugWorkarounds: z.array(shortText(200)).max(500).optional(),
  auxAttributes: z.record(z.string(), z.unknown()).optional(),
  videoDecoding: z.array(z.unknown()).nullable().optional(),
  videoEncoding: z.array(z.unknown()).nullable().optional(),
  imageDecoding: z.array(z.unknown()).nullable().optional(),
});

/** Native-helper output: the allow-listed fields of the v0.2.1 collector only (no UUIDs, LUIDs, serials, sources). */
const Native = z.object({
  tools: z
    .object({
      nvidiaSmi: z
        .object({
          name: nullableText(128),
          driverVersion: nullableText(64),
          memoryTotalMiB: z.number().nullable().optional(),
          maxGraphicsClockMHz: z.number().nullable().optional(),
          maxMemoryClockMHz: z.number().nullable().optional(),
          pcieGenMax: z.number().nullable().optional(),
          pcieWidthMax: z.number().nullable().optional(),
          powerLimitW: z.number().nullable().optional(),
        })
        .optional(),
      vulkaninfo: z
        .object({
          instanceVersion: nullableText(32),
          devices: z
            .array(
              z.object({
                apiVersion: nullableText(32),
                driverVersion: nullableText(64),
                vendorID: nullableText(16),
                deviceID: nullableText(16),
                deviceType: nullableText(64),
                deviceName: nullableText(128),
                driverID: nullableText(64),
                driverName: nullableText(64),
                driverInfo: nullableText(128),
                conformanceVersion: nullableText(32),
              }),
            )
            .max(16)
            .optional(),
        })
        .optional(),
      windows: z
        .object({
          display: z
            .array(
              z.object({
                pciVendor: hex4.nullable().optional(),
                pciDevice: hex4.nullable().optional(),
                driverVersion: nullableText(64),
                driverDesc: nullableText(128),
                provider: nullableText(64),
              }),
            )
            .max(16)
            .optional(),
          dxgi: z
            .array(
              z.object({
                index: z.number().int().optional(),
                pciVendor: hex4.nullable().optional(),
                pciDevice: hex4.nullable().optional(),
                subSysId: hex8.nullable().optional(),
                revision: z.number().int().nullable().optional(),
                d3d11FeatureLevel: z
                  .string()
                  .regex(/^\d+\.\d+$/)
                  .nullable()
                  .optional(),
                name: nullableText(128),
              }),
            )
            .max(16)
            .optional(),
          version: z.object({ major: z.number().int().optional(), minor: z.number().int().optional() }).optional(),
        })
        .optional(),
    })
    .optional(),
});

/** What the community path keeps of an upload, before the server fills in its own fields. */
const CommunityUpload = z.object({
  schemaVersion: z.string(),
  kit: Kit,
  metadata: Metadata,
  browserCapture: BrowserCapture,
  pageError: shortText(2000).nullable().optional(),
  systemInfo: SystemInfo.nullable().optional(),
  native: Native.nullable().optional(),
});
export type CommunityUpload = z.infer<typeof CommunityUpload>;

export function parseUpload(doc: unknown): { ok: true; upload: CommunityUpload } | { ok: false; reasons: string[] } {
  const r = CommunityUpload.safeParse(doc);
  if (r.success) return { ok: true, upload: r.data };
  return { ok: false, reasons: r.error.issues.slice(0, 12).map((i) => `/${i.path.join('/')}: ${i.message}`) };
}

/** Privacy note the server writes into every stored capture (schema `privacy.excluded`). */
export const PRIVACY_EXCLUDED = [
  'IP address, user agent of the uploader and cookies (never read or logged by the ingestion service)',
  'exact time and time zone (date only)',
  'names, e-mail addresses, account ids, machine and user names, file paths',
  'device serials, UUIDs, LUIDs and PCI instance paths',
  'OS build beyond major.minor; user-agent string beyond browser name and version',
  'storage, cookies, history and other origins data; screen size and contents',
  'launch profile text; user-data-dir and debugging switches',
];

export interface SanitiseInput {
  upload: CommunityUpload;
  consent: Consent;
  submissionId: string;
  receivedDate: string;
}

/** Major.minor of a dotted version ("10.0.26300" -> "10.0"). */
export const majorMinor = (v: string): string => v.split('.').slice(0, 2).join('.');

/** The capture as stored: allow-listed members only, plus the fields the server owns. */
export function sanitiseCapture({
  upload,
  consent,
  submissionId,
  receivedDate,
}: SanitiseInput): Record<string, unknown> {
  const md = upload.metadata;
  const idPart = submissionId.replace(/^sub-/, '');
  const cap: Record<string, unknown> = {
    schemaVersion: upload.schemaVersion,
    captureId: `cap-${receivedDate}-community-${idPart}`,
    kit: upload.kit,
    label: { reference: false, note: 'Community submission (consent mode community-opt-in). Not a reference capture.' },
    consent,
    metadata: {
      capturedAt: `${receivedDate}T00:00:00.000Z`,
      host: {
        label: `community-${idPart}`,
        isReference: false,
        os: {
          name: md.host.os.name,
          version: majorMinor(md.host.os.version),
          ...(md.host.os.arch === undefined ? {} : { arch: md.host.os.arch }),
        },
        ...(md.host.gpu === undefined ? {} : { gpu: md.host.gpu }),
      },
      browser: { name: md.browser.name, version: md.browser.version },
      launch: md.launch,
      gpu: md.gpu,
      backend: md.backend,
    },
    browserCapture: upload.browserCapture,
    privacy: { excluded: PRIVACY_EXCLUDED },
    sources: [{ kind: 'probe', run: `community-submission/${submissionId}` }],
    review: 'draft',
  };
  if (upload.pageError !== undefined) cap.pageError = upload.pageError;
  if (upload.systemInfo !== undefined) cap.systemInfo = upload.systemInfo;
  if (upload.native !== undefined) cap.native = upload.native;
  return cap;
}
