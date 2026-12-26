/**
 * Read-only check of the openssl binary the lab PKI signs certificates with (pki.ts). The PKI passes `-not_before` and
 * `-not_after` to `openssl x509` for the expired and not-yet-valid scenarios; those options arrived in OpenSSL 3.4.
 * Only `openssl version` runs.
 */
import { execFile } from 'node:child_process';
import { findOpenssl } from './pki.js';

/** Oldest OpenSSL with `x509 -not_before` / `-not_after`. */
export const OPENSSL_MIN_VERSION = [3, 4] as const;

export interface OpensslCheck {
  status: 'ok' | 'warn' | 'fail';
  summary: string;
  fix?: string;
  /** The binary checked (`NETLAB_OPENSSL`, a Git for Windows copy, or `openssl` on PATH). */
  path: string;
  /** `3.5.6` from `OpenSSL 3.5.6 7 Apr 2026`. */
  version?: string;
  /** The version is at least {@link OPENSSL_MIN_VERSION}. */
  supported: boolean;
}

/** Runs `<openssl> version` and returns stdout; rejects when it cannot run. */
export type OpensslVersionRunner = (openssl: string) => Promise<string>;

const runVersion: OpensslVersionRunner = (openssl) =>
  new Promise((resolve, reject) => {
    execFile(openssl, ['version'], { timeout: 10_000, windowsHide: true, encoding: 'utf8' }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });

/** `OpenSSL 3.5.6 7 Apr 2026 (Library: ...)` -> `[3, 5, 6]`; undefined for another library (LibreSSL). */
export function parseOpensslVersion(text: string): number[] | undefined {
  const m = /^OpenSSL\s+(\d+)\.(\d+)\.(\d+)/m.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

const FIX = 'install OpenSSL 3.4 or later (Git for Windows ships one) and point NETLAB_OPENSSL at it';

/** Checks the openssl binary netlab would use (or `opts.openssl`) against {@link OPENSSL_MIN_VERSION}. */
export async function checkOpenssl(opts: { openssl?: string; run?: OpensslVersionRunner } = {}): Promise<OpensslCheck> {
  const path = opts.openssl ?? findOpenssl();
  let text: string;
  try {
    text = await (opts.run ?? runVersion)(path);
  } catch (e) {
    return {
      status: 'warn',
      summary: `openssl not runnable (${path}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); netlab TLS scenarios need it`,
      fix: FIX,
      path,
      supported: false,
    };
  }
  const v = parseOpensslVersion(text);
  const firstLine = text.trim().split(/\r?\n/)[0] ?? '';
  if (!v) {
    return {
      status: 'warn',
      summary: `${path} is not OpenSSL (${firstLine}); the lab PKI needs OpenSSL ${OPENSSL_MIN_VERSION.join('.')}+`,
      fix: FIX,
      path,
      supported: false,
    };
  }
  const version = v.join('.');
  const [major = 0, minor = 0] = v;
  const supported =
    major > OPENSSL_MIN_VERSION[0] || (major === OPENSSL_MIN_VERSION[0] && minor >= OPENSSL_MIN_VERSION[1]);
  if (!supported) {
    return {
      status: 'warn',
      summary: `OpenSSL ${version} at ${path}: older than ${OPENSSL_MIN_VERSION.join('.')}, so the expired and not-yet-valid certificate scenarios fail`,
      fix: FIX,
      path,
      version,
      supported,
    };
  }
  return { status: 'ok', summary: `OpenSSL ${version} (${path})`, path, version, supported };
}
