#!/usr/bin/env ts-node --transpile-only
/**
 * Release notes (Markdown) from the mainline history since the previous tag.
 *
 * Notes are written per MR/PR, under a `## Release notes` heading in its description; the merge commit carries the
 * description (both GitLab's merge commit template and GitHub's merge message setting include it). They're printed
 * under `## Changes`, except items starting with a prefix such as `(breaking)`, `(feat)` or `(fix)`, which go under their
 * own sections above it, and `(internal)` ones, which are left out (see CATEGORIES). Merges without notes are listed by
 * MR/PR title, and commits made directly on the mainline by subject, under `## Other Commits`. Commits inside a merge
 * are not read, except when it has no notes and its branch had MRs/PRs merged into it. If the merge is an MR/PR itself,
 * those are added to its title; if not (a long-lived branch), it is replaced by the changes made on that branch (its
 * MRs/PRs and direct commits, not merges of master into it).
 *
 * `docs/releases/<version>.md` is the source of truth for a release: `collect` drafts it, a person (or the
 * release-notes skill) edits it, and it's committed with the version bump. CI publishes it verbatim as the GitHub
 * release body. Majors and minors must have one; a patch without one gets the generated notes as its body.
 *
 *   yarn release-notes [--from <ref>] [--to <ref>]                print the generated notes
 *   yarn release-notes collect <version> [--from <ref>] [--force]
 *   yarn release-notes body <version>                             print the release body
 *   yarn release-notes check <version>                            fail on a missing or stale file
 *
 * `--from` defaults to the previous tag (all history without one), `--to` to HEAD. `collect` won't overwrite an
 * existing file without `--force`. `check` fails when the file is required and missing, or when a change landed after
 * the file was last committed (other than the merge that brought it in, and version bumps).
 * The pure logic is exported for tests; the rest glues it to git.
 */
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

export interface Change {
  /** Subject of the first-parent commit (a merge commit, or a direct commit). */
  subject: string;
  isMerge: boolean;
  /** Body of the first-parent commit (the message after the subject). */
  body?: string;
}

/** Commits that are release plumbing, not changes. */
const IGNORED_SUBJECT = /^bump( version| to\b)/i;

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
/** Attribution footers AI tools append to MR/PR descriptions ("🤖 Generated with [Claude Code](…)"). */
const TOOL_FOOTER = /^[^\w\n]*Generated with \[[^\]\n]+\]\([^)\n]+\)\s*$/gm;

/**
 * The `Release notes` section (any heading level, any case) of a commit body: everything up to the next heading of the
 * same or a higher level, outside fenced code. HTML comments and tool footers are dropped. Undefined if absent or empty.
 */
export function extractReleaseNotes(body: string): string | undefined {
  let level = 0;
  let inFence = false;
  const out: string[] = [];
  for (const line of body.split("\n")) {
    if (FENCE.test(line)) inFence = !inFence;
    const heading = !inFence && !FENCE.test(line) && line.match(HEADING);
    if (!level) {
      if (heading && /^release notes:?$/i.test(heading[2])) level = heading[1].length;
      continue;
    }
    if (heading && heading[1].length <= level) break;
    out.push(line);
  }
  const notes = out.join("\n").replace(/<!--[\s\S]*?-->/g, "").replace(TOOL_FOOTER, "").trim();
  return notes || undefined;
}

/** A merge's MR/PR title: the first line of its message body (GitLab and GitHub both put it there), else its subject. */
export function mergeTitle(change: Change): string {
  return change.body?.split("\n").find((l) => l.trim())?.trim() ?? change.subject;
}

/** Plain text in markdown: escape `<` and `&` so renderers don't read `<version>` as an HTML tag. */
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** Joins the parts in order, skipping absent or blank ones. */
export function composeNotes(...parts: (string | undefined)[]): string {
  return parts.map((p) => p?.trim()).filter(Boolean).join("\n\n");
}

/**
 * Sections that release-notes items are filed under by prefix, in render order: heading (null: dropped), and accepted
 * prefixes. Items without a prefix are `change`s.
 */
