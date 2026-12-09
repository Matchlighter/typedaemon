import { Change, groupChanges, parseMergeSubject, renderNotes, sectionForBranch } from "../script/release_notes";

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
