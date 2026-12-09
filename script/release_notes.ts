#!/usr/bin/env ts-node --transpile-only
/**
 * Generates release notes (Markdown) from git history, grouped by merge branch.
 *
 *   ts-node --transpile-only script/release_notes.ts [--from <ref>] [--to <ref>]
 *
 * With no `--from`, the whole history up to `--to` (default HEAD) is used.
 * The pure logic (`parseMergeSubject`, `groupChanges`, `renderNotes`) is exported for tests;
 * `generateReleaseNotes` glues it to git so callers (e.g. a future docs/releases prepender) can reuse it.
 */
import { execFileSync } from "child_process";

export interface Change {
  /** Subject of the first-parent commit (a merge commit, or a direct commit). */
  subject: string;
  isMerge: boolean;
  /** Subjects of the non-merge commits brought in by a merge. Empty for direct commits. */
  children: string[];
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

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
const lines = (s: string) => (s ? s.split("\n") : []);

/** Reads first-parent history in `range` ("" = everything reachable from `to`). Oldest first. */
export function readChanges(from: string | undefined, to = "HEAD"): Change[] {
  const range = from ? `${from}..${to}` : to;
  const out = lines(git(["log", "--first-parent", "--reverse", "--pretty=format:%H%x09%P%x09%s", range]));
  return out.map((line) => {
    const [sha, parents, ...rest] = line.split("\t");
    const subject = rest.join("\t");
    const [first, ...others] = parents.split(" ").filter(Boolean);
    if (!others.length) return { subject, isMerge: false, children: [] };
    // Commits reachable from the merged-in side but not from the mainline parent.
    const children = lines(git(["log", "--no-merges", "--reverse", "--pretty=format:%s", `${first}..${others.join(" ")}`]));
    return { subject, isMerge: true, children };
  });
}

export function generateReleaseNotes(opts: { from?: string; to?: string } = {}): string {
  return renderNotes(groupChanges(readChanges(opts.from, opts.to)));
}

function main(argv: string[]) {
  const opts: { from?: string; to?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--from") opts.from = argv[++i] || undefined;
    else if (argv[i] === "--to") opts.to = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  process.stdout.write(generateReleaseNotes(opts) + "\n");
}

if (require.main === module) main(process.argv.slice(2));
