import { compareVersions, parseVersion, releaseTargets } from "../script/version";

describe("parseVersion", () => {
  it("reads releases and betas, with or without a patch", () => {
    expect(parseVersion("1.2.3")).toMatchObject({ channel: "release", majorMinor: "1.2" });
    expect(parseVersion("1.2")).toMatchObject({ channel: "release", majorMinor: "1.2" });
    expect(parseVersion("1.2.3b4")).toMatchObject({ channel: "beta", majorMinor: "1.2" });
    expect(parseVersion("1.2b1")).toMatchObject({ channel: "beta", majorMinor: "1.2" });
  });

  it("treats anything else as dev", () => {
    expect(parseVersion("edge")).toEqual({ channel: "dev" });
    expect(parseVersion("1.2.3-dev")).toEqual({ channel: "dev" });
  });
});

describe("compareVersions", () => {
  it("orders patches, minors and majors numerically", () => {
    const sorted = ["0.10.0", "0.8.10", "1.0", "0.8.2", "0.9"].sort(compareVersions);
    expect(sorted).toEqual(["0.8.2", "0.8.10", "0.9", "0.10.0", "1.0"]);
  });

  it("sorts betas before their release, and treats a missing patch as 0", () => {
    expect(compareVersions("0.9.0b2", "0.9.0")).toBe(-1);
    expect(compareVersions("0.9.0b2", "0.9.0b10")).toBe(-1);
    expect(compareVersions("0.9b1", "0.9.0b1")).toBe(0);
    expect(compareVersions("0.9", "0.9.0")).toBe(0);
    expect(compareVersions("0.8.9", "0.9.0b1")).toBe(-1);
  });

  it("throws on a dev version", () => {
    expect(() => compareVersions("edge", "1.0")).toThrow();
  });
});

describe("releaseTargets", () => {
  it("gives the newest release everything", () => {
    expect(releaseTargets("0.9.0", ["0.8.1", "0.9.0b2"])).toEqual(["beta", "stable", "line"]);
  });

  it("gives a beta newer than everything only beta", () => {
    expect(releaseTargets("0.9.0b1", ["0.8.1"])).toEqual(["beta"]);
  });

  it("keeps beta on the newer beta when an old line is patched", () => {
    expect(releaseTargets("0.8.2", ["0.8.1", "0.9.0b1"])).toEqual(["stable", "line"]);
  });

  it("gives an old line's patch only its line once a newer release shipped", () => {
    expect(releaseTargets("0.8.3", ["0.8.2", "0.9.0b1", "0.9.0"])).toEqual(["line"]);
  });

  it("gives an out-of-order older patch nothing", () => {
    expect(releaseTargets("0.8.2", ["0.8.3", "0.9.0"])).toEqual([]);
  });

  it("ignores non-release tags and the version's own tag (a re-run)", () => {
    expect(releaseTargets("0.9.0", ["v9-rc", "0.9.0"])).toEqual(["beta", "stable", "line"]);
  });

  it("gives a dev version nothing", () => {
    expect(releaseTargets("master-abc-2026", ["0.8.1"])).toEqual([]);
  });
});