const CATEGORIES = {
  breaking: { heading: "Breaking Changes", prefixes: ["breaking", "break", "breaking-change", "bc"] },
  deprecation: { heading: "Deprecations", prefixes: ["deprecation", "deprecated", "deprecate"] },
  feat: { heading: "Features", prefixes: ["feat", "feature", "new", "added", "add"] },
  fix: { heading: "Fixes", prefixes: ["fix", "fixed", "fixes", "bugfix", "bug"] },
  change: { heading: "Changes", prefixes: ["change", "changed", "remove", "removed"] },
  internal: { heading: null, prefixes: ["internal", "chore", "refactor"] },
} as const;
type Category = keyof typeof CATEGORIES;

const PREFIX_CATEGORY = new Map<string, Category>(
  Object.entries(CATEGORIES).flatMap(([category, { prefixes }]) => prefixes.map((p): [string, Category] => [p, category as Category])),
);

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s/;
/**
 * An optional list marker, then `(<words>)`. The words, lowercased and joined by `-` (`Breaking Change` →
 * `breaking-change`), are looked up in PREFIX_CATEGORY.
 */
const PREFIX = /^((?:[-*+]|\d+[.)])\s+)?\(\s*([a-z]+(?:[\s-]+[a-z]+)*)\s*\)\s*/i;

/**
 * Splits release notes into top-level items (list items, headings, fenced blocks, paragraphs), each with its nested,
 * indented and lazy-continuation lines and trailing blank lines, and files each under its prefix's category (prefix
 * removed, as a list item), or `change` when it has none.
 */
export function categorizeNotes(notes: string): Map<Category, string> {
  const blocks: string[][] = [];
  let inFence = false;
  let prev = "";
  for (const line of notes.split("\n")) {
    const starts = !inFence && /^\S/.test(line) && (!prev.trim() || LIST_ITEM.test(line) || HEADING.test(line) || FENCE.test(line));
    if (starts || !blocks.length) blocks.push([]);
    blocks[blocks.length - 1].push(line);
    if (FENCE.test(line)) inFence = !inFence;
    prev = line;
  }

  const out = new Map<Category, string[]>();
  for (const block of blocks) {
    const m = block[0].match(PREFIX);
    const prefixed = m ? PREFIX_CATEGORY.get(m[2].toLowerCase().replace(/[\s-]+/g, "-")) : undefined;
    if (prefixed) block[0] = (m[1] ?? "- ") + block[0].slice(m[0].length);
    const category = prefixed ?? "change";
    if (!out.has(category)) out.set(category, []);
    out.get(category).push(...(prefixed ? trimBlank(block) : block));
  }
  return new Map([...out].map(([c, lines]) => [c, lines.join("\n").trim()]));
}

const trimBlank = (lines: string[]) => lines.join("\n").trimEnd().split("\n");

/**
 * Each merge's release notes, oldest first, by category (see CATEGORIES; `internal` items are dropped); then
 * `## Other Commits` (merges without notes and direct commits, by title).
 */
export function renderNotes(changes: Change[]): string {
  const sections = new Map(Object.keys(CATEGORIES).map((c): [Category, string[]] => [c as Category, []]));
  const other: string[] = [];
  for (const change of changes) {
    const n = change.isMerge ? extractReleaseNotes(change.body ?? "") : undefined;
    if (n) {
      for (const [category, text] of categorizeNotes(n)) if (text) sections.get(category).push(text);
    } else if (change.isMerge) other.push(mergeTitle(change));
    else if (!IGNORED_SUBJECT.test(change.subject)) other.push(change.subject);
  }
  const unique = [...new Set(other)]; // rebased/cherry-picked commits repeat subjects
  const section = (heading: string, items: string[], sep = "\n\n") => (items.length ? `## ${heading}\n\n${items.join(sep)}` : undefined);
  return composeNotes(
    // Prefixed items are all list items: one tight list. Changes are free-form, so each merge's stays its own block
    ...[...sections].map(([category, items]) => CATEGORIES[category].heading && section(CATEGORIES[category].heading, items, category == "change" ? "\n\n" : "\n")),
    section("Other Commits", unique.length ? [unique.map((e) => `- ${escapeText(e)}`).join("\n")] : []),
  );
}

