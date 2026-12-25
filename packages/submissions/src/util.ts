import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { stableStringify } from '@devicelab/data-pipeline';

export const sha256Hex = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/** SHA-256 of the stable JSON form (sorted keys, no indent). */
export const hashJson = (v: unknown): string => sha256Hex(stableStringify(v, 0));

/** A clock: tests pass a fixed one. Only the date part is ever stored. */
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

/** YYYY-MM-DD (UTC). */
export const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

/** Midnight UTC of a YYYY-MM-DD date. */
export const dateMidnight = (date: string): Date => new Date(`${date}T00:00:00.000Z`);

/** `date` minus `months` calendar months (UTC), as YYYY-MM-DD; day clamped to the month's length. */
export function minusMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - months;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export const randomHex = (bytes: number): string => randomBytes(bytes).toString('hex');
export const randomToken = (): string => randomBytes(32).toString('base64url');

/** Constant-time comparison of two hex digests. */
export function sameDigest(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/**
 * The measured payload hash used for replay detection: the same parts as check-capture.mjs payloadSha256
 * (browserCapture, systemInfo, native, renders), over the sanitised capture.
 */
export function payloadSha256(cap: Record<string, unknown>): string {
  return hashJson({
    browserCapture: cap.browserCapture ?? null,
    systemInfo: cap.systemInfo ?? null,
    native: cap.native ?? null,
    ...(cap.renders ? { renders: cap.renders } : {}),
  });
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
