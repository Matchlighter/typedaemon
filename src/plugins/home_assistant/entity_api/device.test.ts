import { APP_DEVICE_MQTT, APP_DEVICE_WS, discovered, wsRegistered } from "../../../../test/helpers/entity_api";
import { applicationDevice, applicationRegularDevice, resolveDevice, TDDevice } from "./device";
import { TDSwitch } from "./domains/switch";

const SERVICE = APP_DEVICE_WS;
const DEFAULT_DEVICE_WS = { name: "App Device Default", manufacturer: "TypeDaemon", identifiers: ["td-app1-device"], entry_type: "device", via_device: SERVICE };

describe("TDDevice", () => {
    it("scopes its own identifier to the app instance and key, then scoped, then given identifiers", () => {
        const dev = new TDDevice("pump", { name: "Pump", scoped_identifiers: "SN1", identifiers: ["abs-1"] });
        expect(dev.identifiers).toEqual(["td-app1-dev-pump", "td-app1-SN1", "abs-1"]);
    });

    it("is a regular device connected through the app's service device by default", () => {
        const dev = new TDDevice("pump");
        expect(dev.entry_type).toBe("device");
        expect(dev.via_device).toBe(applicationDevice());
    });

    it("has no parent as a service, or with via_device: null", () => {
        expect(new TDDevice("svc", { entry_type: "service" }).via_device).toBeNull();
        expect(new TDDevice("loose", { via_device: null }).via_device).toBeNull();
    });

    it("takes another device as parent", () => {
        const hub = new TDDevice("hub");
        expect(new TDDevice("leaf", { via_device: hub }).via_device).toBe(hub);
    });
});

describe("built-in devices", () => {
    it("are one per app", () => {
        expect(applicationDevice()).toBe(applicationDevice());
        expect(applicationRegularDevice()).toBe(applicationRegularDevice());
    });

    it("resolve from an entity's device option", () => {
        const dev = new TDDevice("pump");
        expect(resolveDevice(undefined)).toBe(applicationDevice());
        expect(resolveDevice("service")).toBe(applicationDevice());
        expect(resolveDevice("device")).toBe(applicationRegularDevice());
        expect(resolveDevice(dev)).toBe(dev);
    });

    it("make a device of a plain object: identifiers as given, no kind, no parent", () => {
        const dev = resolveDevice({ name: "Mine", identifiers: "x" });
        expect(dev).toBeInstanceOf(TDDevice);
        expect(dev.identifiers).toEqual(["x"]);
        expect(dev.entry_type).toBeUndefined();
        expect(dev.via_device).toBeNull();
    });
});

describe("device encodings", () => {
    it("websocket: always an entry_type, the parent as its own encoding", () => {
        expect(applicationDevice()._wsConfig()).toEqual(SERVICE);
        expect(applicationRegularDevice()._wsConfig()).toEqual(DEFAULT_DEVICE_WS);
    });

    it("MQTT: no entry_type, the parent by its first identifier", () => {
        expect(applicationDevice()._mqttConfig()).toEqual(APP_DEVICE_MQTT);
        expect(new TDDevice("pump", { name: "Pump" })._mqttConfig()).toEqual({ name: "Pump", identifiers: ["td-app1-dev-pump"], via_device: "td-app1" });
    });

    it("plain objects are sent as is, extra fields included", () => {
        const plain = { name: "Mine", identifiers: ["x"], suggested_area: "Garage" };
        expect(resolveDevice(plain)._wsConfig()).toEqual(plain);
        expect(resolveDevice(plain)._mqttConfig()).toEqual(plain);
    });

    it("a plain object keeps the kind and parent of a device it is spread from", () => {
        expect(resolveDevice({ ...applicationDevice() })._wsConfig()).toEqual(SERVICE);
        expect(resolveDevice({ ...applicationDevice() })._mqttConfig()).toEqual(APP_DEVICE_MQTT);
        expect(resolveDevice({ ...new TDDevice("pump") })._mqttConfig()).toEqual({ identifiers: ["td-app1-dev-pump"], via_device: "td-app1" });
    });

    it("MQTT sends a plain object's string via_device; the integration ignores it", () => {
        const dev = resolveDevice({ identifiers: ["x"], via_device: "hub" } as any);
        expect(dev._mqttConfig()).toEqual({ identifiers: ["x"], via_device: "hub" });
        expect(dev._wsConfig()).toEqual({ identifiers: ["x"] });
    });
});

describe("entities on devices", () => {
    it("register on the app's regular device with \"device\"", async () => {
        const { subs } = await wsRegistered(new TDSwitch("ent1", { device: "device" }));
        expect(subs[0].msg.device).toEqual(DEFAULT_DEVICE_WS);
    });

    it("MQTT warns once per app when an app-made device asks to be a service", async () => {
        const svc = new TDDevice("svc", { entry_type: "service" });
        const { logs } = await discovered(new TDSwitch("uuid:ent1", { device: svc }));
        expect(logs).toEqual([{ level: "warn", message: expect.stringContaining("asks to be a service") }]);
    });

    it("MQTT doesn't warn for the app's own service device", async () => {
        const { logs } = await discovered(new TDSwitch("uuid:ent1"));
        expect(logs).toEqual([]);
    });
});
