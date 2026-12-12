import {
  assertNotesPresent,
  Change,
  collectReleaseNotes,
  composeNotes,
  extractReleaseNotes,
  parseNextNotes,
  groupChanges,
  parseMergeSubject,
  renderNotes,
  renderReleaseNotes,
  requiresHandWrittenNotes,
  sectionForBranch,
} from "../script/release_notes";

const merge = (subject: string, ...children: string[]): Change => ({ subject, isMerge: true, children });
const direct = (subject: string): Change => ({ subject, isMerge: false, children: [] });
const withBody = (change: Change, body: string): Change => ({ ...change, body });

describe("parseMergeSubject", () => {
  it("parses GitLab merges", () => {
    expect(parseMergeSubject("Merge branch 'feat/x' into 'master'")).toEqual({ branch: "feat/x" });
    expect(parseMergeSubject("Merge branch 'feat/x' into master")).toEqual({ branch: "feat/x" });
  });
  it("parses GitHub PR merges", () => {
    expect(parseMergeSubject("Merge pull request #8 from Matchlighter/claude/foo")).toEqual({ branch: "claude/foo" });
    expect(parseMergeSubject("Merge pull request #1 from Matchlighter/fix-it")).toEqual({ branch: "fix-it" });
  });
  it("treats other merges as branchless", () => {
    expect(parseMergeSubject("Merge td-27s.2: cover domain")).toEqual({});
  });
  it("returns null for non-merges", () => {
    expect(parseMergeSubject("Fix merge bug")).toBeNull();
  });
});

describe("sectionForBranch", () => {
  it("maps prefixes", () => {
    expect(sectionForBranch("feat/a")).toBe("Features");
    expect(sectionForBranch("fix/a")).toBe("Fixes");
    expect(sectionForBranch("docs/a")).toBe("Documentation");
    expect(sectionForBranch("claude/a")).toBe("Other");
    expect(sectionForBranch("td-028")).toBe("Other");
    expect(sectionForBranch(undefined)).toBe("Other");
  });
});

describe("groupChanges / renderNotes", () => {
  it("groups merge children by branch prefix, direct commits under Other, drops bumps", () => {
    const sections = groupChanges([
      merge("Merge branch 'feat/x' into 'master'", "Add x", "Polish x"),
      merge("Merge branch 'fix/y' into 'master'", "Fix y"),
      merge("Merge pull request #8 from Matchlighter/claude/foo", "Do foo"),
      direct("bump version"),
      direct("bump to 0.5.0"),
      direct("Tweak readme"),
      merge("Merge branch 'fix/z' into 'master'", "bump version"),
    ]);
    expect(sections).toEqual({
      Features: ["Add x", "Polish x"],
      Fixes: ["Fix y"],
      Other: ["Do foo", "Tweak readme"],
    });
    expect(renderNotes(sections)).toBe(
      ["### Features", "", "- Add x", "- Polish x", "", "### Fixes", "", "- Fix y", "", "### Other", "", "- Do foo", "- Tweak readme"].join("\n"),
    );
  });

  it("keeps the merge subject for merges with no commits", () => {
    expect(groupChanges([merge("Merge branch 'feat/x' into 'master'")])).toEqual({
      Features: ["Merge branch 'feat/x' into 'master'"],
    });
  });

  it("renders empty input as empty string", () => {
    expect(renderNotes(groupChanges([]))).toBe("");
  });
});

describe("requiresHandWrittenNotes", () => {
  it("is true only for majors", () => {
    for (const v of ["1.0.0", "2.0", "10.0.0"]) expect(requiresHandWrittenNotes(v)).toBe(true);
    for (const v of ["0.8.0", "1.1.0", "1.0.1", "1.0.0b1", "feat-x-abc-20260101"]) expect(requiresHandWrittenNotes(v)).toBe(false);
  });
});

describe("assertNotesPresent", () => {
  it("throws for a major without notes", () => {
    expect(() => assertNotesPresent("1.0.0", undefined)).toThrow(/docs\/releases\/1\.0\.0\.md/);
    expect(() => assertNotesPresent("1.0.0", "  \n")).toThrow();
  });
  it("passes for a major with notes, and for non-majors without", () => {
    expect(() => assertNotesPresent("1.0.0", "# 1.0")).not.toThrow();
    expect(() => assertNotesPresent("0.8.0", undefined)).not.toThrow();
    expect(() => assertNotesPresent("1.0.1", undefined)).not.toThrow();
  });
});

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

  it("returns undefined without the section", () => {
    expect(extractReleaseNotes("Title\n\n## Summary\n- y")).toBeUndefined();
    expect(extractReleaseNotes("")).toBeUndefined();
  });
});

describe("parseNextNotes", () => {
  it("drops the title and comments", () => {
    expect(parseNextNotes("# Next release\n\n<!-- how to -->\n\n- Manual note.\n")).toBe("- Manual note.");
  });
  it("returns undefined when only the title and comments are left", () => {
    expect(parseNextNotes("# Next release\n\n<!--\n  how to\n-->\n")).toBeUndefined();
    expect(parseNextNotes(undefined)).toBeUndefined();
  });
});

describe("collectReleaseNotes / renderReleaseNotes", () => {
  it("collects notes from merge and direct commit bodies, oldest first", () => {
    const notes = collectReleaseNotes([
      withBody(merge("Merge branch 'feat/x' into 'master'", "Add x"), "Add x\n\n## Release notes\n\n- X."),
      merge("Merge branch 'fix/y' into 'master'", "Fix y"),
      withBody(direct("Tweak"), "Tweak\n\n## Release notes\n- Tweaked."),
    ]);
    expect(notes).toEqual(["- X.", "- Tweaked."]);
    expect(renderReleaseNotes(notes)).toBe("## Changes\n\n- X.\n\n- Tweaked.");
  });

  it("renders no notes as empty string", () => {
    expect(renderReleaseNotes([])).toBe("");
  });
});

describe("composeNotes", () => {
  it("joins hand-written notes, collected notes and the generated list, skipping empty parts", () => {
    expect(composeNotes("# 0.9\n", "## Changes\n\n- X.", "### Fixes\n\n- x")).toBe("# 0.9\n\n## Changes\n\n- X.\n\n### Fixes\n\n- x");
    expect(composeNotes(undefined, "", "### Fixes\n\n- x")).toBe("### Fixes\n\n- x");
  });

  it("prepends hand-written notes above the generated list", () => {
    expect(composeNotes("# 0.8\n\nHi\n", "### Fixes\n\n- x")).toBe("# 0.8\n\nHi\n\n### Fixes\n\n- x");
  });
  it("returns only the generated list without hand-written notes", () => {
    expect(composeNotes(undefined, "### Fixes\n\n- x")).toBe("### Fixes\n\n- x");
    expect(composeNotes("", "### Fixes\n\n- x")).toBe("### Fixes\n\n- x");
  });
});
