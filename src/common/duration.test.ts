import { toMs } from "./duration";

describe("toMs", () => {
    it("passes numbers through as milliseconds", () => {
        expect(toMs(1500)).toBe(1500);
    });

    it("parses duration strings", () => {
        expect(toMs("30s")).toBe(30_000);
        expect(toMs("1h 30m")).toBe(90 * 60_000);
    });

    it("passes null and undefined through", () => {
        expect(toMs(undefined)).toBeUndefined();
        expect(toMs(null)).toBeNull();
    });

    it("throws on a string that isn't a duration", () => {
        expect(() => toMs("soon")).toThrow(/Invalid duration: "soon"/);
    });
});
