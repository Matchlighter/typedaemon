import type { Mock } from "vitest";
import * as Sentry from "@sentry/node";

vi.mock("@sentry/node", async (importOriginal) => ({ ...await importOriginal<any>(), captureException: vi.fn(() => "sys") }));

import { isHaConnectionLost } from "../plugins/home_assistant/errors";
import { captureExceptionWithSourceMaps, configureSentry, normalizeException, registerPluginSentry, resolvePluginDsn, resolveSystemDsn, type PluginSentrySource } from "./sentry";

const lost = { type: 'result', success: false, error: { code: 3, message: 'Connection lost' } };

describe("normalizeException", () => {
    it("keeps Errors", () => {
        const e = new Error("x");
        expect(normalizeException(e)).toBe(e);
    });

    it("gives plain objects a message and keeps the original", () => {
        const e = normalizeException(lost);
        expect(e).toBeInstanceOf(Error);
        expect(e.message).toBe("Connection lost");
        expect((e as any).original).toBe(lost);
    });

    it("describes arbitrary values", () => {
        expect(normalizeException("boom").message).toContain("boom");
        expect(normalizeException(undefined).message).toContain("undefined");
    });
});

describe("isHaConnectionLost", () => {
    it("matches the library's in-flight rejection only", () => {
        expect(isHaConnectionLost(lost)).toBe(true);
        expect(isHaConnectionLost(3)).toBe(true);
        expect(isHaConnectionLost({ type: 'result', error: { code: 1 } })).toBe(false);
        expect(isHaConnectionLost(new Error("x"))).toBe(false);
        expect(isHaConnectionLost(undefined)).toBe(false);
    });
});

describe("resolveSystemDsn", () => {
    it("uses the default when not configured", () => {
        expect(resolveSystemDsn(undefined, "default")).toEqual({ dsn: "default", enabled: true });
        expect(resolveSystemDsn({ enable_remote: true }, "default")).toEqual({ dsn: "default", enabled: true });
    });

    it("opts out on null or ''", () => {
        expect(resolveSystemDsn({ system_dsn: null }, "default")).toEqual({ enabled: false });
        expect(resolveSystemDsn({ system_dsn: "" }, "default")).toEqual({ enabled: false });
    });

    it("prefers a configured DSN", () => {
        expect(resolveSystemDsn({ system_dsn: "mine" }, "default")).toEqual({ dsn: "mine", enabled: true });
    });

    it("enable_remote off drops the default, not a configured DSN", () => {
        expect(resolveSystemDsn({ enable_remote: false }, "default")).toEqual({ enabled: false });
        expect(resolveSystemDsn({ enable_remote: false, system_dsn: "mine" }, "default")).toEqual({ dsn: "mine", enabled: true });
    });
});

describe("resolvePluginDsn", () => {
    const off = { enable_remote: false };
    const sys = { system_dsn: "sys" };

    describe("external plugins", () => {
        const ext = (o: Partial<PluginSentrySource> = {}): PluginSentrySource => ({ builtin: false, ...o });

        it("use the author's DSN by default", () => {
            expect(resolvePluginDsn(ext({ author_dsn: "author" }), sys)).toBe("author");
        });

        it("drop the author's DSN when enable_remote is off", () => {
            expect(resolvePluginDsn(ext({ author_dsn: "author" }), { ...sys, ...off })).toBeNull();
        });

        it("the user's sentry_dsn wins either way; null or '' turns reporting off", () => {
            expect(resolvePluginDsn(ext({ author_dsn: "author", sentry_dsn: "mine" }), sys)).toBe("mine");
            expect(resolvePluginDsn(ext({ author_dsn: "author", sentry_dsn: "mine" }), off)).toBe("mine");
            expect(resolvePluginDsn(ext({ author_dsn: "author", sentry_dsn: null }), sys)).toBeNull();
            expect(resolvePluginDsn(ext({ author_dsn: "author", sentry_dsn: "" }), sys)).toBeNull();
        });

        it("with no DSN report nothing (never to the system DSN)", () => {
            expect(resolvePluginDsn(ext(), sys)).toBeNull();
        });
    });

    describe("built-in plugins", () => {
        const bi = (o: Partial<PluginSentrySource> = {}): PluginSentrySource => ({ builtin: true, ...o });

        it("use their sentry_dsn if set", () => {
            expect(resolvePluginDsn(bi({ sentry_dsn: "mine" }), sys)).toBe("mine");
            expect(resolvePluginDsn(bi({ sentry_dsn: null }), sys)).toBeNull();
        });

        it("else the system client (which reports nothing when the system DSN is off)", () => {
            expect(resolvePluginDsn(bi(), sys)).toBe("system");
            expect(resolvePluginDsn(bi(), { system_dsn: null })).toBe("system");
        });
    });

    it("a DSN equal to the system one uses the system client", () => {
        expect(resolvePluginDsn({ builtin: false, author_dsn: "sys" }, sys)).toBe("system");
    });
});

