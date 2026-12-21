import { dateOrDatetimeText, isDateText, isISODate, isZonedDateTime, parseZonedDateTime } from "./date_text";

describe("date text", () => {
    it("isISODate takes real YYYY-MM-DD dates only", () => {
        expect(isISODate("2026-12-24")).toBe(true);
        expect(isISODate("2024-02-29")).toBe(true);
        expect(isISODate("2026-02-30")).toBe(false);
        expect(isISODate("2026-13-01")).toBe(false);
        expect(isISODate("2026-1-01")).toBe(false);
        expect(isISODate("2026-12-24T00:00:00Z")).toBe(false);
    });

    it("parseZonedDateTime reads the forms Python's fromisoformat takes, with an offset", () => {
        const at = (text: string) => parseZonedDateTime(text)?.toISOString();
        expect(at("2026-12-21T07:30:00Z")).toBe("2026-12-21T07:30:00.000Z");
        expect(at("2026-12-21T07:30:00.250+01:00")).toBe("2026-12-21T06:30:00.250Z");
        expect(at("2026-12-21 07:30+0130")).toBe("2026-12-21T06:00:00.000Z");
        expect(at("2026-12-21t07:30:00-05")).toBe("2026-12-21T12:30:00.000Z");
        expect(at("2026-12-21T07:30:00z")).toBe("2026-12-21T07:30:00.000Z");
    });

    it("parseZonedDateTime refuses text without an offset and parts out of range", () => {
        for (const text of ["2026-12-21T07:30:00", "2026-02-30T00:00:00Z", "2026-12-21T24:00:00Z", "2026-12-21T07:60:00Z",
            "2026-12-21T07:30:60Z", "2026-12-21T07:30:00+24:00", "2026-12-21", "tomorrow"]) {
            expect(parseZonedDateTime(text), text).toBeUndefined();
            expect(isZonedDateTime(text), text).toBe(false);
        }
    });

    it("dateOrDatetimeText takes dates, zoned datetimes and valid Dates", () => {
        expect(dateOrDatetimeText("2026-12-24")).toBe("2026-12-24");
        expect(dateOrDatetimeText("2026-12-24 08:00+01:00")).toBe("2026-12-24 08:00+01:00");
        expect(dateOrDatetimeText(new Date("2026-12-24T08:00:00Z"))).toBe("2026-12-24T08:00:00.000Z");
        expect(dateOrDatetimeText(new Date("nope"))).toBeUndefined();
        expect(dateOrDatetimeText("2026-12-24T08:00")).toBeUndefined();
        expect(dateOrDatetimeText(42)).toBeUndefined();
        expect(isDateText("2026-12-24")).toBe(true);
        expect(isDateText("2026-12-24T08:00Z")).toBe(false);
    });
});
