import * as fs from "fs";
import * as json5 from "json5";
import * as path from "path";

const root = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const typedoc = json5.parse(fs.readFileSync(path.join(root, "docs/typedoc.json"), "utf8"));

// The documented entry points (typedoc's) are what package consumers may import, with types
describe("package.json exports", () => {
    const entries: string[] = typedoc.entryPoints.map((e: string) => path.basename(e, ".ts"));

    it.each(entries)("exposes the public entry point %s, with types", (entry) => {
        const subpath = entry == "index" ? "." : `./${entry}`;
        expect(pkg.exports[subpath]).toEqual({ types: `./dist/${entry}.d.ts`, default: `./dist/${entry}.js` });
    });

    it("keeps main/types for resolvers without exports support", () => {
        expect(pkg.main).toBe("dist/index.js");
        expect(pkg.types).toBe("dist/index.d.ts");
    });
});