describe("captureExceptionWithSourceMaps routing", () => {
    afterEach(() => { configureSentry(); vi.clearAllMocks() });

    const spies = () => ({
        system: Sentry.captureException as Mock,
        app: vi.spyOn(Sentry.NodeClient.prototype, "captureException").mockReturnValue("app"),
    });

    it("sends app errors to dsn and system errors to the system client", () => {
        const { system, app } = spies();
        configureSentry({ dsn: "https://k@o0.ingest.sentry.io/1", system_dsn: "https://k@o0.ingest.sentry.io/2" });

        expect(captureExceptionWithSourceMaps(new Error("a"), undefined, 'app')).toBe("app");
        expect(captureExceptionWithSourceMaps(new Error("s"), undefined, 'system')).toBe("sys");
        expect(app).toHaveBeenCalledTimes(1);
        expect(system).toHaveBeenCalledTimes(1);
        app.mockRestore();
    });

    it("drops app errors when dsn is unset; never falls back to the system client", () => {
        const { system, app } = spies();
        configureSentry({ system_dsn: "https://k@o0.ingest.sentry.io/2" });

        expect(captureExceptionWithSourceMaps(new Error("a"), undefined, 'app')).toBeUndefined();
        expect(system).not.toHaveBeenCalled();
        expect(app).not.toHaveBeenCalled();
        app.mockRestore();
    });
});

describe("plugin clients", () => {
    const AUTHOR = "https://k@o0.ingest.sentry.io/3";
    const MINE = "https://k@o0.ingest.sentry.io/4";
    let regs: { dispose(): void }[] = [];
    const register = (id: string, source: PluginSentrySource) => {
        const r = registerPluginSentry(id, source);
        regs.push(r);
        return r;
    };

    let own: Mock, close: Mock;
    beforeEach(() => {
        own = vi.spyOn(Sentry.NodeClient.prototype, "captureException").mockReturnValue("own") as any;
        close = vi.spyOn(Sentry.NodeClient.prototype, "close").mockResolvedValue(true) as any;
        configureSentry({ system_dsn: "https://k@o0.ingest.sentry.io/2" });
    });
    afterEach(() => {
        regs.forEach(r => r.dispose());
        regs = [];
        configureSentry();
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    const capture = (plugin: string) => captureExceptionWithSourceMaps(new Error("p"), { tags: { plugin } }, 'system');
    const dsnOf = () => (own.mock.contexts.at(-1) as Sentry.NodeClient).getOptions().dsn;

    it("reports a plugin with a DSN to its own client, tagged with the plugin id", () => {
        register("ext", { builtin: false, author_dsn: AUTHOR });
        expect(capture("ext")).toBe("own");
        expect(dsnOf()).toBe(AUTHOR);
        expect((own.mock.calls[0][2] as Sentry.Scope).getScopeData().tags).toMatchObject({ plugin: "ext" });
        expect(Sentry.captureException).not.toHaveBeenCalled();
    });

    it("drops errors of an external plugin with no DSN; built-ins go to the system client", () => {
        register("ext", { builtin: false });
        register("bi", { builtin: true });
        expect(capture("ext")).toBeUndefined();
        expect(capture("bi")).toBe("sys");
        expect(own).not.toHaveBeenCalled();
        expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it("closes the client when the plugin stops; a stopped external plugin's stray errors still don't reach the system DSN", () => {
        const r = register("ext", { builtin: false, author_dsn: AUTHOR });
        r.dispose();
        expect(close).toHaveBeenCalledTimes(1);
        expect(capture("ext")).toBeUndefined();
        expect(Sentry.captureException).not.toHaveBeenCalled();
    });

    it("update (a config change) replaces the client", () => {
        const r = register("ext", { builtin: false, author_dsn: AUTHOR });
        r.update({ builtin: false, author_dsn: AUTHOR, sentry_dsn: MINE });
        expect(close).toHaveBeenCalledTimes(1);
        capture("ext");
        expect(dsnOf()).toBe(MINE);
        r.update({ builtin: false, author_dsn: AUTHOR, sentry_dsn: null });
        expect(close).toHaveBeenCalledTimes(2);
        expect(capture("ext")).toBeUndefined();
    });

    it("a restart's registration takes over the id; the old one's dispose leaves it alone", () => {
        const old = register("ext", { builtin: false, author_dsn: AUTHOR });
        register("ext", { builtin: false, sentry_dsn: MINE });
        expect(close).toHaveBeenCalledTimes(1);
        old.dispose();
        expect(close).toHaveBeenCalledTimes(1);
        capture("ext");
        expect(dsnOf()).toBe(MINE);
    });

    it("re-routes on configureSentry: enable_remote off strips the author's DSN", () => {
        register("ext", { builtin: false, author_dsn: AUTHOR });
        configureSentry({ enable_remote: false });
        expect(close).toHaveBeenCalledTimes(1);
        expect(capture("ext")).toBeUndefined();
    });
});
