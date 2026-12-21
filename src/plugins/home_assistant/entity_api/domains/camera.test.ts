import { BASE, discovered, fakePlugin, fakeStore, fakeWsStore, flush, memoryStorage, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner, autoCleanEntitiesKey, autocleanEntities } from "../auto_cleaning";
import { observable, runInAction } from "mobx";
import { TDCamera } from "./camera";
import { domain_entities } from ".";

describe("TDCamera", () => {
    it("discovers with image topic, no state/command topics", async () => {
        const { dd, subscriptions } = await discovered(new TDCamera("uuid:ent1", { image_encoding: "b64" }));
        expect(dd).toMatchObject({
            topic: `${BASE}/image`,
            image_encoding: "b64",
            json_attributes_topic: `${BASE}/stat`,
            json_attributes_template: "{{ value_json.attrs }}",
        });
        for (const k of ["state_topic", "value_template", "command_topic"]) expect(dd[k]).toBeUndefined();
        expect(Object.keys(subscriptions)).toEqual([]);
    });

    it("publishes raw image bytes (not JSON) on the image topic", async () => {
        const e = new TDCamera("uuid:ent1");
        const { published } = await discovered(e);
        const img = Buffer.from([0xff, 0xd8, 0xff]);
        e.setState(img, { fps: 5 });
        const p = published.filter(p => p.topic == `${BASE}/image`).pop()!;
        expect(p.payload).toBe(img);
        expect(JSON.parse(published.filter(p => p.topic == `${BASE}/stat`).pop()!.payload)).toEqual({ attrs: { fps: 5 } });
    });

    it("publishes nothing on the image topic while there is no image", async () => {
        const { published } = await discovered(new TDCamera("uuid:ent1"));
        expect(published.filter(p => p.topic == `${BASE}/image`)).toEqual([]);
    });

    it("clears image topic on destroy", async () => {
        const e = new TDCamera("uuid:ent1");
        const { published } = await discovered(e);
        await e._destroy();
        expect(published.find(p => p.topic == `${BASE}/image` && p.payload === null)).toBeDefined();
    });
});

