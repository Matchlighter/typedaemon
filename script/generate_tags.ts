#!/usr/bin/env ts-node --transpile-only
/**
 * Version, channel and image tags for a release.yml run, written to $GITHUB_OUTPUT.
 *
 *   yarn generate-tags [--package-version <version>] [--package-version-changed true|false]
 *
 * - release event: the tag is the version. `1.2[.3]` is a release (tags: version, beta, latest, stable, 1.2), `1.2[.3]b4`
 *   a beta (version, beta), anything else dev (version).
 * - master push: releases package.json's version when its tag doesn't exist yet (`--package-version-changed true`),
 *   as above; otherwise a dated dev build. Either way also tagged edge and branch-master.
 * - other branches: a dated dev build, tagged branch-<branch>.
 *
 * Reads GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA and GITHUB_OUTPUT. The pure logic is exported for tests.
 */
import * as fs from "fs";
import { Channel, parseVersion } from "./version";

export interface TagInputs {
  event: string;
  ref: string;
  sha: string;
  now: Date;
  /** package.json's version, and whether its tag doesn't exist yet (master then releases it). */
  packageVersion?: string;
  packageVersionChanged?: boolean;
}

export interface TagOutputs {
  version: string;
  channel: Channel;
  image: string;
  tags: string[];
}

const IMAGE = "ghcr.io/matchlighter/typedaemon";

/** Tags a channel adds besides the version's own. A release goes to beta too. */
function channelTags(channel: Channel, majorMinor?: string): string[] {
  if (channel === "beta") return ["beta"];
  if (channel === "release") return ["beta", "latest", "stable", majorMinor!];
  return [];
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
  let version: string;
  const tags: string[] = [];
  if (inputs.event === "release") {
    version = inputs.ref.replace("refs/tags/", "");
    tags.push(version);
  } else {
    const branch = inputs.ref.replace("refs/heads/", "");
    if (branch === "master" && inputs.packageVersionChanged) {
      version = inputs.packageVersion!;
      tags.push(version);
    } else {
      version = `${branch}-${inputs.sha}-${datecode(inputs.now)}`;
    }
    if (branch === "master") tags.push("edge");
    tags.push(dockerTag(`branch-${branch}`));
  }
  const { channel, majorMinor } = parseVersion(version);
  tags.push(...channelTags(channel, majorMinor));
  return { version, channel, image: IMAGE, tags: tags.map((t) => `${IMAGE}:${t}`) };
}

export function githubOutput(out: TagOutputs): string {
  return [
    `version=${out.version}`,
    `channel=${out.channel}`,
    `image=${out.image}`,
    `tags=${out.tags.join(",")}`,
    `tags_json=${JSON.stringify(out.tags)}`,
    "",
  ].join("\n");
}

function main(argv: string[]) {
  const inputs: TagInputs = {
    event: process.env.GITHUB_EVENT_NAME ?? "",
    ref: process.env.GITHUB_REF ?? "arbitrary",
    sha: process.env.GITHUB_SHA ?? "",
    now: new Date(),
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === "--package-version") inputs.packageVersion = value();
    else if (flag === "--package-version-changed") inputs.packageVersionChanged = value() === "true";
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  const file = process.env.GITHUB_OUTPUT;
  if (!file) throw new Error("GITHUB_OUTPUT is not set");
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
