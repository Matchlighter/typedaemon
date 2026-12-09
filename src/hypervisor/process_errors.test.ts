import { describeReason, reportProcessError } from "./process_errors";

const lost = { type: 'result', success: false, error: { code: 3, message: 'Connection lost' } };
const mk = (state = "running") => ({ state, logMessage: jest.fn() });

describe("reportProcessError", () => {
    it("logs an app's rejection to the app's logger, not the system's", () => {
        const app = mk(), system = mk();
        reportProcessError("unhandledRejection", { type: 'result', error: { code: 'unknown_command', message: 'Unknown command.' } }, { app, system });
        expect(system.logMessage).not.toHaveBeenCalled();
        expect(app.logMessage).toHaveBeenCalledTimes(1);
        const [level, ...rest] = app.logMessage.mock.calls[0];
        expect(level).toBe("error");
        const text = rest.join(" ");
        expect(text).toContain("Unknown command. (code: unknown_command)");
        expect(text).not.toContain("Promise");
        expect(text).not.toContain("undefined");
    });

    it("passes Errors through for stack rendering", () => {
        const app = mk(), err = new Error("boom");
        reportProcessError("unhandledRejection", err, { app, system: mk() });
        expect(app.logMessage.mock.calls[0]).toContain(err);
    });

    it("falls back to the system logger without an app", () => {
        const system = mk();
        reportProcessError("unhandledRejection", new Error("x"), { app: null, system });
        expect(system.logMessage).toHaveBeenCalledWith("error", expect.stringContaining("TypeDaemon"), expect.any(Error));
    });

    it("downgrades rejections that arrive after the app died", () => {
        const app = mk("dead");
        reportProcessError("unhandledRejection", new Error("x"), { app, system: mk() });
        expect(app.logMessage.mock.calls[0][0]).toBe("debug");
    });

    it("warns on the system logger for HA connection loss", () => {
        const app = mk(), system = mk();
        reportProcessError("unhandledRejection", lost, { app, system });
        expect(app.logMessage).not.toHaveBeenCalled();
        expect(system.logMessage).toHaveBeenCalledWith("warn", expect.stringContaining("connection lost"));
    });

    it("routes uncaught exceptions to the app too, at error even when dead", () => {
        const app = mk("dead");
        reportProcessError("uncaughtException", new Error("x"), { app, system: mk() });
        expect(app.logMessage.mock.calls[0][0]).toBe("error");
        expect(app.logMessage.mock.calls[0][1]).toContain("Uncaught error");
    });
});

describe("describeReason", () => {
    it("formats shapes", () => {
        expect(describeReason("s")).toBe("s");
        expect(describeReason({ message: "m" })).toBe("m");
        expect(describeReason(undefined)).toBe("undefined");
    });
});
