import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import {
  Change,
  changesAfter,
  checkNotes,
  composeNotes,
  draftNotes,
  extractReleaseNotes,
  mergeTitle,
  readChanges,
  renderNotes,
  requiresNotesFile,
} from "../script/release_notes";
import { useTempDir } from "./helpers/fs";

const merge = (subject: string, body = ""): Change => ({ subject, isMerge: true, body });
const direct = (subject: string): Change => ({ subject, isMerge: false, body: "" });

describe("extractReleaseNotes", () => {
  it("returns the Release notes section, up to the next heading of the same level", () => {
    const body = [
      "Title", "", "## Summary", "", "Stuff", "",
      "## Release notes", "", "- Added x.", "", "### Detail", "", "More.", "",
      "## Evidence", "", "Tests",
    ].join("\n");
    expect(extractReleaseNotes(body)).toBe("- Added x.\n\n### Detail\n\nMore.");
  });

  it("runs to the end when it is the last section, and matches any heading level and case", () => {
    expect(extractReleaseNotes("Title\n\n### release Notes\n\n- y\n")).toBe("- y");
  });

  it("ends at a higher-level heading", () => {
    expect(extractReleaseNotes("### Release notes\n- y\n## Other\n- z")).toBe("- y");
  });

  it("ignores headings inside fenced code", () => {
    const body = ["## Release notes", "- y", "```sh", "# not a heading", "```", "## Evidence"].join("\n");
    expect(extractReleaseNotes(body)).toBe("- y\n```sh\n# not a heading\n```");
  });

  it("strips HTML comments, and returns undefined when nothing is left", () => {
    expect(extractReleaseNotes("## Release notes\n<!-- what users see -->\n- y")).toBe("- y");
    expect(extractReleaseNotes("## Release notes\n<!--\n  none\n-->\n\n## Evidence")).toBeUndefined();
  });

  it("strips tool footers", () => {
    const footer = "🤖 Generated with [Claude Code](https://claude.com/claude-code)";
    expect(extractReleaseNotes(`## Release notes\n\n- y\n\n${footer}\n`)).toBe("- y");
    expect(extractReleaseNotes(`## Release notes\n\n${footer}`)).toBeUndefined();
  });

  it("accepts a colon after the heading", () => {
    expect(extractReleaseNotes("## Release Notes:\n- y")).toBe("- y");
  });

  it("returns undefined without the section", () => {
    expect(extractReleaseNotes("Title\n\n## Summary\n- y")).toBeUndefined();
    expect(extractReleaseNotes("")).toBeUndefined();
  });
});

describe("mergeTitle", () => {
  it("is the first line of the body", () => {
    expect(mergeTitle(merge("Merge branch 'fix/x' into 'master'", "\nFix x\n\nSee merge request a/b!1\n"))).toBe("Fix x");
  });
  it("falls back to the subject", () => {
    expect(mergeTitle(merge("Merge td-27s.2: cover domain"))).toBe("Merge td-27s.2: cover domain");
  });
});

