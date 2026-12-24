/**
 * Fresh-install end-to-end check, run by `run.sh` against the compose project it started (COMPOSE_PROJECT_NAME).
 * Onboards a blank Home Assistant, sets up MQTT and the TypeDaemon companion integration, finishes TypeDaemon's
 * generated config the way a standalone (non-add-on) user would, and asserts the result.
 */
import { execFileSync } from "child_process";
import * as crypto from "crypto";
import * as path from "path";
import WebSocket from "ws";

const COMPOSE_FILE = path.join(__dirname, "compose.yml");
const TD_CONFIG = "/config/typedaemon_config.ts";
const CLIENT_ID = "http://typedaemon-e2e.local/";
const DASHBOARD_TOKEN = crypto.randomBytes(16).toString("hex");

const started = Date.now();
const log = (msg: string) => console.log(`[e2e +${((Date.now() - started) / 1000).toFixed(1)}s] ${msg}`);

function compose(args: string[], input?: string) {
    return execFileSync("docker", ["compose", "-f", COMPOSE_FILE, ...args], { encoding: "utf8", input, stdio: ["pipe", "pipe", "inherit"] });
}

/** `docker compose port`: the ephemeral 127.0.0.1 port a service's container port is published on */
function servicePort(service: string, port: number) {
    const out = compose(["port", service, String(port)]).trim();
    const m = /:(\d+)$/.exec(out);
    if (!m) throw new Error(`No published port for ${service}:${port} (got '${out}')`);
    return Number(m[1]);
}

const tdExec = (script: string, input?: string, ...args: string[]) => compose(["exec", "-T", "typedaemon", "sh", "-c", script, "sh", ...args], input);
const tdRead = (file: string) => tdExec('cat "$1"', undefined, file);
const tdWrite = (file: string, content: string) => tdExec('cat > "$1"', content, file);

