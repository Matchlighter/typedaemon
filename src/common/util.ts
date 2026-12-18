
import * as babel from "@babel/core";
import * as fs from "fs";
import md5 from "md5";
import * as path from "path";

import { debounce } from "@matchlighter/common_library/limit";

export const __package_dir = path.join(__dirname, '../../');
export const TYPEDAEMON_PATH = path.join(__dirname, '..');
export const TD_DEVELOPER_MODE = process.env['TYPEDAEMON_ENV'] != 'production' && !TYPEDAEMON_PATH.includes("node_modules");

export const TD_MODULES_PATH = TD_DEVELOPER_MODE ? path.join(__package_dir, 'node_modules') : path.join(__package_dir, '..');

const TD_PACKAGE_JSON = require(path.join(__package_dir, "package.json"));

export const TD_VERSION = TD_PACKAGE_JSON.version;
export const TD_IMAGE_VERSION = TD_PACKAGE_JSON.image_version;
export const TD_IMAGE_CHANNEL = TD_PACKAGE_JSON.image_channel;

export const TD_VERSION_PRECISE = `${TD_IMAGE_CHANNEL || "local"}-${TD_IMAGE_VERSION || TD_VERSION}`;

/** Directory where TypeDaemon keeps its internal state for a given working directory */
export const operationsDirectory = (working_directory: string) => path.resolve(working_directory, ".typedaemon");

// Deep ReadOnly
export type DeepReadonly<T> =
    T extends (infer R)[] ? DeepReadonlyArray<R> :
    T extends Function ? T :
    T extends object ? DeepReadonlyObject<T> :
    T;

export interface DeepReadonlyArray<T> extends ReadonlyArray<DeepReadonly<T>> { }

export type DeepReadonlyObject<T> = {
    readonly [P in keyof T]: DeepReadonly<T[P]>;
};

export type TupleToUnion<T extends Readonly<any[]>> = T[number];

/** Transpile host-context TypeScript (config files, local plugins) to CommonJS, with its source map */
export const convertTypescript = (source: string, filename: string) => {
    const BABEL_CONFIG: babel.TransformOptions = {
        targets: {
            esmodules: true,
            node: "current",
        },
        presets: [
            ['@babel/preset-env', { targets: { node: 'current' }, modules: 'auto' }],
            ['@babel/preset-typescript'],
        ],
        // Standard decorators, as in apps and TypeDaemon itself (eg. the plugin SDK's `pluginAnnotationDecorator`)
        plugins: [
            ["@babel/plugin-proposal-decorators", { version: "2023-05" }],
        ],
    }
    const result = babel.transformSync(source, {
        filename,
        sourceMaps: true,
        ...BABEL_CONFIG,
    });
    return { code: result.code, map: result.map }
}

const plainObjectString = Object.toString()

export function pojso(value: any) {
    if (value == null) return true;

    const proto = Object.getPrototypeOf(value)
    if (proto == null) return true;

    const protoConstructor = Object.hasOwnProperty.call(proto, "constructor") && proto.constructor
    return (
        typeof protoConstructor === "function" && protoConstructor.toString() === plainObjectString
    )
}

/** Copy of the plain objects and arrays in `value`; anything else (functions, class instances) is shared */
export function cloneTree<T>(value: T): T {
    if (Array.isArray(value)) return value.map(cloneTree) as T;
    if (value && typeof value == 'object' && pojso(value)) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneTree(v)])) as T;
    }
    return value;
}

/** Whether `String(value)` would just yield the `[object Tag]` fallback (eg class instances without a `toString`) */
export function has_default_to_string(value: object) {
    // Compare results instead of functions so objects from other realms (eg the app sandbox) are handled
    return String(value) === Object.prototype.toString.call(value);
}

export function deep_pojso(value: any) {
    const proto = Object.getPrototypeOf(value)
    if (typeof value == "function") return false;
    if ((typeof value == "object" && !Array.isArray(value)) && proto != null) return false;

    for (let [k, v] of Object.entries(value)) {
        if (typeof v == 'object' && !deep_pojso(v)) return false;
    }

    return true;
}

type SerializerKey = string | symbol | ((v: any) => boolean);

/** Something `findUnserializable` rejected: where it is (eg. `state.fs[0]`) and what it is (eg. `a function (f)`) */
export interface Unserializable {
    path: string;
    what: string;
}

function describeUnserializable(value: any, cycle: boolean): string {
    if (cycle) return "a reference cycle";
    if (typeof value == "function") return `a function (${value.name || "anonymous"})`;
    const ctor = Object.getPrototypeOf(value)?.constructor?.name;
    return ctor ? `a ${ctor} instance` : "an object that isn't plain data";
}

const pathKey = (key: string) => /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;

