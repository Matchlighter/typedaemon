import * as fs from "fs";
import * as yaml from "js-yaml";
import * as path from "path";

import { Content, loadStore, renderStore, StoreSpec } from "../script/hassio";

const spec: StoreSpec = {
  repository: { name: "TD", url: "https://example.com/td#hassio" },
  base: { description: "base desc", arch: ["amd64"], image: "img" },
  channels: {
    stable: { name: "TD", slug: "td" },
    beta: { name: "TD (beta)", slug: "td-beta", description: "beta desc" },
    edge: { name: "TD (edge)", slug: "td-edge" },
  },
};
const addonFiles = { "DOCS.md": "docs", "translations/en.yaml": "tr" };
const config = (files: Record<string, Content>, dir: string) => yaml.load(String(files[`${dir}/config.yaml`])) as any;

describe("renderStore", () => {
  it("always writes repository.json", () => {
    const { files, dirs } = renderStore(spec, addonFiles, {});
    expect(JSON.parse(String(files["repository.json"]))).toEqual(spec.repository);
    expect(dirs).toEqual([]);
  });

  it("renders edge with the fixed edge version and no changelog", () => {
    const { files, dirs } = renderStore(spec, addonFiles, { edge: true });
    expect(dirs).toEqual(["td-edge"]);
    expect(config(files, "td-edge")).toEqual({
      description: "base desc", arch: ["amd64"], image: "img", name: "TD (edge)", slug: "td-edge", version: "edge",
    });
    expect(files["td-edge/DOCS.md"]).toBe("docs");
    expect(files["td-edge/translations/en.yaml"]).toBe("tr");
    expect(files["td-edge/CHANGELOG.md"]).toBeUndefined();
  });

  it("renders a stable release into stable and beta, with channel overrides and changelog", () => {
    const { files, dirs } = renderStore(spec, addonFiles, { release: { version: "1.2.3", channels: ["stable", "beta"], notes: "- thing" } });
    expect(dirs).toEqual(["td", "td-beta"]);
    expect(config(files, "td")).toMatchObject({ version: "1.2.3", description: "base desc", slug: "td" });
    expect(config(files, "td-beta")).toMatchObject({ version: "1.2.3", description: "beta desc" });
    expect(files["td/CHANGELOG.md"]).toBe("## 1.2.3\n\n- thing\n");
    expect(files["td-beta/CHANGELOG.md"]).toBe("## 1.2.3\n\n- thing\n");
    expect(files["td-edge/config.yaml"]).toBeUndefined();
  });

  it("renders only the channels given (an old line's patch: stable, not beta)", () => {
    const { dirs } = renderStore(spec, addonFiles, { release: { version: "1.2.4", channels: ["stable"] } });
    expect(dirs).toEqual(["td"]);
  });

  it("refuses a beta in stable, and a dev version", () => {
    expect(() => renderStore(spec, addonFiles, { release: { version: "1.2.3b1", channels: ["stable"] } })).toThrow();
    expect(() => renderStore(spec, addonFiles, { release: { version: "edge", channels: ["beta"] } })).toThrow();
  });

  it("writes a version-only changelog when there are no notes", () => {
    const { files } = renderStore(spec, addonFiles, { release: { version: "1.2.3b1", channels: ["beta"] } });
    expect(files["td-beta/CHANGELOG.md"]).toBe("## 1.2.3b1\n");
  });
});

describe("hassio/ store definition", () => {
  const store = loadStore(path.resolve(__dirname, "../hassio"));

  it("declares exactly the architectures the release workflow builds images for", () => {
    const workflow = yaml.load(fs.readFileSync(path.resolve(__dirname, "../.github/workflows/release.yml"), "utf8")) as any;
    const platforms: string[] = workflow.jobs["build-docker"].strategy.matrix.include.map((e: { platform: string }) => e.platform);
    const haArch: Record<string, string> = { "linux/amd64": "amd64", "linux/arm64": "aarch64" };
    expect([...(store.spec.base.arch as string[])].sort()).toEqual(platforms.map((p) => haArch[p]).sort());
  });

  it("renders every channel", () => {
    const { dirs, files } = renderStore(store.spec, store.addonFiles, { edge: true, release: { version: "1.0.0", channels: ["stable", "beta"] } });
    expect(dirs.sort()).toEqual(["typedaemon", "typedaemon-beta", "typedaemon-edge"]);
    for (const dir of dirs) {
      expect(config(files, dir)).toMatchObject({ slug: dir, ingress_port: 8099 });
      expect(files[`${dir}/DOCS.md`]).toBeTruthy();
      expect(files[`${dir}/icon.png`]).toEqual(fs.readFileSync(path.resolve(__dirname, "../hassio/addon/icon.png")));
    }
  });
});