describe("renderNotes", () => {
  it("puts merge notes under Changes, and other merges and direct commits under Other Commits", () => {
    expect(
      renderNotes([
        merge("Merge branch 'feat/x' into 'master'", "Add x\n\n## Release notes\n\n- X.\n\n## Checks\n- [x] ok"),
        merge("Merge branch 'fix/y' into 'master'", "Fix y\n\n## Summary\n- internal"),
        direct("bump version"),
        direct("Tweak readme"),
        direct("Tweak readme"),
        merge("Merge pull request #8 from o/feat/z", "Add z\n\n## Release notes\n- Z."),
      ]),
    ).toBe(["## Changes", "", "- X.", "", "- Z.", "", "## Other Commits", "", "- Fix y", "- Tweak readme"].join("\n"));
  });

  it("escapes HTML in titles", () => {
    expect(renderNotes([direct("Add docs/releases/<version>.md & more")])).toBe("## Other Commits\n\n- Add docs/releases/&lt;version>.md &amp; more");
  });

  it("keeps prefixed items from several merges, with nested details, in one tight list", () => {
    expect(
      renderNotes([
        merge("m1", "A\n\n## Release notes\n\n- (feat) Added a\n  - detail a\n"),
        merge("m2", "B\n\n## Release notes\n\n- (feat) Added b\n  - detail b\n"),
      ]),
    ).toBe("## Features\n\n- Added a\n  - detail a\n- Added b\n  - detail b");
  });

  it("groups (breaking)/(feat)/(fix) lines into their own sections, ahead of Changes", () => {
    expect(
      renderNotes([
        merge("m1", "A\n\n## Release notes\n\n- (fix) Fixed a.\n- (FEAT) Added b.\n- Tweaked c.\n\nSome prose.\n"),
        merge("m2", "B\n\n## Release notes\n\n(breaking) Renamed d.\n  Migrate with e.\n- (fix) Fixed f,\n  wrapped.\n"),
      ]),
    ).toBe([
      "## Breaking Changes", "", "- Renamed d.\n  Migrate with e.", "",
      "## Features", "", "- Added b.", "",
      "## Fixes", "", "- Fixed a.", "- Fixed f,\n  wrapped.", "",
      "## Changes", "", "- Tweaked c.\n\nSome prose.",
    ].join("\n"));
  });

  it("keeps a tagged item's nested lines, lazy continuations and code with it", () => {
    const notes = ["- (feat) Added x:", "  - nested", "lazy continuation", "  ```ts", "# code", "  ```", "- Plain."].join("\n");
    expect(renderNotes([merge("m", `## Release notes\n\n${notes}`)])).toBe(
      ["## Features", "", "- Added x:", "  - nested", "lazy continuation", "  ```ts", "# code", "  ```", "", "## Changes", "", "- Plain."].join("\n"),
    );
  });

  it("accepts aliases, any case and spaces inside the parentheses", () => {
    const notes = ["- (Break) a", "- ( feature ) b", "- (FIXED) c", "1. (breaking) d"].join("\n");
    expect(renderNotes([merge("m", `## Release notes\n\n${notes}`)])).toBe(
      ["## Breaking Changes", "", "- a\n1. d", "", "## Features", "", "- b", "", "## Fixes", "", "- c"].join("\n"),
    );
  });

  it("files every alias under its section, in section order, and drops internal items", () => {
    const notes = [
      "- (bugfix) f1", "- (bug) f2", "- (fixes) f3",
      "- (new) a1", "- (added) a2", "- (add) a3",
      "- (deprecated) d1", "- (deprecate) d2", "- (Deprecation) d3",
      "- (Breaking Change) b1", "- (breaking-change) b2", "- (bc) b3",
      "- Plain.", "- (removed) r1", "- (remove) r2", "- (changed) c1",
      "- (internal) i1", "- (chore) i2", "- (refactor) i3",
    ].join("\n");
    expect(renderNotes([merge("m", `## Release notes\n\n${notes}`)])).toBe([
      "## Breaking Changes", "", "- b1\n- b2\n- b3", "",
      "## Deprecations", "", "- d1\n- d2\n- d3", "",
      "## Features", "", "- a1\n- a2\n- a3", "",
      "## Fixes", "", "- f1\n- f2\n- f3", "",
      "## Changes", "", "- Plain.\n- r1\n- r2\n- c1",
    ].join("\n"));
  });

  it("drops a merge whose notes are all internal", () => {
    expect(renderNotes([merge("m", "Title\n\n## Release notes\n\n- (internal) Refactored x.")])).toBe("");
  });

  it("leaves unknown or mid-line prefixes alone", () => {
    expect(renderNotes([merge("m", "## Release notes\n\n- (optional) x\n- y (fix) z")])).toBe("## Changes\n\n- (optional) x\n- y (fix) z");
  });

  it("renders nothing as empty string", () => {
    expect(renderNotes([])).toBe("");
    expect(renderNotes([direct("bump to 0.9.0")])).toBe("");
  });
});