const git = (args: string[], cwd?: string) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
const lines = (s: string) => (s ? s.split("\n") : []);

interface Commit extends Change {
  hash: string;
  /** The first parent is the branch committed to; the rest are what a merge brought in. */
  parents: string[];
}

/** First-parent history of `tips` that isn't reachable from any of `exclude`. Oldest first. */
function readCommits(tips: string[], exclude: string[], cwd?: string): Commit[] {
  // Records end with RS (0x1e); the body follows US (0x1f)
  return git(["log", "--first-parent", "--reverse", "--pretty=format:%H%x09%P%x09%s%x1f%b%x1e", ...tips, "--not", ...exclude, "--"], cwd)
    .split("\x1e")
    .map((r) => r.replace(/^\n/, ""))
    .filter(Boolean)
    .map((record) => {
      const [head, body = ""] = record.split("\x1f");
      const [hash, parents, ...rest] = head.split("\t");
      const hashes = parents.split(" ").filter(Boolean);
      return { hash, subject: rest.join("\t"), isMerge: hashes.length > 1, body, parents: hashes };
    });
}

/** Whether a merge is of an MR/PR: it has GitLab's or GitHub's default message, or release notes. */
const isMergeRequest = (c: Change) => !!extractReleaseNotes(c.body ?? "") || /^Merge pull request #\d+/.test(c.subject) || /^See merge request \S*!\d+\s*$/m.test(c.body ?? "");

/**
 * The changes a merge stands for: itself, unless it has no release notes and MRs/PRs were merged into its branch. Then an
 * MR/PR is those MRs/PRs and itself, and a merge of a long-lived branch is the changes made on that branch. Recursive.
 * `exclude` is history that is accounted for elsewhere. May repeat commits that several of an octopus merge's branches have.
 */
function expandMerge(merge: Commit, exclude: string[], cwd?: string): Commit[] {
  if (!merge.isMerge || extractReleaseNotes(merge.body ?? "")) return [merge];
  const [base, ...merged] = merge.parents;
  const known = [...exclude, base];
  const changes = readCommits(merged, known, cwd).flatMap((commit) => {
    // Brought in nothing new: a merge of the receiving branch (master) back into this one
    if (commit.isMerge && !readCommits(commit.parents.slice(1), known, cwd).length) return [];
    return expandMerge(commit, known, cwd);
  });
  const mergeRequests = changes.filter((c) => c.isMerge && isMergeRequest(c));
  if (!mergeRequests.length) return [merge];
  return isMergeRequest(merge) ? [...mergeRequests, merge] : changes;
}

/**
 * Reads first-parent history in `from..to` (everything reachable from `to` without `from`), with merges expanded to the
 * changes they stand for (see expandMerge), each commit once. Oldest first.
 */
export function readChanges(from: string | undefined, to = "HEAD", cwd?: string): Change[] {
  const exclude = from ? [from] : [];
  const changes = readCommits([to], exclude, cwd).flatMap((c) => expandMerge(c, exclude, cwd));
  return [...new Map(changes.map((c) => [c.hash, c])).values()];
}

export function generateReleaseNotes(opts: { from?: string; to?: string } = {}): string {
  return renderNotes(readChanges(opts.from, opts.to));
}

export const RELEASES_DIR = path.join(__dirname, "..", "docs", "releases");

export const notesPath = (version: string, dir = RELEASES_DIR) => path.join(dir, `${version}.md`);

/** Majors and minors (X.Y.0) must ship a notes file; patches may. */
export function requiresNotesFile(version: string): boolean {
  return /^\d+\.\d+(\.0)?$/.test(version);
}

