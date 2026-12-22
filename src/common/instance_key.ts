import { randomBytes, randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";

/** Keys read or created by this process, by file: each is read from disk once (the websocket backend asks on every entity update) */
const keys = new Map<string, string>();

/**
 * A random secret identifying this TypeDaemon instance (the working directory) across sessions, one per `name`, kept in
 * `<operations_directory>/instance_keys/<name>`. Created on first use: concurrent first uses (also across processes)
 * agree on one key, and the file is readable by its owner only.
 */
export function instanceKey(operations_directory: string, name: string): string {
    const dir = path.join(operations_directory, "instance_keys");
    const file = path.join(dir, encodeURIComponent(name));
    let key = keys.get(file);
    if (key === undefined) keys.set(file, key = readOrCreate(dir, file));
    return key;
}

function readOrCreate(dir: string, file: string): string {
    const read = () => fs.readFileSync(file, "utf8").trim();

    try {
        return read();
    } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
    }

    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Written whole under a temp name, then hard-linked into place: the link is atomic and fails if another got there first,
    // so nobody reads a half-written key and the first one wins
    const tmp = path.join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
    fs.writeFileSync(tmp, randomUUID(), { flag: "wx", mode: 0o600 });
    try {
        fs.linkSync(tmp, file);
    } catch (e: any) {
        if (e.code !== "EEXIST") throw e;
    } finally {
        fs.rmSync(tmp, { force: true });
    }
    return read();
}
