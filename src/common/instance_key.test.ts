import * as fs from "fs";
import * as path from "path";

import { useTempDir } from "../../test/helpers/fs";
import { instanceKey } from "./instance_key";

describe("instanceKey", () => {
    const tmp = useTempDir();

    it("is created once and the same afterwards", () => {
        const key = instanceKey(tmp.dir, "ha");
        expect(key).toMatch(/^[0-9a-f-]{36}$/);
        expect(instanceKey(tmp.dir, "ha")).toBe(key);
    });

    it("differs per name and per instance", () => {
        const other = path.join(tmp.dir, "other");
        expect(instanceKey(tmp.dir, "ha")).not.toBe(instanceKey(tmp.dir, "ha2"));
        expect(instanceKey(tmp.dir, "ha")).not.toBe(instanceKey(other, "ha"));
    });

    it("is readable by its owner only", () => {
        instanceKey(tmp.dir, "ha");
        const dir = path.join(tmp.dir, "instance_keys");
        expect(fs.statSync(dir).mode & 0o077).toBe(0);
        expect(fs.statSync(path.join(dir, "ha")).mode & 0o077).toBe(0);
        expect(fs.readdirSync(dir)).toEqual(["ha"]);
    });

    it("keeps a name with path characters inside the directory", () => {
        instanceKey(tmp.dir, "../../x/y");
        expect(fs.readdirSync(path.join(tmp.dir, "instance_keys"))).toHaveLength(1);
    });

    // Separate processes (Node strips the types itself), so the first uses really race
    it("agrees across concurrent first uses", async () => {
        const script = `import(${JSON.stringify(path.resolve(__dirname, "instance_key.ts"))}).then(m => console.log(m.instanceKey(${JSON.stringify(tmp.dir)}, "ha")))`;
        const { execFile } = await import("child_process");
        const run = () => new Promise<string>((res, rej) => execFile(process.execPath, ["-e", script], (e, out) => e ? rej(e) : res(out.trim())));
        const keys = await Promise.all(Array.from({ length: 6 }, run));
        expect(new Set(keys).size).toBe(1);
        expect(keys[0]).toBe(instanceKey(tmp.dir, "ha"));
    });
});
