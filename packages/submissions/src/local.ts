/**
 * Local run mode: the capture kit's submit page and the intake API on a loopback address, for trying the whole flow on
 * one machine (cli.js serve --dir <data>).
 *
 *   - binds 127.0.0.1 (or another loopback address) only; a non-loopback host is refused;
 *   - makes a THROWAWAY minisign-format key in memory at start-up (never written anywhere, gone when the process
 *     ends) and signs the build hash of the page files it serves, so the page's upload is a "signed release";
 *     extra builds (for example the kit build of a reference capture) can be signed the same way for tests;
 *   - serves submit.html (also at /), submit.js, kit.js, the consent texts and a generated kit-release.json from
 *     research/gpu-dataset/capture-kit, with COOP/COEP so the page is cross-origin isolated;
 *   - runs the check-capture.mjs consistency checks when the repository's tools/collectors are present;
 *   - runs the 12-month retention job at start-up and daily.
 *
 * This is not the production service: hosting, the real release key and the legal review of the consent text are
 * the owner's (see the package README, TODO-owner).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { consentVersions } from './consent.js';
import { type ConsistencyChecker, loadCheckCaptureChecker } from './ingest.js';
import { ContributorKeyRegistry } from './keys.js';
import { generateTestKeyPair, parsePublicKey, signForTest } from './minisign.js';
import type { RateLimitOptions } from './ratelimit.js';
import { KitReleaseAllowList } from './releases.js';
import { type RetentionResult, scheduleRetention } from './retention.js';
import { createSubmissionServer, listen, type StaticPage } from './server.js';
import { SubmissionStore } from './store.js';
import type { Clock } from './util.js';

export const LOCAL_DEFAULT_PORT = 8788;
export const LOCAL_TRUSTED_COMMENT = 'devicelab capture-kit (LOCAL THROWAWAY TEST KEY, not a release)';

/** The repository root, from this file's place in packages/submissions/{src,dist}. */
export const defaultRepoRoot = (): string => resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const isLoopbackHost = (h: string): boolean =>
  h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);

export interface KitBuild {
  version: string;
  buildSha256: string;
  files: string[];
}

/** The page's build as submit.js computes it: SHA-256 over its KIT_FILES, concatenated in order. */
export function pageBuild(kitDir: string): KitBuild {
  const submitJs = readFileSync(join(kitDir, 'submit.js'), 'utf8');
  const list = /const KIT_FILES = \[([^\]]*)\]/.exec(submitJs)?.[1];
  const files = list ? [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] as string) : [];
  if (!files.length) throw new Error('submit.js: KIT_FILES not found');
  const version = /const KIT_VERSION = '(\d+\.\d+\.\d+)'/.exec(readFileSync(join(kitDir, 'kit.js'), 'utf8'))?.[1];
  if (!version) throw new Error('kit.js: KIT_VERSION not found');
  const buildSha256 = createHash('sha256')
    .update(Buffer.concat(files.map((f) => readFileSync(join(kitDir, f)))))
    .digest('hex');
  return { version, buildSha256, files };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const typeOf = (f: string): string => TYPES[/\.[a-z]+$/.exec(f)?.[0] ?? ''] ?? 'application/octet-stream';

export interface LocalServerOptions {
  dataDir: string;
  port?: number;
  host?: string;
  repoRoot?: string;
  /** Further kit builds to sign with the throwaway key (tests: the kit build of a reference capture). */
  extraBuilds?: readonly { version: string; buildSha256: string }[];
  /** Consistency checker; default check-capture.mjs when present, `false` for none. */
  consistency?: ConsistencyChecker | false;
  rateLimits?: RateLimitOptions;
  maxBodyBytes?: number;
  clock?: Clock;
  /** Run the retention job at start-up and daily (default true). */
  retention?: boolean;
  onRetention?: (r: RetentionResult) => void;
}

export interface LocalServer {
  /** Base URL, e.g. http://127.0.0.1:8788 */
  url: string;
  /** The submit page URL (with ?endpoint= when the page's built-in default does not point here). */
  pageUrl: string;
  host: string;
  port: number;
  store: SubmissionStore;
  keys: ContributorKeyRegistry;
  releases: KitReleaseAllowList;
  build: KitBuild;
  consistencyChecks: boolean;
  close: () => Promise<void>;
}

