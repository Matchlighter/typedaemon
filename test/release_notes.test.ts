import {
  assertNotesPresent,
  Change,
  composeNotes,
  groupChanges,
  parseMergeSubject,
  renderNotes,
  requiresHandWrittenNotes,
  sectionForBranch,
} from "../script/release_notes";

const merge = (subject: string, ...children: string[]): Change => ({ subject, isMerge: true, children });
const direct = (subject: string): Change => ({ subject, isMerge: false, children: [] });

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

describe("composeNotes", () => {
  it("prepends hand-written notes above the generated list", () => {
    expect(composeNotes("# 0.8\n\nHi\n", "### Fixes\n\n- x")).toBe("# 0.8\n\nHi\n\n### Fixes\n\n- x");
  });
  it("returns only the generated list without hand-written notes", () => {
    expect(composeNotes(undefined, "### Fixes\n\n- x")).toBe("### Fixes\n\n- x");
    expect(composeNotes("", "### Fixes\n\n- x")).toBe("### Fixes\n\n- x");
  });
});
