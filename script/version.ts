/** The image/release version grammar and ordering, shared by script/generate_tags.ts and script/hassio.ts. */

export type Channel = "dev" | "beta" | "release";

/** Release-version grammar: `<major>.<minor>[.<patch>][b<n>]`. Anything else is a dev build. */
const RELEASE_VERSION = /^(\d+)\.(\d+)(?:\.(\d+))?(?:b(\d+))?$/;

export interface ParsedVersion {
  channel: Channel;
  /** `<major>.<minor>`: the release line. Set for betas and releases. */
  majorMinor?: string;
  /** major, minor, patch, beta (a release sorts after its betas). Set for betas and releases. */
  key?: [number, number, number, number];
}

/** The channel a version publishes to, and for betas and releases its line and sort key. */
export function parseVersion(version: string): ParsedVersion {
  const m = version.match(RELEASE_VERSION);
  if (!m) return { channel: "dev" };
  const [, major, minor, patch, beta] = m;
  return {
    channel: beta ? "beta" : "release",
    majorMinor: `${major}.${minor}`,
    key: [+major, +minor, +(patch ?? 0), beta ? +beta : Infinity],
  };
}

/** Orders betas and releases (`1.2b1 < 1.2.0 = 1.2 < 1.2.1`). Throws on a dev version. */
export function compareVersions(a: string, b: string): number {
  const [ka, kb] = [parseVersion(a).key, parseVersion(b).key];
  if (!ka || !kb) throw new Error(`Not a release version: ${ka ? b : a}`);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
  return 0;
}

/**
 * What a version publishes besides itself, given the versions already released (git tags; others are ignored):
 * - `line`: the `<major>.<minor>` image tag, for the newest release of its line
 * - `stable`: the latest/stable image tags, stable add-on, GitHub's latest release and the docs, for the newest release
 * - `beta`: the beta image tag and add-on, for the newest beta or release
 * Older versions (eg a patch to an old line after a newer one shipped) take only what they're newest in.
 */
export type Target = "line" | "stable" | "beta";

export function releaseTargets(version: string, released: string[]): Target[] {
  const { channel, majorMinor } = parseVersion(version);
  if (channel === "dev") return [];
  const others = released.filter((v) => parseVersion(v).channel !== "dev");
  const newestOf = (pool: string[]) => pool.every((v) => compareVersions(version, v) >= 0);
  const releases = others.filter((v) => parseVersion(v).channel === "release");

  const targets: Target[] = [];
  if (newestOf(others)) targets.push("beta");
  if (channel === "release") {
    if (newestOf(releases)) targets.push("stable");
    if (newestOf(releases.filter((v) => parseVersion(v).majorMinor === majorMinor))) targets.push("line");
  }
  return targets;
}