export async function startLocalServer(opts: LocalServerOptions): Promise<LocalServer> {
  const host = opts.host ?? '127.0.0.1';
  if (!isLoopbackHost(host)) throw new Error(`local mode binds a loopback address only (got "${host}")`);
  const root = resolve(opts.repoRoot ?? defaultRepoRoot());
  const kitDir = join(root, 'research', 'gpu-dataset', 'capture-kit');
  const dataDir = resolve(opts.dataDir);
  mkdirSync(dataDir, { recursive: true });

  const build = pageBuild(kitDir);
  const key = generateTestKeyPair();
  const pageMinisig = signForTest(key, build.buildSha256, `${LOCAL_TRUSTED_COMMENT} ${build.version}`);
  const releases = new KitReleaseAllowList(parsePublicKey(key.publicKeyText), [
    { version: build.version, buildSha256: build.buildSha256, minisig: pageMinisig },
    ...(opts.extraBuilds ?? []).map((b) => ({
      version: b.version,
      buildSha256: b.buildSha256,
      minisig: signForTest(key, b.buildSha256, `${LOCAL_TRUSTED_COMMENT} ${b.version}`),
    })),
  ]);

  const pages = new Map<string, StaticPage>();
  for (const f of build.files) pages.set(`/${f}`, { body: readFileSync(join(kitDir, f)), type: typeOf(f) });
  pages.set('/', pages.get('/submit.html') as StaticPage);
  const consentDir = join(kitDir, 'consent');
  if (existsSync(consentDir))
    for (const f of readdirSync(consentDir).filter((n) => n.endsWith('.md')))
      pages.set(`/consent/${f}`, { body: readFileSync(join(consentDir, f)), type: typeOf(f) });
  pages.set('/kit-release.json', {
    body: Buffer.from(
      `${JSON.stringify({ version: build.version, buildSha256: build.buildSha256, minisig: pageMinisig, note: LOCAL_TRUSTED_COMMENT }, null, 2)}\n`,
    ),
    type: typeOf('.json'),
  });

  const checkerFile = join(root, 'tools', 'collectors', 'gpu-dataset', 'check-capture.mjs');
  const consistency =
    opts.consistency === false
      ? undefined
      : (opts.consistency ?? (existsSync(checkerFile) ? await loadCheckCaptureChecker(root) : undefined));

  const store = new SubmissionStore(dataDir);
  const keys = new ContributorKeyRegistry(dataDir);
  const { server } = createSubmissionServer({
    store,
    releases,
    keys,
    consentTextVersions: consentVersions(),
    pages,
    ...(consistency ? { consistency } : {}),
    ...(opts.rateLimits ? { rateLimits: opts.rateLimits } : {}),
    ...(opts.maxBodyBytes ? { maxBodyBytes: opts.maxBodyBytes } : {}),
    ...(opts.clock ? { clock: opts.clock } : {}),
  });
  const a = await listen(server, opts.port ?? LOCAL_DEFAULT_PORT, host);

  const stopRetention =
    opts.retention === false
      ? () => {}
      : scheduleRetention({
          store,
          ...(opts.clock ? { clock: opts.clock } : {}),
          refresh: () => {
            keys.reload();
            return { excludeContributors: keys.excluded() };
          },
          ...(opts.onRetention ? { onRun: opts.onRetention } : {}),
        });

  const shownHost = host === '::1' ? '[::1]' : host;
  const url = `http://${shownHost}:${a.port}`;
  const defaultEndpoint = `http://127.0.0.1:${LOCAL_DEFAULT_PORT}/v1/submissions`;
  const endpoint = `${url}/v1/submissions`;
  return {
    url,
    pageUrl: endpoint === defaultEndpoint ? `${url}/` : `${url}/?endpoint=${encodeURIComponent(endpoint)}`,
    host,
    port: a.port,
    store,
    keys,
    releases,
    build,
    consistencyChecks: consistency !== undefined,
    close: async () => {
      stopRetention();
      await a.close();
    },
  };
}
