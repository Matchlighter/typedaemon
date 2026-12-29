import * as fs from "fs";
import execa from "execa";
import md5 from "md5";
import * as path from "path";
import { TD_MODULES_PATH } from "../common/util";
import { LogLevel, logMessage } from "./logging";

export const YARN_BIN = "yarn";
export const PATCH_PACKAGE_BIN = path.join(TD_MODULES_PATH, ".bin", "patch-package");

const MANAGED_FLAG = "typedaemon_managed";
const CONFIG_PKG_NAME = "TDCONFIG";
/** Copy of the managed package.json, written only after a successful install */
const CONFIG_INSTALLED_MARKER = ".typedaemon_installed.json";

export interface InstallOpts {
    dir: string;
    lockfile?: boolean;
    devPackages?: boolean;
}

export async function installDependencies({ dir, ...opts }: InstallOpts, dependencies?) {
    const flags: string[] = ["--non-interactive"];

    if (opts.lockfile === false) {
        flags.push("--no-lockfile");
    }

    if (!opts.devPackages) {
        flags.push("--production");
    }

    const pkgjsonFile = path.join(dir, "package.json");
    if (dependencies) {
        if (typeof dependencies == "string") {
            await fs.promises.copyFile(dependencies, pkgjsonFile);
        } else {
            const tempPackageJson = {
                "name": "TDSYSTEM",
                "version": "0.0.1",
                "license": "UNLICENSED",
                [MANAGED_FLAG]: true,
                "dependencies": dependencies,
            }
            await fs.promises.writeFile(pkgjsonFile, JSON.stringify(tempPackageJson));
        }
    }

    await handle_subproc(
        execa(YARN_BIN, ['install', ...flags], {
            cwd: dir,
            env: {
                NODE_ENV: "development",
            }
        }),
        {
            ignored_patterns: [
                "No license field",
                // Plugin packages peer-depend on typedaemon; the running daemon provides it (see installDaemonModuleResolution)
                /has unmet peer dependency "typedaemon@/,
            ]
        }
    )

    logMessage("info", "Patching packages")

    await handle_subproc(
        execa(PATCH_PACKAGE_BIN, [], {
            cwd: dir,
        }),
        {
            ignored_patterns: [
                "No license field",
                "No patch files found",
            ]
        }
    )

    if (dependencies) {
        await fs.promises.unlink(pkgjsonFile);
    }
}

/** Written into `node_modules` after a successful install, so removing that directory forces the next one */
const INSTALLED_MARKER = ".typedaemon_installed";

/** Hash of what an install in `dir` depends on; `undefined` if that can't be told from files in `dir` alone */
async function installFingerprint({ dir, ...opts }: InstallOpts): Promise<string | undefined> {
    const read = (file: string) => fs.promises.readFile(path.join(dir, file), "utf8").catch(() => null);

    const pkgjson = await read("package.json");
    if (pkgjson === null) return undefined;
    const { dependencies, devDependencies, optionalDependencies, workspaces, scripts } = JSON.parse(pkgjson);
    const versions = Object.values({ ...dependencies, ...devDependencies, ...optionalDependencies }) as string[];
    // Local packages change without package.json changing, and install scripts may do anything
    if (workspaces || versions.some(v => /^(file:|link:|portal:|\.{0,2}\/|~\/)/.test(v))) return undefined;
    if (["preinstall", "install", "postinstall", "prepare"].some(s => scripts?.[s])) return undefined;

    const patches = (await fs.promises.readdir(path.join(dir, "patches")).catch(() => [] as string[])).sort();
    return md5(JSON.stringify([
        process.version, // Native addons are built for it
        opts, pkgjson,
        await Promise.all(["yarn.lock", ".yarnrc", ".npmrc"].map(read)),
        await Promise.all(patches.map(async p => [p, await read(path.join("patches", p))])),
    ]));
}

