/**
 * Per-run test PKI for the network lab (plans/11, "custom CAs").
 *
 * Node has no built-in X.509 issuing, so keys are generated with node:crypto (ECDSA P-256) and the
 * certificates are signed by the openssl binary (Git for Windows ships one), spawned with explicit
 * argument arrays inside a private session temp directory. The CA carries critical name constraints
 * so it can only ever vouch for `lab.test` names and loopback addresses, and `issueLeaf` refuses any
 * other name: the lab never mints certificates for real sites. Nothing is installed system-wide;
 * callers pass `caCertPem` to their clients explicitly and call `dispose()` to delete the directory.
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const LAB_DOMAIN = 'lab.test';

export interface LeafCertificate {
  /** DNS names and IP addresses in the subjectAltName, in order. */
  readonly names: readonly string[];
  readonly certPem: string;
  /** Private key, PKCS#8 PEM. Held in memory for in-process lab servers; the file stays in `dir`. */
  readonly keyPem: string;
  /** Certificate of the CA that signed this leaf (the lab CA, or the untrusted second CA). */
  readonly issuerCertPem: string;
}

export interface LeafOptions {
  /** `lab` (default): the run's trusted test CA. `untrusted`: a second lab CA no client is given. */
  readonly issuer?: 'lab' | 'untrusted';
  /** Explicit validity start (expired / not-yet-valid scenarios). Default: now. */
  readonly notBefore?: Date;
  /** Explicit validity end. Default: notBefore + `days`. */
  readonly notAfter?: Date;
  /** Extended key usage: `server` (default, serverAuth) or `client` (clientAuth, for mutual TLS). */
  readonly usage?: 'server' | 'client';
}

export interface LabPki {
  /** Session temp directory holding every key and certificate of this run. */
  readonly dir: string;
  readonly caCertPem: string;
  readonly caCert: X509Certificate;
  issueLeaf(names: readonly string[], options?: LeafOptions): LeafCertificate;
  /** Certificate of the second, untrusted lab CA (same name constraints), created on first use. */
  untrustedCaCertPem(): string;
  /** Deletes the session temp directory. Idempotent. */
  dispose(): void;
}

export interface LabPkiOptions {
  /** Path of the openssl binary. Default: `NETLAB_OPENSSL`, then the Git for Windows copies, then `openssl`. */
  readonly openssl?: string;
  /** Validity in days of the CA and of every leaf. Default 2. */
  readonly days?: number;
}

const OPENSSL_CANDIDATES = [
  'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
];

export function findOpenssl(): string {
  const fromEnv = process.env.NETLAB_OPENSSL;
  if (fromEnv) return fromEnv;
  if (process.platform === 'win32') {
    for (const candidate of OPENSSL_CANDIDATES) if (existsSync(candidate)) return candidate;
  }
  return 'openssl';
}

/** True for names the lab may put in a certificate: `lab.test`, its subdomains (wildcards included) and loopback IPs. */
export function isLabName(name: string): boolean {
  if (isIP(name) === 4) return name.startsWith('127.');
  if (isIP(name) === 6) return name === '::1';
  const lower = name.toLowerCase();
  if (!/^(\*\.)?([a-z0-9-]+\.)*lab\.test$/.test(lower)) return false;
  return lower === LAB_DOMAIN || lower.endsWith(`.${LAB_DOMAIN}`);
}

function sanEntry(name: string): string {
  return isIP(name) ? `IP:${name}` : `DNS:${name}`;
}

function serial(): string {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  return `0x${bytes.toString('hex')}`;
}

