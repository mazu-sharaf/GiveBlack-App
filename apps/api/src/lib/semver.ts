/** Compare semver-like app versions (major.minor.patch). Returns -1, 0, or 1. */
export function compareAppVersions(a: string, b: string): number {
  const pa = parseAppVersion(a);
  const pb = parseAppVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

export function isAppVersionOlder(current: string, target: string): boolean {
  return compareAppVersions(current, target) < 0;
}

function parseAppVersion(v: string): [number, number, number] {
  const parts = String(v)
    .trim()
    .split(".")
    .map((p) => parseInt(p.replace(/[^0-9].*$/, ""), 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}
