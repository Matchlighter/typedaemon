import fs from "node:fs";
import path from "node:path";

export const RELEASES_DIR = path.resolve(__dirname, "..", "releases");

export interface ReleaseEntry {
    version: string;
    /** First `# ` heading of the file, e.g. `0.8.0: First public release` */
    title: string;
    link: string;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function compareSemverDesc(a: string, b: string) {
    const ma = a.match(SEMVER)!, mb = b.match(SEMVER)!;
    for (let i = 1; i <= 3; i++) {
        const d = Number(mb[i]) - Number(ma[i]);
        if (d) return d;
    }
    // A release sorts above its own prereleases
    if (!ma[4] !== !mb[4]) return ma[4] ? 1 : -1;
    return (mb[4] ?? "").localeCompare(ma[4] ?? "", undefined, { numeric: true });
}

/** Hand-written release notes (`releases/<version>.md`, see script/release_notes.ts), newest first. */
export function listReleases(dir = RELEASES_DIR): ReleaseEntry[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .map((f) => f.replace(/\.md$/, ""))
        .filter((v) => SEMVER.test(v))
        .sort(compareSemverDesc)
        .map((version) => {
            const src = fs.readFileSync(path.join(dir, `${version}.md`), "utf8");
            const title = src.match(/^#\s+(.+)$/m)?.[1].trim() ?? version;
            return { version, title, link: `/releases/${version}` };
        });
}
