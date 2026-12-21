#!/usr/bin/env ts-node --transpile-only
/**
 * Version, channel, image tags and publish targets for a release.yml run, written to $GITHUB_OUTPUT.
 *
 *   yarn generate-tags
 *
 * - release event: the tag is the version.
 * - master or `release/<major>.<minor>` push: releases package.json's version when its tag doesn't exist yet (a release
 *   branch only its own line's versions); otherwise a dated dev build. Master is also tagged edge. Either way also
 *   tagged branch-<branch>.
 * - other branches: a dated dev build, tagged branch-<branch>.
 *
 * `1.2[.3]` is a release, `1.2[.3]b4` a beta, anything else dev. Betas and releases are also tagged by the targets
 * (script/version.ts `releaseTargets`) they're newest in: beta, latest + stable, and 1.2.
 *
 * Reads GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_OUTPUT, package.json and origin's tags. The pure logic is
 * exported for tests.
 */
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { Channel, parseVersion, releaseTargets, Target } from "./version";

export interface TagInputs {
  event: string;
  ref: string;
  sha: string;
  now: Date;
  /** package.json's version: master and release branches release it while it's untagged. */
  packageVersion?: string;
  /** Versions already released: the repository's tags. */
  released?: string[];
}

export interface TagOutputs {
  version: string;
  channel: Channel;
  image: string;
  tags: string[];
  targets: Target[];
}

const IMAGE = "ghcr.io/matchlighter/typedaemon";

/** Branches that release package.json's version; `release/<major>.<minor>` only versions of that line. */
const RELEASE_BRANCH = /^release\/(\d+\.\d+)$/;

/** Image tags for the targets, besides the version's own. */
function targetTags(targets: Target[], majorMinor?: string): string[] {
  const tags: string[] = [];
  if (targets.includes("beta")) tags.push("beta");
  if (targets.includes("stable")) tags.push("latest", "stable");
  if (targets.includes("line")) tags.push(majorMinor!);
  return tags;
}

/** UTC, as Python's naive `datetime.now().isoformat()` gave on the (UTC) runner: microseconds, no zone. */
function datecode(now: Date): string {
  return now.toISOString().replace(/\.(\d{3})Z$/, ".$1000");
}

// Docker tags allow [A-Za-z0-9_.-], at most 128 chars; branch names may contain '/' and more
function dockerTag(name: string): string {
  return name.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 128);
}

export function generateTags(inputs: TagInputs): TagOutputs {
  const released = inputs.released ?? [];
  let version: string;
  const tags: string[] = [];
  if (inputs.event === "release") {
    version = inputs.ref.replace("refs/tags/", "");
    tags.push(version);
  } else {
    const branch = inputs.ref.replace("refs/heads/", "");
    const line = branch.match(RELEASE_BRANCH)?.[1];
    const pkg = inputs.packageVersion;
    if ((branch === "master" || line) && pkg && !released.includes(pkg)) {
      const pkgLine = parseVersion(pkg).majorMinor;
      if (line && pkgLine !== line) throw new Error(`${branch} can only release ${line} versions, not ${pkg}`);
      version = pkg;
      tags.push(version);
    } else {
      version = `${branch}-${inputs.sha}-${datecode(inputs.now)}`;
    }
    if (branch === "master") tags.push("edge");
    tags.push(dockerTag(`branch-${branch}`));
  }
  const { channel, majorMinor } = parseVersion(version);
  const targets = releaseTargets(version, released);
  tags.push(...targetTags(targets, majorMinor));
  return { version, channel, image: IMAGE, tags: tags.map((t) => `${IMAGE}:${t}`), targets };
}

export function githubOutput(out: TagOutputs): string {
  return [
    `version=${out.version}`,
    `channel=${out.channel}`,
    `image=${out.image}`,
    `tags=${out.tags.join(",")}`,
    `tags_json=${JSON.stringify(out.tags)}`,
    // The newest release: GitHub's latest release, and the docs
    `latest=${out.targets.includes("stable")}`,
    // The add-on channels to re-render (script/hassio.ts --channels)
    `addon_channels=${out.targets.filter((t) => t !== "line").join(",")}`,
    "",
  ].join("\n");
}

function remoteTags(): string[] {
  const out = execFileSync("git", ["ls-remote", "--tags", "--refs", "origin"], { encoding: "utf8" });
  return out.split("\n").filter(Boolean).map((l) => l.replace(/^.*\trefs\/tags\//, ""));
}

function main(argv: string[]) {
  if (argv.length) throw new Error(`Unknown argument: ${argv[0]}`);
  const file = process.env.GITHUB_OUTPUT;
  if (!file) throw new Error("GITHUB_OUTPUT is not set");
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
  const inputs: TagInputs = {
    event: process.env.GITHUB_EVENT_NAME ?? "",
    ref: process.env.GITHUB_REF ?? "arbitrary",
    sha: process.env.GITHUB_SHA ?? "",
    now: new Date(),
    packageVersion: pkg.version,
    released: remoteTags(),
  };
  fs.appendFileSync(file, githubOutput(generateTags(inputs)));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
