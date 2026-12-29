// Worker thread entry (see `transpiler.ts`): transpiles app sources off the main thread
import { parentPort } from "worker_threads";

import { transpileApp, type TranspiledFile } from "./transpile";

export interface TranspileRequest {
    id: number;
    source: string;
    filename: string;
}

/** Without `result`, transpiling failed */
export interface TranspileResponse {
    id: number;
    result?: TranspiledFile;
}

parentPort.on("message", ({ id, source, filename }: TranspileRequest) => {
    let result: TranspiledFile | undefined;
    try { result = transpileApp(source, filename) } catch { /* reported where the app loads the file */ }
    parentPort.postMessage({ id, result } satisfies TranspileResponse);
});