describe("composeNotes", () => {
  it("joins parts, skipping blank ones", () => {
    expect(composeNotes("# A\n", undefined, "", "b")).toBe("# A\n\nb");
  });
});

describe("requiresNotesFile", () => {
  it("is true for majors and minors, false for patches and prereleases", () => {
    for (const v of ["1.0.0", "2.0", "0.8.0", "1.1.0", "10.0.0"]) expect(requiresNotesFile(v)).toBe(true);
    for (const v of ["1.0.1", "0.8.3", "1.0.0b1", "feat-x-abc-20260101"]) expect(requiresNotesFile(v)).toBe(false);
  });
});

describe("checkNotes", () => {
  const missing = path.join(os.tmpdir(), "td-release-notes-missing", "x.md");
  it("throws for a major or minor without a file", () => {
    expect(() => checkNotes("1.0.0", missing)).toThrow(/collect 1\.0\.0/);
    expect(() => checkNotes("0.9.0", missing)).toThrow();
  });
  it("passes for a patch without a file", () => {
    expect(() => checkNotes("0.9.1", missing)).not.toThrow();
  });
});

describe("draftNotes", () => {
  it("puts a title and an editing note above the generated notes", () => {
    expect(draftNotes("0.9.0", "## Changes\n\n- X.", "0.8.0")).toBe(
      "# 0.9.0\n\n<!-- Add \": <headline>\" to the title and highlights here. Below is collected from commits since 0.8.0; edit freely. -->\n\n## Changes\n\n- X.\n",
    );
  });
});