/** `installDependencies` of `dir`'s package.json, unless nothing it depends on changed since the last successful one */
export async function installChangedDependencies(opts: InstallOpts) {
    const marker = path.join(opts.dir, "node_modules", INSTALLED_MARKER);
    const installed = await fs.promises.readFile(marker, "utf8").catch(() => null);
    if (installed !== null && installed === await installFingerprint(opts)) {
        logMessage("debug", `Packages in ${opts.dir} are up to date`);
        return;
    }

    logMessage("info", `Installing packages in ${opts.dir}`);
    await fs.promises.rm(marker, { force: true });
    await installDependencies(opts);

    // Of the result: the install may have written yarn.lock
    const fingerprint = await installFingerprint(opts);
    if (!fingerprint) return;
    await fs.promises.mkdir(path.dirname(marker), { recursive: true });
    await fs.promises.writeFile(marker, fingerprint);
}

/**
 * Install the globally-configured `dependencies` into `<dir>/node_modules` (the config root) so apps can load them (in their VMs).
 * Manages `<dir>/package.json`; skips if satisfied or if the user manages that file themselves.
 */
export async function installConfigDependencies(dir: string, dependencies: Record<string, string> | undefined) {
    const pkgjsonFile = path.join(dir, "package.json");
    const markerFile = path.join(dir, CONFIG_INSTALLED_MARKER);
    const nodeModulesDir = path.join(dir, "node_modules");
    const hasDependencies = dependencies && Object.keys(dependencies).length > 0;

    if (fs.existsSync(pkgjsonFile)) {
        let existing: any;
        try {
            existing = JSON.parse(await fs.promises.readFile(pkgjsonFile, "utf8"));
        } catch (ex) {
            if (hasDependencies) logMessage("warn", `Could not parse config root package.json; configured \`dependencies\` will not be installed.`, ex);
            return;
        }
        if (!existing?.[MANAGED_FLAG]) {
            if (hasDependencies) logMessage("warn", `Config root has a non-managed package.json; configured \`dependencies\` will not be installed. Add them to that package.json instead.`);
            return;
        }
    }

    if (!hasDependencies) {
        // Clear state left by previously-configured packages (only reached if any package.json is ours)
        if (!fs.existsSync(pkgjsonFile)) return;
        logMessage("info", "Removing pre-installed packages");
        await fs.promises.rm(nodeModulesDir, { recursive: true, force: true });
        await fs.promises.rm(markerFile, { force: true });
        await fs.promises.rm(pkgjsonFile, { force: true });
        return;
    }

    const serialized = JSON.stringify({
        "name": CONFIG_PKG_NAME,
        "version": "0.0.1",
        "license": "UNLICENSED",
        "private": true,
        [MANAGED_FLAG]: true,
        "dependencies": dependencies,
    }, null, 2);

    const installed = fs.existsSync(markerFile) ? await fs.promises.readFile(markerFile, "utf8") : null;
    if (installed == serialized && fs.existsSync(nodeModulesDir)) {
        logMessage("debug", "Pre-installed packages are up to date");
        return;
    }

    logMessage("info", "Installing pre-installed packages");
    await fs.promises.rm(markerFile, { force: true });
    await fs.promises.writeFile(pkgjsonFile, serialized);
    await installDependencies({ dir });
    await fs.promises.writeFile(markerFile, serialized);
}

async function handle_subproc(proc: execa.ExecaChildProcess, { ignored_patterns }: { ignored_patterns?: (string | RegExp)[] } = { ignored_patterns: [] }) {
    const printer_factory = (level: LogLevel) => (data) => {
        const lines = (data.toString() as string).trim().split("\n");
        lineloop: for (let l of lines) {
            for (let p of ignored_patterns) {
                if (l.match(p)) continue lineloop;
            }
            logMessage(level, l);
        }
    }
    proc.stdout.on('data', printer_factory("debug"));
    proc.stderr.on('data', printer_factory("warn"));
    const { stdout, stderr, exitCode, failed } = await proc;
    if (failed || exitCode > 0) {
        throw new Error(`Failed to install dependencies with yarn`);
    }
}
