import { generateTags, githubOutput } from "../script/generate_tags";

const IMAGE = "ghcr.io/matchlighter/typedaemon";
const now = new Date("2026-12-13T10:20:30.456Z");

describe("generateTags", () => {
  describe("on a release event", () => {
    it("publishes a stable tag to the version, beta, latest, stable and major.minor", () => {
      expect(generateTags({ event: "release", ref: "refs/tags/1.2.3", sha: "abc", now })).toEqual({
        version: "1.2.3",
        channel: "release",
        image: IMAGE,
        tags: ["1.2.3", "beta", "latest", "stable", "1.2"].map((t) => `${IMAGE}:${t}`),
        targets: ["beta", "stable", "line"],
      });
    });

    it("publishes an old line's tag only to what it's newest in", () => {
      const out = generateTags({ event: "release", ref: "refs/tags/1.2.4", sha: "abc", now, released: ["1.2.3", "1.3.0"] });
      expect(out.tags).toEqual([`${IMAGE}:1.2.4`, `${IMAGE}:1.2`]);
      expect(out.targets).toEqual(["line"]);
    });

    it("publishes a beta tag to the version and beta", () => {
      const out = generateTags({ event: "release", ref: "refs/tags/1.3.0b2", sha: "abc", now });
      expect(out.channel).toBe("beta");
      expect(out.version).toBe("1.3.0b2");
      expect(out.tags).toEqual([`${IMAGE}:1.3.0b2`, `${IMAGE}:beta`]);
    });

    it("publishes any other tag to the dev channel, under its own name only", () => {
      const out = generateTags({ event: "release", ref: "refs/tags/v1.2-rc", sha: "abc", now });
      expect(out.channel).toBe("dev");
      expect(out.tags).toEqual([`${IMAGE}:v1.2-rc`]);
    });
  });

  describe("on a master push", () => {
    const push = { event: "push", ref: "refs/heads/master", sha: "abc123", now, packageVersion: "1.2.3" };

    it("releases an untagged package version, to edge and branch-master as well", () => {
      expect(generateTags({ ...push, released: ["1.2.2"] })).toEqual({
        version: "1.2.3",
        channel: "release",
        image: IMAGE,
        tags: ["1.2.3", "edge", "branch-master", "beta", "latest", "stable", "1.2"].map((t) => `${IMAGE}:${t}`),
        targets: ["beta", "stable", "line"],
      });
    });

    it("releases an untagged beta to beta", () => {
      const out = generateTags({ ...push, packageVersion: "1.3.0b1", released: ["1.2.3"] });
      expect(out.tags).toEqual(["1.3.0b1", "edge", "branch-master", "beta"].map((t) => `${IMAGE}:${t}`));
    });

    it("otherwise builds a dated dev version, tagged edge and branch-master", () => {
      expect(generateTags({ ...push, released: ["1.2.3"] })).toEqual({
        version: "master-abc123-2026-12-13T10:20:30.456000",
        channel: "dev",
        image: IMAGE,
        tags: [`${IMAGE}:edge`, `${IMAGE}:branch-master`],
        targets: [],
      });
    });
  });

  describe("on a release branch", () => {
    const push = { event: "push", ref: "refs/heads/release/1.2", sha: "abc123", now };

    it("releases an untagged package version of its line, without edge or the targets a newer version holds", () => {
      expect(generateTags({ ...push, packageVersion: "1.2.4", released: ["1.2.3", "1.3.0b1"] })).toEqual({
        version: "1.2.4",
        channel: "release",
        image: IMAGE,
        tags: ["1.2.4", "branch-release-1.2", "latest", "stable", "1.2"].map((t) => `${IMAGE}:${t}`),
        targets: ["stable", "line"],
      });
    });

    it("refuses to release another line's version", () => {
      expect(() => generateTags({ ...push, packageVersion: "1.3.0", released: ["1.2.3"] })).toThrow(/release\/1.2/);
    });

    it("otherwise builds a dated dev version, tagged branch-release-<line>", () => {
      const out = generateTags({ ...push, packageVersion: "1.2.3", released: ["1.2.3"] });
      expect(out.channel).toBe("dev");
      expect(out.tags).toEqual([`${IMAGE}:branch-release-1.2`]);
    });
  });

  describe("on another branch", () => {
    it("builds a dated dev version tagged only branch-<branch>, even with an untagged package version", () => {
      const inputs = { event: "push", ref: "refs/heads/feat/x", sha: "def", now, packageVersion: "1.2.3", released: [] };
      expect(generateTags(inputs)).toEqual({
        version: "feat/x-def-2026-12-13T10:20:30.456000",
        channel: "dev",
        image: IMAGE,
        tags: [`${IMAGE}:branch-feat-x`],
        targets: [],
      });
    });

    it("makes the branch tag a valid Docker tag (no '/', at most 128 chars)", () => {
      const ref = `refs/heads/fix/${"a".repeat(200)}@v2`;
      const [tag] = generateTags({ event: "push", ref, sha: "def", now }).tags;
      const name = tag.slice(`${IMAGE}:`.length);
      expect(name).toMatch(/^branch-fix-a+-v2$|^branch-fix-a+$/);
      expect(name).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/);
    });
  });
});

describe("githubOutput", () => {
  it("writes version, channel, image, the tags comma-separated and as JSON, latest and the add-on channels", () => {
    const out = { version: "1.2.3b1", channel: "beta" as const, image: IMAGE, tags: [`${IMAGE}:1.2.3b1`, `${IMAGE}:beta`], targets: ["beta" as const] };
    expect(githubOutput(out)).toBe(
      [
        "version=1.2.3b1",
        "channel=beta",
        `image=${IMAGE}`,
        `tags=${IMAGE}:1.2.3b1,${IMAGE}:beta`,
        `tags_json=["${IMAGE}:1.2.3b1","${IMAGE}:beta"]`,
        "latest=false",
        "addon_channels=beta",
        "",
      ].join("\n"),
    );
  });
});