describe("readChanges and changesAfter", () => {
  const repo = useTempDir("td-release-notes-");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd: repo.dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const commit = (subject: string) => git("commit", "--allow-empty", "-m", subject);
  /** Merges `branch` into `into`, as `git merge` would by hand. */
  const mergeBranch = (branch: string, into: string, message = `Merge branch '${branch}' into '${into}'`) => {
    git("switch", "-q", into);
    git("merge", "-q", "--no-ff", "-m", message, branch);
  };
  /** Merges `branch` (created here with one commit unless it exists) into `into`, with GitLab's merge commit message. */
  const mergeMR = (branch: string, into: string, title: string, notes?: string) => {
    if (!git("branch", "--list", branch)) {
      git("switch", "-q", "-c", branch, into);
      commit(`work on ${branch}`);
    }
    const body = [title, notes && `## Release notes\n\n${notes}\n\n## Checks`, "See merge request g/p!1"].filter(Boolean).join("\n\n");
    mergeBranch(branch, into, `Merge branch '${branch}' into '${into}'\n\n${body}`);
  };
  const notes = (from = "start") => renderNotes(readChanges(from, "master", repo.dir));

  beforeEach(() => {
    git("init", "-q", "-b", "master");
    commit("init");
    git("tag", "start");
  });

  it("counts changes merged after the notes, but not a branch the notes were stacked on", () => {
    const file = "notes.md";
    const stale = () => changesAfter(file, "master", repo.dir);
    git("switch", "-q", "-c", "base");
    commit("work on base");
    git("switch", "-q", "-c", "release");
    fs.writeFileSync(path.join(repo.dir, file), "# Notes");
    git("add", file);
    commit("Release");
    mergeMR("base", "master", "Base", "- base");
    mergeMR("release", "master", "Release");
    expect(stale()).toEqual([]);

    mergeMR("late", "master", "Late", "- late");
    expect(stale()).toEqual(["Merge branch 'late' into 'master'"]);
  });

  it("reads the MRs and direct commits of a long-lived branch in place of its merge", () => {
    git("branch", "next");
    mergeMR("a", "master", "A", "- a");
    mergeMR("b", "next", "B", "- b");
    mergeMR("c", "next", "C");
    commit("Tweak on next");
    mergeBranch("next", "master", "Merge branch 'next'");
    mergeMR("d", "master", "D", "- d");
    expect(notes()).toBe("## Changes\n\n- a\n\n- b\n\n- d\n\n## Other Commits\n\n- C\n- Tweak on next");
  });

  it("adds nothing for merges of master into the long-lived branch, or into a branch merged there", () => {
    git("branch", "next");
    mergeMR("a", "master", "A", "- a");
    mergeBranch("master", "next");
    git("switch", "-q", "-c", "b", "next");
    mergeMR("c", "master", "C", "- c");
    mergeBranch("master", "b");
    mergeMR("b", "next", "B");
    mergeMR("d", "master", "D", "- d");
    mergeMR("master", "next", "Sync master", "- sync");
    mergeBranch("next", "master");
    expect(notes()).toBe("## Changes\n\n- a\n\n- c\n\n- d\n\n## Other Commits\n\n- B");
  });

  it("reads long-lived branches merged into long-lived branches", () => {
    git("branch", "next");
    git("branch", "epic");
    mergeMR("a", "epic", "A", "- a");
    mergeBranch("epic", "next");
    mergeBranch("next", "master");
    expect(notes()).toBe("## Changes\n\n- a");
  });

  it("reads a branch whose merges have release notes but not the MR/PR message", () => {
    git("branch", "next");
    git("switch", "-q", "-c", "a", "next");
    commit("work");
    mergeBranch("a", "next", "Add a\n\n## Release notes\n\n- a");
    mergeBranch("next", "master");
    expect(notes()).toBe("## Changes\n\n- a");
  });

  it("keeps a merge with release notes as it is, even when they're all internal", () => {
    git("branch", "release/0.8");
    mergeMR("a", "release/0.8", "A", "- a");
    mergeMR("release/0.8", "master", "Merge release/0.8", "- (internal) Merge release/0.8");
    expect(notes()).toBe("");
  });

  it("keeps an MR without release notes as its title when its branch only has commits, local merges and merges of master", () => {
    git("switch", "-q", "-c", "part", "master");
    commit("part work");
    git("switch", "-q", "-c", "feat", "master");
    commit("wip");
    mergeBranch("part", "feat");
    mergeMR("a", "master", "A", "- a");
    mergeMR("master", "feat", "Sync master");
    mergeMR("feat", "master", "Feature");
    expect(notes()).toBe("## Changes\n\n- a\n\n## Other Commits\n\n- Feature");
  });

  it("adds the MRs merged into the branch of an MR without release notes to its title, without the branch's direct commits", () => {
    git("switch", "-q", "-c", "epic", "master");
    commit("wip");
    mergeMR("a", "epic", "A", "- a");
    mergeMR("b", "epic", "B");
    commit("fix lint");
    mergeMR("epic", "master", "Epic");
    expect(notes()).toBe("## Changes\n\n- a\n\n## Other Commits\n\n- B\n- Epic");
  });

  it("reads an MR once when an octopus merge's branches both have it", () => {
    git("branch", "n1");
    git("branch", "n2");
    mergeMR("a", "n1", "A", "- a");
    mergeBranch("n1", "n2");
    mergeMR("b", "n2", "B", "- b");
    git("switch", "-q", "n1");
    commit("Tweak on n1");
    git("switch", "-q", "master");
    git("merge", "-q", "--no-ff", "-m", "Merge branches 'n1' and 'n2'", "n1", "n2");
    expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(3);
    // The branches' commits interleave by date, so in any order
    expect(notes().split("\n").filter((l) => l.startsWith("- ")).sort()).toEqual(["- Tweak on n1", "- a", "- b"]);
  });

  it("leaves out what `from` already has, when the long-lived branch was released from", () => {
    git("branch", "release/0.8");
    mergeMR("a", "release/0.8", "A", "- a");
    git("tag", "0.8.1");
    mergeMR("b", "release/0.8", "B", "- b");
    mergeBranch("release/0.8", "master");
    expect(notes("0.8.1")).toBe("## Changes\n\n- b");
  });
});