/** The draft `collect` writes: a title to finish, then the generated notes. */
export function draftNotes(version: string, generated: string, from?: string): string {
  return composeNotes(
    `# ${version}`,
    `<!-- Add ": <headline>" to the title and highlights here. Below is collected from commits since ${from ?? "the start of history"}; edit freely. -->`,
    generated,
  ) + "\n";
}

/** The previous tag before `to`, never `version`'s own (a re-run release). Undefined when there is none. */
export function previousTag(version?: string, to = "HEAD"): string | undefined {
  try {
    const exclude = version ? ["--exclude", version] : [];
    return execFileSync("git", ["describe", "--tags", "--abbrev=0", ...exclude, to], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

const isAncestor = (a: string, b: string, cwd?: string) => {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", a, b], { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/**
 * Subjects of first-parent changes after `file` was last committed, except version bumps, the merge that brought that
 * commit in, and merges of branches it was built on: changes the notes may be missing. Empty while the file has
 * uncommitted edits (it's being written).
 */
export function changesAfter(file: string, to = "HEAD", cwd?: string): string[] {
  if (git(["status", "--porcelain", "--", file], cwd)) return [];
  const last = git(["log", "-1", "--format=%H", to, "--", file], cwd);
  if (!last) return [];
  return lines(git(["log", "--first-parent", "--format=%P%x09%s", `${last}..${to}`], cwd))
    .map((l) => l.split("\t"))
    .filter(([parents, subject]) => {
      const [mainline, ...merged] = parents.split(" ");
      if (!merged.length) return !IGNORED_SUBJECT.test(subject);
      const broughtNotes = !isAncestor(last, mainline, cwd) && merged.some((p) => isAncestor(last, p, cwd));
      const knownToNotes = merged.every((p) => isAncestor(p, last, cwd));
      return !broughtNotes && !knownToNotes;
    })
    .map(([, subject]) => subject);
}

/** Throws when `version` needs a notes file it lacks, or its file is stale. */
export function checkNotes(version: string, file = notesPath(version)) {
  if (!fs.existsSync(file)) {
    if (requiresNotesFile(version)) throw new Error(`Release ${version} needs ${path.relative(process.cwd(), file)}: run \`yarn release-notes collect ${version}\`, edit it and commit it`);
    return;
  }
  const stale = changesAfter(file);
  if (stale.length) {
    throw new Error(`${path.relative(process.cwd(), file)} predates these changes; add them (\`yarn release-notes collect ${version} --force\` re-drafts it):\n${stale.map((s) => `- ${s}`).join("\n")}`);
  }
}

/** The GitHub release body: the notes file verbatim, or for a patch without one the generated notes. */
export function releaseBody(version: string, file = notesPath(version)): string {
  checkNotes(version, file);
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  return generateReleaseNotes({ from: previousTag(version) }) + "\n";
}

const COMMANDS = ["collect", "body", "check"];

function main(argv: string[]) {
  const command = COMMANDS.includes(argv[0]) ? argv.shift() : undefined;
  const version = command ? argv.shift() : undefined;
  if (command && !version) throw new Error(`${command} needs a version`);

  const opts: { from?: string; to?: string } = {};
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--from" && command !== "body" && command !== "check") opts.from = argv[++i] || undefined;
    else if (argv[i] === "--to" && !command) opts.to = argv[++i];
    else if (argv[i] === "--force" && command === "collect") force = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }

  if (command === "check") return checkNotes(version);
  if (command === "body") return void process.stdout.write(releaseBody(version));
  if (!command) return void process.stdout.write(generateReleaseNotes({ from: opts.from ?? previousTag(), to: opts.to }) + "\n");

  const file = notesPath(version);
  if (fs.existsSync(file) && !force) throw new Error(`${path.relative(process.cwd(), file)} exists; pass --force to overwrite it`);
  const from = opts.from ?? previousTag(version);
  fs.writeFileSync(file, draftNotes(version, generateReleaseNotes({ from }), from));
  console.error(`Wrote ${path.relative(process.cwd(), file)} (from ${from ?? "the start of history"})`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
