import { generatePluginRegistry } from "./generate_tsconfig";

const hv = (plugins: any) => ({ currentConfig: { plugins } }) as any;

describe("generatePluginRegistry", () => {
    it("maps plugin ids that have a type to it", () => {
        const out = generatePluginRegistry(hv({
            garage: { type: "mqtt" },
            "my-counter": { type: "counter", source: "./c.ts" },
            local: { source: "./l.ts" },
        }));
        expect(out).toContain(`declare module "@td"`);
        expect(out).toContain(`"garage": "mqtt";`);
        expect(out).toContain(`"my-counter": "counter";`);
        expect(out).not.toContain("local");
    });

    it("is empty without plugins", () => {
        expect(generatePluginRegistry(hv(undefined))).toContain("interface PluginIdRegistry {\n    }");
    });
});