function assert(cond: unknown, msg: string): asserts cond {
    if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

/** Retry `fn` until it returns a truthy value (which is returned) or `timeoutMs` passes; the last error/falsy reason is reported */
async function poll<T>(what: string, timeoutMs: number, fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, intervalMs = 1000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let last: unknown;
    while (true) {
        try {
            const v = await fn();
            if (v) return v;
            last = undefined;
        } catch (ex) {
            last = ex;
        }
        if (Date.now() > deadline) {
            throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${what}${last ? `: ${(last as Error).message ?? last}` : ""}`);
        }
        await new Promise(r => setTimeout(r, intervalMs));
    }
}

async function http(url: string, init: RequestInit & { token?: string } = {}) {
    const { token, ...rest } = init;
    const headers: Record<string, string> = { ...(rest.headers as any) };
    if (token) headers["authorization"] = `Bearer ${token}`;
    if (typeof rest.body === "string" && !headers["content-type"]) headers["content-type"] = "application/json";
    return fetch(url, { ...rest, headers });
}

async function json<T = any>(url: string, init: RequestInit & { token?: string } = {}): Promise<T> {
    const resp = await http(url, init);
    const text = await resp.text();
    if (!resp.ok) throw new Error(`${init.method ?? "GET"} ${url} -> ${resp.status}: ${text}`);
    return JSON.parse(text);
}

/** Minimal request/response client over a websocket that speaks `{ id, type, ... }` messages (HA and the TD dashboard both do) */
class WsClient {
    private nextId = 1;
    private pending = new Map<number, (msg: any) => void>();

    private constructor(private ws: WebSocket) {
        ws.on("message", raw => {
            const msg = JSON.parse(raw.toString());
            const cb = this.pending.get(msg.id);
            if (cb) { this.pending.delete(msg.id); cb(msg) }
        });
    }

    static async open(url: string, opts?: WebSocket.ClientOptions, handshake?: (ws: WebSocket) => Promise<void>) {
        const ws = new WebSocket(url, opts);
        await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject) });
        await handshake?.(ws);
        return new WsClient(ws);
    }

    send(msg: Record<string, unknown>, timeoutMs = 15000): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`No reply to ${JSON.stringify(msg)}`)) }, timeoutMs);
            this.pending.set(id, msg => { clearTimeout(timer); resolve(msg) });
            this.ws.send(JSON.stringify({ ...msg, id }));
        });
    }

    close() { this.ws.close() }
}

const nextMessage = (ws: WebSocket) => new Promise<any>((resolve, reject) => {
    ws.once("message", raw => resolve(JSON.parse(raw.toString())));
    ws.once("error", reject);
});

async function haWebsocket(base: string, token: string) {
    return WsClient.open(base.replace(/^http/, "ws") + "/api/websocket", undefined, async ws => {
        const required = await nextMessage(ws);
        assert(required.type === "auth_required", `HA websocket greeting: ${JSON.stringify(required)}`);
        ws.send(JSON.stringify({ type: "auth", access_token: token }));
        const ok = await nextMessage(ws);
        assert(ok.type === "auth_ok", `HA websocket auth: ${JSON.stringify(ok)}`);
    });
}

async function haWs(ha: WsClient, msg: Record<string, unknown>) {
    const resp = await ha.send(msg);
    if (!resp.success) throw new Error(`HA ${msg.type} failed: ${JSON.stringify(resp.error)}`);
    return resp.result;
}

/** Runs a config flow to completion, answering each form step from `answers` (by step_id) */
async function configFlow(base: string, token: string, handler: string, answers: Record<string, object> = {}) {
    let step = await json(`${base}/api/config/config_entries/flow`, { method: "POST", token, body: JSON.stringify({ handler }) });
    while (step.type === "form") {
        assert(!step.errors || Object.keys(step.errors).length === 0, `${handler} flow errors: ${JSON.stringify(step.errors)}`);
        const answer = answers[step.step_id] ?? (step.data_schema.length === 0 ? {} : undefined);
        assert(answer, `${handler} flow: no answer for step '${step.step_id}'`);
        step = await json(`${base}/api/config/config_entries/flow/${step.flow_id}`, { method: "POST", token, body: JSON.stringify(answer) });
        if (step.errors && Object.keys(step.errors).length) throw new Error(`${handler} flow step ${step.step_id}: ${JSON.stringify(step.errors)}`);
    }
    assert(step.type === "create_entry", `${handler} flow ended with ${JSON.stringify(step)}`);
    return step.result;
}

/** Replace exactly one occurrence, so a skel change that breaks a documented knob fails loudly */
function replaceOnce(src: string, find: string, replacement: string) {
    const count = src.split(find).length - 1;
    assert(count === 1, `expected exactly one '${find}' in the generated config, found ${count}`);
    return src.replace(find, replacement);
}

/** An extra app (not part of the skel) that exercises the companion integration's action round-trip */
const ACTION_APP = `
import { ha } from "@td"

export default class E2EAction {
    @ha.action("e2e_echo", { app_prefix: false, name: "E2E echo" })
    echo(data: { value: string }) {
        return { echo: data.value, from: "typedaemon" };
    }
}
`;

async function main() {
    // ---- Home Assistant: onboarding ----
    let ha = `http://127.0.0.1:${servicePort("homeassistant", 8123)}`;
    log(`Home Assistant at ${ha}`);
    await poll("HA onboarding API", 180_000, async () => (await http(`${ha}/api/onboarding`)).ok);

    const { auth_code } = await json(`${ha}/api/onboarding/users`, {
        method: "POST",
        body: JSON.stringify({ client_id: CLIENT_ID, name: "E2E", username: "e2e", password: crypto.randomBytes(12).toString("hex"), language: "en" }),
    });
    const tokenResp = await json(`${ha}/auth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: auth_code, client_id: CLIENT_ID }).toString(),
    });
    const token: string = tokenResp.access_token;
    await json(`${ha}/api/onboarding/core_config`, { method: "POST", token, body: "{}" });
    await json(`${ha}/api/onboarding/analytics`, { method: "POST", token, body: "{}" });
    await json(`${ha}/api/onboarding/integration`, { method: "POST", token, body: JSON.stringify({ client_id: CLIENT_ID, redirect_uri: CLIENT_ID }) });
    const steps = await json<{ step: string, done: boolean }[]>(`${ha}/api/onboarding`);
    assert(steps.every(s => s.done), `onboarding incomplete: ${JSON.stringify(steps)}`);
    log("HA onboarded");

    let haSocket = await haWebsocket(ha, token);
    const llat: string = await haWs(haSocket, { type: "auth/long_lived_access_token", client_name: "TypeDaemon e2e", lifespan: 1 });

    // ---- Home Assistant: integrations ----
    await configFlow(ha, token, "mqtt", {
        broker: { broker: "mosquitto", port: 1883, protocol: "5", other_settings: { set_client_cert: false, set_ca_cert: "off", transport: "tcp" } },
    });
    const tdEntry = await configFlow(ha, token, "typedaemon");
    assert(tdEntry.state === "loaded", `typedaemon entry state: ${tdEntry.state}`);
    log("MQTT + TypeDaemon integrations set up");

    // ---- TypeDaemon: generated config and dev env ----
    const generated = await poll("generated typedaemon_config.ts", 180_000, () => tdRead(TD_CONFIG));
    assert(generated.includes("full_example") && generated.includes("lite_example"), "skel config lists the example apps");
    const devEnv = await poll("dev_env output", 180_000, () => JSON.parse(tdRead("/config/.typedaemon/dev_env.json")));
    assert(devEnv.devenv_version, `dev_env.json has a version: ${JSON.stringify(devEnv)}`);
    const types = JSON.parse(tdRead("/config/.typedaemon/node_modules/.td-types.json"));
    assert(types.typedaemon && types.mobx, `dev env type packages: ${JSON.stringify(types)}`);
    tdExec("test -f /config/tsconfig.json && test -f /config/.typedaemon/gen.tsconfig.json && test -f /config/.typedaemon/gen.apps.d.ts && test -f /config/.typedaemon/node_modules/typedaemon/dist/index.d.ts");
    log("Skel config and dev env present");

    // ---- TypeDaemon: finish the config as a standalone user would ----
    let config = generated;
    config = replaceOnce(config, `// url: "",`, `url: "http://homeassistant:8123",`);
    config = replaceOnce(config, `// access_token: "",`, `access_token: ${JSON.stringify(llat)},`);
    config = replaceOnce(config, `// host: "",`, `host: "mosquitto",`);
    config = replaceOnce(config, `return {`, `return {\n        dashboard: { token: ${JSON.stringify(DASHBOARD_TOKEN)} },`);
    config = replaceOnce(config, `apps: {`, `apps: {\n            e2e_action: { source: "applications/e2e_action.ts" },`);
    tdWrite("/config/applications/e2e_action.ts", ACTION_APP);
    tdWrite(TD_CONFIG, config);
    log("Config completed (HA url/token, MQTT host, dashboard token, e2e_action app)");

    // ---- Dashboard ----
    const dash = `http://127.0.0.1:${servicePort("typedaemon", 8099)}`;
    const page = await poll("dashboard / with token", 120_000, async () => {
        const resp = await http(`${dash}/`, { token: DASHBOARD_TOKEN });
        return resp.ok && (resp.headers.get("content-type") ?? "").includes("text/html") && await resp.text();
    });
    assert(page.includes("<script"), "dashboard / serves the app shell");
    assert((await http(`${dash}/`)).status === 403, "dashboard / without token is refused");
    log("Dashboard serves /");

    /** One snapshot of a dashboard topic (fresh connection each time, so no subscription outlives the read) */
    const topic = async (name: string) => {
        const socket = await WsClient.open(dash.replace(/^http/, "ws") + "/ws", { headers: { authorization: `Bearer ${DASHBOARD_TOKEN}` } });
        try {
            const snap = await socket.send({ type: "subscribe", topic: name });
            assert(snap.type === "snapshot", `dashboard ${name}: ${JSON.stringify(snap)}`);
            return snap.data;
        } finally {
            socket.close();
        }
    };

    const expectedApps = ["lite_example", "full_example", "e2e_action"];
    await poll("apps started", 300_000, async () => {
        const { apps } = await topic("apps");
        const states = Object.fromEntries(apps.map((a: any) => [a.id, a.error ? `${a.state} (${a.error.message})` : a.state]));
        if (!expectedApps.every(id => states[id] === "started")) throw new Error(JSON.stringify(states));
        return true;
    }, 2000);
    const { plugins } = await topic("plugins");
    for (const id of ["home_assistant", "mqtt"]) {
        const p = plugins.find((p: any) => p.id === id);
        assert(p?.state === "started", `plugin ${id} started: ${JSON.stringify(p)}`);
    }
    log(`Apps started: ${expectedApps.join(", ")}`);

    // ---- full_example's entities: a sensor on the default backend (the integration, although MQTT is set up too), and helpers it creates over the HA websocket ----
    const states = async (): Promise<Record<string, any>> => Object.fromEntries((await json<any[]>(`${ha}/api/states`, { token })).map(s => [s.entity_id, s]));
    const wanted = {
        sensor: { entity_id: "sensor.typedaemon_full_example_td_test_sensor", platform: "typedaemon" },
        select: { entity_id: "input_select.input_select_value", platform: "input_select" },
        button: { entity_id: "input_button.td_button", platform: "input_button" },
    };
    const found = await poll("full_example's entities in HA", 120_000, async () => {
        const all = await states();
        const missing = Object.values(wanted).map(w => w.entity_id).filter(id => !all[id]);
        if (missing.length) throw new Error(`missing: ${missing.join(", ")}; have ${Object.keys(all).join(", ")}`);
        // Discovery can land before the sensor's availability/state messages; wait for the initial values
        const select = all[wanted.select.entity_id].state, sensor = all[wanted.sensor.entity_id].state;
        if (select !== "B" || sensor !== "66") throw new Error(`initial select/sensor: ${select}/${sensor}`);
        return Object.fromEntries(Object.entries(wanted).map(([key, w]) => [key, all[w.entity_id]])) as Record<keyof typeof wanted, any>;
    });
    const registry: any[] = await haWs(haSocket, { type: "config/entity_registry/list" });
    for (const [key, { platform }] of Object.entries(wanted)) {
        const entry = registry.find(e => e.entity_id === found[key].entity_id);
        assert(entry?.platform === platform, `${found[key].entity_id} has platform ${platform}: ${JSON.stringify(entry)}`);
    }
    log(`Entities: ${Object.values(found).map(s => s.entity_id).join(", ")}`);

    // Two-way: HA changes the helper, TD's computed sensor follows
    await json(`${ha}/api/services/input_select/select_option`, { method: "POST", token, body: JSON.stringify({ entity_id: found.select.entity_id, option: "C" }) });
    await poll("sensor to follow the select", 30_000, async () => (await states())[found.sensor.entity_id]?.state === "67", 500);
    log("input_select -> TD -> sensor round-trip");

    // ---- Companion integration: action round-trip ----
    await poll("typedaemon.e2e_echo registered", 60_000, async () => {
        const services = await json<any[]>(`${ha}/api/services`, { token });
        return services.find(d => d.domain === "typedaemon")?.services?.e2e_echo;
    });
    const resp = await json(`${ha}/api/services/typedaemon/e2e_echo?return_response`, { method: "POST", token, body: JSON.stringify({ value: "ping" }) });
    assert(resp.service_response?.echo === "ping" && resp.service_response?.from === "typedaemon", `action response: ${JSON.stringify(resp)}`);
    log("Action round-trip via companion integration");

    /** Wait until HA has the sensor on `platform`, under its entity_id only (no `_2`), with state `expected` */
    const sensorOn = (platform: string, expected: string) => poll(`sensor on ${platform}`, 240_000, async () => {
        const entries: any[] = await haWs(haSocket, { type: "config/entity_registry/list" });
        const sensors = entries.filter(e => e.entity_id.startsWith(wanted.sensor.entity_id)).map(e => `${e.entity_id} (${e.platform})`);
        assert(sensors.join() === `${wanted.sensor.entity_id} (${platform})`, `sensor's registry entries: ${sensors.join(", ")}`);
        const { state } = (await states())[wanted.sensor.entity_id];
        assert(state === expected, `sensor state ${state}, not ${expected}`);
        return true;
    });

    // ---- TypeDaemon starting while HA does: the sensor stays on the integration ----
    haSocket.close();
    // HA saves the states it restores while shutting down: give it longer than Docker's 10s before the kill
    compose(["restart", "--timeout", "60", "homeassistant", "typedaemon"]);
    ha = `http://127.0.0.1:${servicePort("homeassistant", 8123)}`; // Published on a new port
    haSocket = await poll("Home Assistant after the restart", 180_000, () => haWebsocket(ha, token));
    // The helper keeps the choice made in HA (C), not the accessor's default (B), and the sensor follows it
    await sensorOn("typedaemon", "67");
    const restored = (await states())[found.select.entity_id].state;
    assert(restored === "C", `select after the restart: ${restored}, not C`);
    log("Sensor still on the integration after HA and TypeDaemon restarted together");

    // ---- `entities: "mqtt"`: the sensor moves to MQTT discovery, keeping its entity_id ----
    tdWrite(TD_CONFIG, replaceOnce(config, `type: "home_assistant",`, `type: "home_assistant",\n                entities: "mqtt",`));
    compose(["restart", "typedaemon"]);
    await sensorOn("mqtt", "67");
    log("Sensor moved to MQTT, with its entity_id and state");

    haSocket.close();
    log("PASS");
}

main().catch(ex => {
    console.error(`[e2e] FAIL: ${ex?.stack ?? ex}`);
    process.exit(1);
});
