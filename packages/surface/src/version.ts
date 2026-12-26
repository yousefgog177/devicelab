/** Dotted numeric version helpers (`159.0.8154.112`, `1.101.67`, `162.0.1`, `163.0b6`). */

export function parseVersion(v: string): number[] {
  return v.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isNaN(n) ? 0 : n;
  });
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function majorOf(v: string): number {
  return parseVersion(v)[0] ?? 0;
}

export function newestVersion(versions: string[]): string | undefined {
  return [...versions].sort(compareVersions).at(-1);
}
