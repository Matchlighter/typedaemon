import * as os from "os";
import * as path from "path";

import {
  Change,
  checkNotes,
  composeNotes,
  draftNotes,
  extractReleaseNotes,
  mergeTitle,
  renderNotes,
  requiresNotesFile,
} from "../script/release_notes";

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