/** openssl `-not_before` / `-not_after` format: YYYYMMDDHHMMSSZ in UTC. */
function opensslTime(date: Date): string {
  return `${date.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
}

function writeKey(path: string): string {
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  writeFileSync(path, privateKey, { mode: 0o600 });
  return privateKey;
}

export function createLabPki(options: LabPkiOptions = {}): LabPki {
  const openssl = options.openssl ?? findOpenssl();
  const days = String(options.days ?? 2);
  const dir = mkdtempSync(join(tmpdir(), 'devicelab-netlab-'));
  const runId = randomBytes(4).toString('hex');
  let disposed = false;
  let leafCount = 0;

  const run = (args: string[]): void => {
    try {
      execFileSync(openssl, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
      throw new Error(`netlab: openssl ${args[0]} failed (${openssl}): ${stderr.trim() || String(error)}`);
    }
  };

  try {
    interface Ca {
      readonly key: string;
      readonly pem: string;
      readonly certPem: string;
    }
    const makeCa = (prefix: string, label: string): Ca => {
      const key = join(dir, `${prefix}.key`);
      const cnf = join(dir, `${prefix}.cnf`);
      const pem = join(dir, `${prefix}.pem`);
      writeKey(key);
      writeFileSync(
        cnf,
        [
          '[req]',
          'prompt = no',
          'distinguished_name = dn',
          '[dn]',
          `CN = devicelab netlab ${label} ${runId}`,
          'O = devicelab netlab (test only)',
          '[v3_ca]',
          'basicConstraints = critical, CA:TRUE, pathlen:0',
          'keyUsage = critical, keyCertSign, cRLSign',
          'subjectKeyIdentifier = hash',
          `nameConstraints = critical, permitted;DNS:${LAB_DOMAIN}, permitted;IP:127.0.0.0/255.0.0.0, permitted;IP:0:0:0:0:0:0:0:1/FFFF:FFFF:FFFF:FFFF:FFFF:FFFF:FFFF:FFFF`,
          '',
        ].join('\n'),
      );
      run([
        'req',
        '-x509',
        '-new',
        '-config',
        cnf,
        '-extensions',
        'v3_ca',
        '-key',
        key,
        '-sha256',
        '-days',
        days,
        '-set_serial',
        serial(),
        '-out',
        pem,
      ]);
      return { key, pem, certPem: readFileSync(pem, 'utf8') };
    };
    const labCa = makeCa('ca', 'test CA');
    let untrustedCa: Ca | undefined;
    const getUntrustedCa = (): Ca => {
      if (disposed) throw new Error('netlab: PKI already disposed');
      untrustedCa ??= makeCa('untrusted-ca', 'untrusted test CA');
      return untrustedCa;
    };
    const caCertPem = labCa.certPem;
    const caCert = new X509Certificate(caCertPem);

    const issueLeaf = (names: readonly string[], leafOptions: LeafOptions = {}): LeafCertificate => {
      if (disposed) throw new Error('netlab: PKI already disposed');
      if (names.length === 0) throw new Error('netlab: a leaf certificate needs at least one name');
      for (const name of names) {
        if (!isLabName(name)) {
          throw new Error(`netlab: refusing to issue for "${name}"; only ${LAB_DOMAIN} names and loopback IPs`);
        }
      }
      const ca = leafOptions.issuer === 'untrusted' ? getUntrustedCa() : labCa;
      const validity: string[] = [];
      if (leafOptions.notBefore) validity.push('-not_before', opensslTime(leafOptions.notBefore));
      if (leafOptions.notAfter) validity.push('-not_after', opensslTime(leafOptions.notAfter));
      else validity.push('-days', days);
      const n = ++leafCount;
      const key = join(dir, `leaf${n}.key`);
      const cnf = join(dir, `leaf${n}.cnf`);
      const csr = join(dir, `leaf${n}.csr`);
      const pem = join(dir, `leaf${n}.pem`);
      const keyPem = writeKey(key);
      const cn = names.find((name) => !isIP(name) && !name.startsWith('*')) ?? `leaf${n}.${LAB_DOMAIN}`;
      writeFileSync(
        cnf,
        [
          '[req]',
          'prompt = no',
          'distinguished_name = dn',
          '[dn]',
          `CN = ${cn}`,
          '[v3_leaf]',
          'basicConstraints = critical, CA:FALSE',
          'keyUsage = critical, digitalSignature',
          `extendedKeyUsage = ${leafOptions.usage === 'client' ? 'clientAuth' : 'serverAuth'}`,
          `subjectAltName = ${names.map(sanEntry).join(', ')}`,
          'subjectKeyIdentifier = hash',
          'authorityKeyIdentifier = keyid',
          '',
        ].join('\n'),
      );
      run(['req', '-new', '-config', cnf, '-key', key, '-sha256', '-out', csr]);
      run([
        'x509',
        '-req',
        '-in',
        csr,
        '-CA',
        ca.pem,
        '-CAkey',
        ca.key,
        '-set_serial',
        serial(),
        ...validity,
        '-sha256',
        '-extfile',
        cnf,
        '-extensions',
        'v3_leaf',
        '-out',
        pem,
      ]);
      return { names: [...names], certPem: readFileSync(pem, 'utf8'), keyPem, issuerCertPem: ca.certPem };
    };

    // Best-effort cleanup if the caller forgets dispose() and the process exits normally.
    const removeDir = (): void => rmSync(dir, { recursive: true, force: true });
    process.once('exit', removeDir);

    return {
      dir,
      caCertPem,
      caCert,
      issueLeaf,
      untrustedCaCertPem: () => getUntrustedCa().certPem,
      dispose() {
        if (disposed) return;
        disposed = true;
        process.off('exit', removeDir);
        removeDir();
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
