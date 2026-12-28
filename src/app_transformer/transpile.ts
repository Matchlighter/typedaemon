import * as babel from "@babel/core";

import { APP_BABEL_CONFIG } from ".";

export interface TranspiledFile {
    code: string;
    map: any;
}

/** Transpile an app source file on this thread, uncached. Apps load through `transpiler.ts` */
export function transpileApp(source: string, filename: string): TranspiledFile {
    const { code, map } = babel.transformSync(source, { ...APP_BABEL_CONFIG, filename });
    return { code, map };
}
