#!/usr/bin/env ts-node --transpile-only
/**
 * Renders the Home Assistant add-on store (hassio/store.yaml + hassio/addon/) into a directory: in CI, a worktree of
 * the GitHub-only `hassio` branch.
 *
 *   ts-node --transpile-only script/hassio.ts --out <dir> [--edge]
 *     [--release <x.y.z[bN]> --channels <stable,beta> [--notes-file <file>]]
 *
 * `--edge` re-renders the edge add-on (fixed version `edge`). `--release` re-renders `--channels` (the ones that
 * version is newest in: script/version.ts `releaseTargets`) with that version and a CHANGELOG.md from `--notes-file`.
 * Channels not named are left as they are in `<dir>`; the channels that are named get their directories replaced.
 * `renderStore` is pure and exported for tests.
 */
import * as fs from "fs";
import * as yaml from "js-yaml";
import * as path from "path";
import { parseArgs } from "util";
import { parseVersion } from "./version";

export type Channel = "stable" | "beta" | "edge";
type Config = Record<string, unknown>;

export interface StoreSpec {
  /** Written as the store's repository.json. */
  repository: Config;
  /** Shared add-on config.yaml. */
  base: Config;
  /** Per-channel shallow overrides of `base`. Each needs a `slug`, which is also its directory. */
  channels: Record<Channel, Config>;
}

export interface Publish {
  edge?: boolean;
  release?: { version: string; channels: Exclude<Channel, "edge">[]; notes?: string };
}

/** File content: text, or raw bytes for binary add-on files such as icon.png. */
export type Content = string | Buffer;

export interface RenderedStore {
  /** Path (relative to the store root) -> content. */
  files: Record<string, Content>;
  /** Add-on directories rendered: replace them wholesale so files dropped from the template disappear. */
  dirs: string[];
}

const GENERATED_MARKER = "FILES ARE GENERATED DO NOT EDIT";

export function renderStore(spec: StoreSpec, addonFiles: Record<string, Content>, publish: Publish): RenderedStore {
  const files: Record<string, Content> = { "repository.json": JSON.stringify(spec.repository, null, 2) + "\n" };
  const dirs: string[] = [];

  const render = (channel: Channel, version: string, changelog?: string) => {
    const conf: Config = { ...spec.base, ...spec.channels[channel], version };
    const dir = conf.slug;
    if (typeof dir !== "string" || !dir) throw new Error(`Channel ${channel} has no slug`);
    dirs.push(dir);

    files[`${dir}/config.yaml`] = "---\n" + yaml.dump(conf, { lineWidth: -1 });
    for (const [rel, content] of Object.entries(addonFiles)) files[`${dir}/${rel}`] = content;
    files[`${dir}/${GENERATED_MARKER}`] = "Edit hassio/ on master in https://github.com/Matchlighter/typedaemon\n";
    if (changelog !== undefined) files[`${dir}/CHANGELOG.md`] = changelog;
  };

  if (publish.edge) render("edge", "edge");
  if (publish.release) {
    const { version, channels, notes } = publish.release;
    const { channel } = parseVersion(version);
    if (channel === "dev") throw new Error(`Not a release version: ${version}`);
    if (channel === "beta" && channels.includes("stable")) throw new Error(`Beta ${version} can't go to stable`);
    const changelog = notes?.trim() ? `## ${version}\n\n${notes.trim()}\n` : `## ${version}\n`;
    for (const ch of channels) {
      if (ch !== "stable" && ch !== "beta") throw new Error(`Not a release channel: ${ch}`);
      render(ch, version, changelog);
    }
  }
  return { files, dirs };
}

/** Reads `<hassioDir>/store.yaml` and every file under `<hassioDir>/addon/`. */
export function loadStore(hassioDir: string): { spec: StoreSpec; addonFiles: Record<string, Content> } {
  const spec = yaml.load(fs.readFileSync(path.join(hassioDir, "store.yaml"), "utf8")) as StoreSpec;
  const addonDir = path.join(hassioDir, "addon");
  const addonFiles: Record<string, Content> = {};
  for (const entry of fs.readdirSync(addonDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const abs = path.join(entry.parentPath, entry.name);
    // Raw bytes: copied verbatim, so binary files (icon.png) survive
    addonFiles[path.relative(addonDir, abs).split(path.sep).join("/")] = fs.readFileSync(abs);
  }
  return { spec, addonFiles };
}

export function writeStore(outDir: string, { files, dirs }: RenderedStore) {
  for (const dir of dirs) fs.rmSync(path.join(outDir, dir), { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function main(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string" },
      edge: { type: "boolean" },
      release: { type: "string" },
      channels: { type: "string" },
      "notes-file": { type: "string" },
    },
  });
  const { out, edge, release: version, channels, "notes-file": notesFile } = values;
  if (!out) throw new Error("--out is required");
  if ((notesFile || channels) && !version) throw new Error("--notes-file and --channels require --release");
  if (version && !channels) throw new Error("--release requires --channels");

  const publish: Publish = { edge };
  if (version) {
    publish.release = {
      version,
      channels: channels!.split(",").filter(Boolean) as Exclude<Channel, "edge">[],
      notes: notesFile ? fs.readFileSync(notesFile, "utf8") : undefined,
    };
  }

  const { spec, addonFiles } = loadStore(path.resolve(__dirname, "../hassio"));
  writeStore(out, renderStore(spec, addonFiles, publish));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