/**
 * The first part of `value` that isn't plain data (primitives, plain objects, arrays) nor matches one of `serializer_keys`.
 * Cyclic values are rejected (not JSON-serializable) unless `options.cycles` (eg. for `encodeGraph`).
 * `root` names `value` in the returned path.
 */
export function findUnserializable(value: any, serializer_keys: SerializerKey[], options: { cycles?: boolean, root?: string } = {}): Unserializable | undefined {
    // Objects already checked (true) or being checked (false - revisiting one means a cycle)
    const visited = new Map<object, boolean>();

    function has_key(obj: any) {
        for (let k of serializer_keys) {
            if (typeof k == "function") {
                if (k(obj)) return true;
            } else {
                if (obj[k]) return true;
            }
        }
        return false;
    }

    function check(value: any, path: string): Unserializable | undefined {
        if (value === null) return;

        if (typeof value == "object") {
            if (visited.has(value)) {
                return visited.get(value) || options.cycles ? undefined : { path, what: describeUnserializable(value, true) };
            }

            let entries: [string, any][];
            if (Array.isArray(value)) {
                entries = value.map((v, i) => [`[${i}]`, v]);
            } else if (pojso(value)) {
                entries = Object.entries(value).map(([k, v]) => [pathKey(k), v]);
            } else {
                return has_key(value) ? undefined : { path, what: describeUnserializable(value, false) };
            }

            visited.set(value, false);
            for (let [k, v] of entries) {
                const bad = check(v, path || !k.startsWith(".") ? path + k : k.slice(1));
                if (bad) return bad;
            }
            visited.set(value, true);
            return;
        }

        if (typeof value == "function") {
            return has_key(value) ? undefined : { path, what: describeUnserializable(value, false) };
        }

        // Primitive
    }

    return check(value, options.root ?? "");
}

/** Whether `value` is plain data or matches one of `serializer_keys` (see `findUnserializable`) */
export function serializable(value: any, serializer_keys: SerializerKey[], options: { cycles?: boolean } = {}) {
    return !findUnserializable(value, serializer_keys, options);
}

/** Type guard for anything `await`able: an object or function with a `then` method */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (typeof value === 'object' || typeof value === 'function') && value !== null && typeof (value as any).then === 'function';
}

export class PromiseTimedout extends Error { }

export function timeoutPromise<T>(timeout: number, promise: Promise<T>, timeoutAction?: () => void): Promise<T> {
    return new Promise((accept, reject) => {
        const timer = setTimeout(() => {
            if (timeoutAction) {
                // timeoutAction may throw (or reject) to fail the promise with a custom error
                Promise.resolve().then(timeoutAction).then((r) => {
                    accept(r as any)
                }, reject);
            } else {
                reject(new PromiseTimedout());
            }
        }, timeout);

        promise.then((result) => {
            clearTimeout(timer);
            accept(result);
        }, (err) => {
            clearTimeout(timer);
            reject(err);
        })
    })
}

export const watchFile = (file: string, callback: (file: string) => void | Promise<void>, config: { throttle: number } = { throttle: 3000 }) => {
    let md5Previous: string = null;

    const throttled_callback = debounce({ timeToStability: 100, maxTime: config.throttle }, async () => {
        try {
            const md5Current = md5(await fs.promises.readFile(file));
            if (md5Current === md5Previous) return;

            await callback(file);
            // Only record after success, so a failed reload can be retried by re-saving identical content
            md5Previous = md5Current;
        } catch (ex) {
            // ENOENT is expected mid atomic-save; a later event will follow
            if (ex?.code !== "ENOENT") console.error(`Error handling change of ${file}:`, ex);
        }
    })

    // Watch the directory (filtered by name), not the file: editors that save via rename-over replace the inode,
    // which would silently kill a file-level watch.
    const dir = path.dirname(file);
    const base = path.basename(file);
    return fs.watch(dir, (_event, filename) => {
        if (filename && filename !== base) return;
        throttled_callback();
    });
}

export const fileExists = async (file: string) => {
    try {
        const stat = await fs.promises.stat(file);
        return !!stat;
    } catch {
        return false;
    }
}

export function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // $& means the whole matched string
}

/** Approximates HA's `slugify` - lowercase, with runs of non-alphanumerics collapsed to `_` */
export function slugify(s: string) {
    s = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
    return trim(s.replace(/[^a-z0-9]+/g, "_"), "_");
}

export function trim(s: string, c: string | RegExp) {
    if (c instanceof RegExp) {
        c = c.source;
    } else {
        c = escapeRegExp(c);
    }
    return s.replace(new RegExp(
        "^(" + c + ")+|(" + c + ")+$", "g"
    ), "");
}

