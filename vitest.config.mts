import * as ts from "typescript";
import { defineConfig, type Plugin } from "vitest/config";

/**
 * Compile TD's TypeScript with tsc, as the build (and ts-jest before) does. Vite's own oxc transform only supports
 * legacy (experimentalDecorators) decorators; TD uses standard ones, and tsc's emit for them is what ships.
 */
function tscTransform(): Plugin {
    const configFile = ts.readConfigFile("tsconfig.json", ts.sys.readFile).config;
    const { options } = ts.convertCompilerOptionsFromJson(configFile.compilerOptions, process.cwd());
    const compilerOptions: ts.CompilerOptions = {
        ...options,
        // Vite runs ESM; tsc's nodenext would emit CJS (package isn't `type: module`)
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        declaration: false,
        sourceMap: true,
        inlineSources: true,
    };
    return {
        name: "td:tsc",
        enforce: "pre",
        transform(code, id) {
            if (!/\.tsx?$/.test(id) || id.includes("/node_modules/")) return;
            const out = ts.transpileModule(code, { compilerOptions, fileName: id });
            const map = JSON.parse(out.sourceMapText!);
            // tsc names the source relative to `id`'s dir as given; make it absolute so stacks don't double the path
            map.sources = [id];
            return { code: out.outputText, map };
        },
    };
}

export default defineConfig({
    plugins: [tscTransform()],
    oxc: false,
    test: {
        environment: "node",
        include: ["src/**/*.{test,spec}.ts", "test/**/*.{test,spec}.ts"],
        globals: true,
        testTimeout: 10000,
        clearMocks: true,
        restoreMocks: true,
        coverage: {
            include: ["src/**/*.{ts,tsx}"],
            exclude: ["src/**/*.d.ts", "src/**/*.{test,spec}.ts"],
            reporter: ["text", "lcov", "html"],
        },
    },
});
