#!/usr/bin/env ts-node --transpile-only
/**
 * Generates release notes (Markdown) from git history, grouped by merge branch.
 *
 * User-facing notes come from a `## Release notes` section in each mainline commit's body: a merge commit carries its
 * MR/PR description (GitLab's merge commit template includes `%{description}`; GitHub's merge message is the PR body).
 * They're printed under `## Changes`, above the generated list, after any manual notes in `docs/releases/next.md`
 * (read from `--to`; cleared by hand after a release).
 *
 *   ts-node --transpile-only script/release_notes.ts [--from <ref>] [--to <ref>] [--version <x.y.z>] [--check]
 *
 * With no `--from`, the whole history up to `--to` (default HEAD) is used.
 * With `--version`, the hand-written `docs/releases/<version>.md` (if present) is prepended above both.
 * With `--check` (needs `--version`), prints nothing and exits 1 when a major (X.0.0) release has no such file.
 * The pure logic (`parseMergeSubject`, `groupChanges`, `renderNotes`, `extractReleaseNotes`, `collectReleaseNotes`,
 * `renderReleaseNotes`, `composeNotes`, `requiresHandWrittenNotes`)
 * is exported for tests; `generateReleaseNotes` glues it to git.
 */
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

export interface Change {
  /** Subject of the first-parent commit (a merge commit, or a direct commit). */
  subject: string;
  isMerge: boolean;
  /** Subjects of the non-merge commits brought in by a merge. Empty for direct commits. */
  children: string[];
  /** Body of the first-parent commit (the message after the subject). */
  body?: string;
}

export type SectionTitle = "Features" | "Fixes" | "Documentation" | "Other";

export const SECTION_ORDER: SectionTitle[] = ["Features", "Fixes", "Documentation", "Other"];

/** Branch prefixes (before the first `/`) mapped to sections. Anything else lands in Other. */
const PREFIX_SECTIONS: Record<string, SectionTitle> = {
  feat: "Features",
  feature: "Features",
  fix: "Fixes",
  bugfix: "Fixes",
  hotfix: "Fixes",
  docs: "Documentation",
  doc: "Documentation",
};

/** Commits that are release plumbing, not changes. */
const IGNORED_SUBJECT = /^bump( version| to\b)/i;

export interface MergeInfo {
  /** Source branch / PR head ref, e.g. `feat/x` or `claude/foo`. Absent when the subject has no recognisable branch. */
  branch?: string;
}

/**
 * Parses a merge commit subject. Returns null if it's not a merge.
 * Handles GitLab ("Merge branch 'a' into 'b'"), GitHub ("Merge pull request #8 from owner/a"),
 * and free-form manual merges ("Merge td-27s.2: cover domain").
 */
export function parseMergeSubject(subject: string): MergeInfo | null {
  let m = subject.match(/^Merge branch '([^']+)'/);
  if (m) return { branch: m[1] };

  m = subject.match(/^Merge pull request #\d+ from \S+?\/(\S+)/);
  if (m) return { branch: m[1] };

  if (/^Merge\b/.test(subject)) return {};
  return null;
}

export function sectionForBranch(branch?: string): SectionTitle {
  if (!branch) return "Other";
  const prefix = branch.includes("/") ? branch.split("/")[0].toLowerCase() : "";
  return PREFIX_SECTIONS[prefix] ?? "Other";
}

export type Sections = Partial<Record<SectionTitle, string[]>>;

/** Groups changes into sections of entry strings (no bullets). */
export function groupChanges(changes: Change[]): Sections {
  const sections: Sections = {};
  const add = (section: SectionTitle, entry: string) => {
    const list = (sections[section] ??= []);
    if (!list.includes(entry)) list.push(entry); // rebased/cherry-picked commits repeat subjects
  };

  for (const change of changes) {
    if (change.isMerge) {
      const { branch } = parseMergeSubject(change.subject) ?? {};
      const section = sectionForBranch(branch);
      const entries = change.children.filter((s) => !IGNORED_SUBJECT.test(s));
      if (entries.length) {
        entries.forEach((e) => add(section, e));
      } else if (!change.children.length) {
        // Empty/fast-forward-ish merge: keep a trace rather than silently dropping it.
        add(section, change.subject);
      }
      // else: merge contained only ignored commits
    } else if (!IGNORED_SUBJECT.test(change.subject)) {
      add("Other", change.subject);
    }
  }
  return sections;
}