describe("TDCamera over the integration (websocket backend)", () => {
    const UID = "td-app1-camera-ent1";
    const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

    it("follows the `entities` option: registers through the integration with the pushed image (base64) and stream options", async () => {
        const ent = new TDCamera("ent1", { name: "Door", stream_source: "rtsp://cam/main", still_image_url: "http://cam/still.jpg" });
        ent.setState(JPEG, { fps: 5 });
        const { subs } = await wsRegistered(ent);

        expect(subs[0].msg).toMatchObject({ type: "typedaemon/entity/register", unique_id: UID, domain: "camera" });
        expect(subs[0].msg.ha_properties).toEqual({
            name: "Door",
            extra_state_attributes: { fps: 5 },
            image: JPEG.toString("base64"),
            stream_source: "rtsp://cam/main",
            still_image_url: "http://cam/still.jpg",
            content_type: null,
            supported_features: ["stream"],
        });
    });

    it("without image or stream: no image and no stream feature", async () => {
        const { subs } = await wsRegistered(new TDCamera("ent1"));
        expect(subs[0].msg.ha_properties).toMatchObject({ image: null, stream_source: null, still_image_url: null, supported_features: [] });
    });

    it.each([
        ["a Uint8Array", new Uint8Array([1, 2, 3]), {}, "AQID"],
        ["a base64 string with image_encoding b64", "AQID", { image_encoding: "b64" as const }, "AQID"],
        ["a string without image_encoding (its UTF-8 bytes, as MQTT publishes it)", "hi", {}, Buffer.from("hi").toString("base64")],
    ])("encodes %s", async (_, image, options, b64) => {
        const ent = new TDCamera("ent1", options);
        ent.setState(image);
        const { subs } = await wsRegistered(ent);
        expect(subs[0].msg.ha_properties.image).toBe(b64);
    });

    it("pushes each new image", async () => {
        const ent = new TDCamera("ent1");
        const { requests } = await wsRegistered(ent);
        ent.setState(JPEG);
        await flush();
        expect(requests).toEqual([expect.objectContaining({ type: "typedaemon/entity/update", ha_properties: expect.objectContaining({ image: JPEG.toString("base64") }) })]);
    });

    it("sends the image only when it changes (HA keeps it), and null when cleared", async () => {
        const ent = new TDCamera("ent1");
        ent.setState(JPEG);
        const { conn, subs, requests } = await wsRegistered(ent);

        ent.setState(JPEG, { fps: 5 });
        await flush();
        expect(requests.pop().ha_properties).not.toHaveProperty("image");

        const PNG = Buffer.from([0x89, 0x50]);
        ent.setState(PNG, { fps: 5 });
        await flush();
        expect(requests.pop().ha_properties.image).toBe(PNG.toString("base64"));

        ent.setState(undefined, { fps: 5 });
        await flush();
        expect(requests.pop().ha_properties.image).toBeNull();

        // A re-registration (HA may have lost it) carries the image again
        ent.setState(PNG, { fps: 5 });
        await flush();
        conn.connected = false;
        conn.fire("disconnected");
        conn.connected = true;
        conn.fire("ready");
        await flush();
        expect(subs[1].msg.ha_properties.image).toBe(PNG.toString("base64"));
    });

    it("passes content_type", async () => {
        const { subs } = await wsRegistered(new TDCamera("ent1", { content_type: "image/png" }));
        expect(subs[0].msg.ha_properties.content_type).toBe("image/png");
    });

    it("takes the stream source from a function, and pushes its changes", async () => {
        const src = observable.box<string | undefined>("rtsp://cam/a");
        const ent = new TDCamera("ent1", { stream_source: () => src.get() });
        const { subs, requests } = await wsRegistered(ent);
        expect(subs[0].msg.ha_properties).toMatchObject({ stream_source: "rtsp://cam/a", supported_features: ["stream"] });

        runInAction(() => src.set(undefined));
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ stream_source: null, supported_features: [] });
    });

    it("destroy removes it through the integration only", async () => {
        const ent = new TDCamera("ent1");
        const { requests } = await wsRegistered(ent);
        await ent._destroy();
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "camera" }]);
    });

    it("warns on MQTT that the stream options need the integration", async () => {
        const { logs } = await discovered(new TDCamera("uuid:ent1", { stream_source: "rtsp://x", still_image_url: "http://y" }));
        expect(logs).toEqual([{ level: "warn", message: expect.stringMatching(/integration-only options.*stream_source, still_image_url/) }]);
    });
});

describe("TDCamera autoclean", () => {
    it("removing an MQTT camera (eg left behind by a switch to the integration) clears its image topic", async () => {
        const cleaner: Autocleaner = (TDCamera as any)[SymbolAutocleaner];
        const { store, published } = fakeStore();
        await cleaner.destroy_entity({ id: "uuid:ent1", domain: "camera", backend: "mqtt", command_keys: [] }, store as any);
        expect(published).toContainEqual(expect.objectContaining({ topic: `${BASE}/image`, payload: null }));
        expect(published).toContainEqual(expect.objectContaining({ topic: "homeassistant/camera/ent1/config", payload: null }));
    });
});

describe("removed stream_camera autoclean", () => {
    it("removes a 0.8 stream camera the app no longer declares over the websocket backend, from an entry without a backend", async () => {
        const ws = fakeWsStore();
        const storage = memoryStorage();
        const store: any = { ...ws.store, plugin: fakePlugin(), application: { ...ws.store.application, persistedStorage: storage } };
        const key = autoCleanEntitiesKey(store.plugin);
        storage.kv[key] = {
            "door-stream_camera": { uuid: "door", cleaner_key: "td_abstract_entity-stream_camera", cleaner_opts: { id: "door", domain: "camera" } },
        };

        expect(await autocleanEntities(store)).toEqual([]);
        expect(ws.requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: "td-app1-stream_camera-door", domain: "camera" }]);
        expect(storage.kv[key]).toEqual({});
    });

    it("can't be declared", () => {
        expect(Object.values(domain_entities).map((cls: any) => cls.entity_kind)).not.toContain("stream_camera");
    });
});