class Resolver {
    async loadAsFileOrDirectory(x, extList) {
        const f = await this.loadAsFile(x, extList);
        if (f) return f;
        return await this.loadIndex(x, extList);
    }

    async tryFile(x) {
        x = path.resolve(x);
        return await this.pathTestIsFile(x) && x;
    }

    async tryWithExtension(x, extList) {
        for (let i = 0; i < extList.length; i++) {
            const ext = extList[i];
            if (ext !== path.basename(ext)) continue;
            const f = await this.tryFile(x + ext);
            if (f) return f;
        }
        return undefined;
    }

    // LOAD_AS_FILE(X)
    async loadAsFile(x, extList) {
        // 1. If X is a file, load X as its file extension format. STOP
        const f = await this.tryFile(x);
        if (f) return f;
        // 2. If X.js is a file, load X.js as JavaScript text. STOP
        // 3. If X.json is a file, parse X.json to a JavaScript Object. STOP
        // 4. If X.node is a file, load X.node as binary addon. STOP
        return await this.tryWithExtension(x, extList);
    }

    // LOAD_INDEX(X)
    async loadIndex(x, extList) {
        // 1. If X/index.js is a file, load X/index.js as JavaScript text. STOP
        // 2. If X/index.json is a file, parse X/index.json to a JavaScript object. STOP
        // 3. If X/index.node is a file, load X/index.node as binary addon. STOP
        return await this.tryWithExtension(path.join(x, 'index'), extList);
    }

    async pathTestIsDirectory(path) {
        try {
            const stat = await fs.promises.stat(path);
            return stat && stat.isDirectory();
        } catch (e) {
            return false;
        }
    }

    async pathTestIsFile(path) {
        try {
            const stat = await fs.promises.stat(path);
            return stat && stat.isFile();
        } catch (e) {
            return false;
        }
    }
}

/**
 * The file a module path (absolute, maybe without extension, maybe a directory) names: `base` itself, else
 * `base<ext>`, else `base/index<ext>`, trying `extensions` in order. `undefined` if none exists.
 */
export function resolveModuleFile(base: string, extensions: readonly string[]): string | undefined {
    const candidates = [
        base,
        ...extensions.map(e => base + e),
        ...extensions.map(e => path.join(base, "index" + e)),
    ];
    return candidates.find(c => fs.statSync(c, { throwIfNoEntry: false })?.isFile());
}

export async function resolveSourceFile(fpath: string) {
    return await (new Resolver).loadAsFileOrDirectory(fpath, [".ts", ".js"])
}

export async function* walk(dir, should_recurse: (path: string) => boolean = () => true): AsyncGenerator<string> {
    for await (const dname of await fs.promises.readdir(dir)) {
        const entry = path.join(dir, dname);
        const stat = await fs.promises.stat(entry)
        if (stat.isDirectory() && should_recurse(entry)) yield* walk(entry, should_recurse);
        else if (stat.isFile()) yield entry;
    }
}

export async function* walk_files(dir, types: string[]) {
    const filter = (dirname: string) => !dirname.match(/(node_modules)\/?$/)
    for await (const file of walk(dir, filter)) {
        if (types.includes(path.extname(file).slice(1))) yield file;
    }
}

export function patch<T, K extends keyof T>(target: T, key: K, patcher: (original: T[K]) => T[K]) {
    const original: any = target[key];
    target[key] = function (...args) {
        const caller = ((...args) => original.call(this, ...args)) as T[K];
        return (patcher(caller) as any).call(this, ...args);
    } as any;
}

import { eachLine } from "line-reader";
import objectHash from "object-hash";

export function read_lines(file: string, options: LineReaderOptions, iteratee: (line: string, last: boolean) => void) {
    return new Promise((resolve, reject) => {
        eachLine(file, options, iteratee, (err) => {
            if (err) {
                reject(err);
            } else {
                resolve(null);
            }
        })
    })
}

export function split_once(str: string, splitter: string) {
    const i = str.indexOf(splitter);
    return [str.slice(0, i), str.slice(i + 1)];
}

export class SimpleStore<T extends {}> {
    constructor(readonly path: string) {}

    data: T = {} as any;
    private savedHash: string;

    async load() {
        try {
            const metajson = await fs.promises.readFile(this.path, 'utf-8');
            this.data = JSON.parse(metajson);
        } catch (ex) {
        }
        this.savedHash = objectHash.sha1(this.data);
    }

    async save() {
        const hash = objectHash.sha1(this.data);
        if (this.savedHash == hash) return;
        await fs.promises.writeFile(this.path, JSON.stringify(this.data));
        this.savedHash = hash;
    }
}

/** Name of a callback as the dashboard shows it (a bound method is still the method) */
export const callbackName = (func: Function) => func.name.replace(/^bound /, '') || 'anonymous';