export function renderNotes(sections: Sections): string {
  return SECTION_ORDER.filter((t) => sections[t]?.length)
    .map((t) => `### ${t}\n\n${sections[t].map((e) => `- ${e}`).join("\n")}`)
    .join("\n\n");
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/**
 * The `Release notes` section (any heading level, any case) of a commit body: everything up to the next heading of the
 * same or a higher level, outside fenced code. HTML comments are dropped. Undefined if absent or empty.
 */
export function extractReleaseNotes(body: string): string | undefined {
  let level = 0;
  let inFence = false;
  const out: string[] = [];
  for (const line of body.split("\n")) {
    if (FENCE.test(line)) inFence = !inFence;
    const heading = !inFence && !FENCE.test(line) && line.match(HEADING);
    if (!level) {
      if (heading && /^release notes$/i.test(heading[2])) level = heading[1].length;
      continue;
    }
    if (heading && heading[1].length <= level) break;
    out.push(line);
  }
  return withoutComments(out.join("\n"));
}

/** Text without HTML comments, trimmed; undefined if nothing is left. */
function withoutComments(text: string): string | undefined {
  return text.replace(/<!--[\s\S]*?-->/g, "").trim() || undefined;
}

export const NEXT_NOTES_PATH = "docs/releases/next.md";

/** Manual notes in `next.md`: its content without the leading `# ` title and HTML comments. */
export function parseNextNotes(src: string | undefined): string | undefined {
  return src === undefined ? undefined : withoutComments(src.replace(/^\s*#\s.*\n?/, ""));
}

function readNextNotes(to = "HEAD"): string | undefined {
  try {
    const src = execFileSync("git", ["show", `${to}:${NEXT_NOTES_PATH}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return parseNextNotes(src);
  } catch {
    return undefined; // no next.md at that ref
  }
}

/** Release notes of each change that has some, oldest first. */
export function collectReleaseNotes(changes: Change[]): string[] {
  return changes.map((c) => extractReleaseNotes(c.body ?? "")).filter((n): n is string => !!n);
}

export function renderReleaseNotes(notes: string[]): string {
  return notes.length ? `## Changes\n\n${notes.join("\n\n")}` : "";
}

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
const lines = (s: string) => (s ? s.split("\n") : []);

/** Reads first-parent history in `range` ("" = everything reachable from `to`). Oldest first. */
export function readChanges(from: string | undefined, to = "HEAD"): Change[] {
  const range = from ? `${from}..${to}` : to;
  // Records end with RS (0x1e); the body follows US (0x1f)
  const out = git(["log", "--first-parent", "--reverse", "--pretty=format:%H%x09%P%x09%s%x1f%b%x1e", range])
    .split("\x1e")
    .map((r) => r.replace(/^\n/, ""))
    .filter(Boolean);
  return out.map((record) => {
    const [head, body = ""] = record.split("\x1f");
    const [sha, parents, ...rest] = head.split("\t");
    const subject = rest.join("\t");
    const [first, ...others] = parents.split(" ").filter(Boolean);
    if (!others.length) return { subject, isMerge: false, children: [], body };
    // Commits reachable from the merged-in side but not from the mainline parent.
    const children = lines(git(["log", "--no-merges", "--reverse", "--pretty=format:%s", `${first}..${others.join(" ")}`]));
    return { subject, isMerge: true, children, body };
  });
}

export const RELEASES_DIR = path.join(__dirname, "..", "docs", "releases");

/** Majors (X.0 / X.0.0) must ship hand-written notes; minors may; patches never need them. */
export function requiresHandWrittenNotes(version: string): boolean {
  return /^\d+\.0(\.0)?$/.test(version);
}

/** Joins the parts (hand-written notes, collected release notes, generated list) in order; any may be absent. */
export function composeNotes(...parts: (string | undefined)[]): string {
  return parts.map((p) => p?.trim()).filter(Boolean).join("\n\n");
}

export function readHandWrittenNotes(version: string, dir = RELEASES_DIR): string | undefined {
  const file = path.join(dir, `${version}.md`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
}

/** Throws when `version` requires hand-written notes and `handWritten` is missing/blank. */
export function assertNotesPresent(version: string, handWritten: string | undefined) {
  if (requiresHandWrittenNotes(version) && !handWritten?.trim()) {
    throw new Error(`Release ${version} is a major: add docs/releases/${version}.md before releasing`);
  }
}

/** Release notes (next.md, then collected from commits), then the generated list. */
export function generateReleaseNotes(opts: { from?: string; to?: string } = {}): string {
  const changes = readChanges(opts.from, opts.to);
  const notes = [readNextNotes(opts.to), ...collectReleaseNotes(changes)].filter((n): n is string => !!n);
  return composeNotes(renderReleaseNotes(notes), renderNotes(groupChanges(changes)));
}

function main(argv: string[]) {
  const opts: { from?: string; to?: string } = {};
  let version: string | undefined;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--from") opts.from = argv[++i] || undefined;
    else if (argv[i] === "--to") opts.to = argv[++i];
    else if (argv[i] === "--version") version = argv[++i] || undefined;
    else if (argv[i] === "--check") check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (check && !version) throw new Error("--check requires --version");

  const handWritten = version ? readHandWrittenNotes(version) : undefined;
  if (check) return assertNotesPresent(version, handWritten);
  process.stdout.write(composeNotes(handWritten, generateReleaseNotes(opts)) + "\n");
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
