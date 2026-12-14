/** The image/release version grammar, shared by script/generate_tags.ts and script/hassio.ts. */

export type Channel = "dev" | "beta" | "release";

/** Release-version grammar: `<major>.<minor>[.<patch>][b<n>]`. Anything else is a dev build. */
const RELEASE_VERSION = /^(\d+\.\d+)(?:\.\d+)?(b\d+)?$/;

/** The channel a version publishes to; `majorMinor` only for a (non-beta) release. */
export function parseVersion(version: string): { channel: Channel; majorMinor?: string } {
  const m = version.match(RELEASE_VERSION);
  if (!m) return { channel: "dev" };
  return m[2] ? { channel: "beta" } : { channel: "release", majorMinor: m[1] };
}
