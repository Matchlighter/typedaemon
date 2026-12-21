import { APP_DEVICE_WS, bindFakeStore, fakeStore, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner, autocleanEntities, trackAutocleanEntity } from "../auto_cleaning";
import { HyperWrapper } from "../../../../hypervisor/managed_apps";
import { TDCamera } from "./camera";
import { TDStreamCamera } from "./stream_camera";

const UID = "td-app1-stream_camera-ent1";

describe("TDStreamCamera", () => {
    it("registers on the websocket backend, whatever the `entities` option", () => {
        const ent = new TDStreamCamera("ent1");
        const ws = fakeWsStore();
        (ent as any)._bound_store = { ...ws.store, backend: fakeStore().store.backend };
        expect((ent as any).backend).toBe(ws.store.backend);
    });

    it("registers with the companion integration as a camera with stream and still image properties", async () => {
        const ent = new TDStreamCamera("ent1", { name: "Front Door", still_image_url: "http://cam/still.jpg" });
        ent.setState("rtsp://cam/stream", { fps: 15 });
        const { subs } = await wsRegistered(ent);

        expect(subs).toHaveLength(1);
        expect(subs[0].msg).toEqual({
            type: "typedaemon/entity/register",
            unique_id: UID,
            domain: "camera",
            device: APP_DEVICE_WS,
            available: true,
            ha_properties: {
                name: "Front Door",
                extra_state_attributes: { fps: 15 },
                image: null,
                stream_source: "rtsp://cam/stream",
                still_image_url: "http://cam/still.jpg",
                content_type: null,
                supported_features: ["stream"],
            },
        });
    });

    it("without a stream URL has no stream feature", async () => {
        const { subs } = await wsRegistered(new TDStreamCamera("ent1"));
        expect(subs[0].msg.ha_properties).toMatchObject({
            name: "ent1", stream_source: null, still_image_url: null, supported_features: [],
        });
    });

    it("pushes the full properties when the stream or attributes change", async () => {
        const ent = new TDStreamCamera("ent1");
        const { requests } = await wsRegistered(ent);

        ent.setState("http://cam/live.m3u8", { quality: "hd" });
        await flush();

        expect(requests).toEqual([{
            type: "typedaemon/entity/update",
            unique_id: UID,
            domain: "camera",
            ha_properties: {
                name: "ent1",
                extra_state_attributes: { quality: "hd" },
                image: null,
                stream_source: "http://cam/live.m3u8",
                still_image_url: null,
                content_type: null,
                supported_features: ["stream"],
            },
        }]);
    });

    it("refuses service calls (it has none)", async () => {
        const ent = new TDStreamCamera("ent1");
        const { subs, requests } = await wsRegistered(ent);
        subs[0].callback({ call_id: "c1", service: "turn_on", data: {} });
        await flush();
        expect(requests).toContainEqual(expect.objectContaining({ type: "typedaemon/action/response", call_id: "c1", error: expect.stringMatching(/does not support service/) }));
    });

    it("unlink closes the registration (HA marks it unavailable) and stops pushing updates", async () => {
        const ent = new TDStreamCamera("ent1");
        const { subs, requests } = await wsRegistered(ent);

        await ent.unlink();
        expect(subs[0].unsubscribed).toBe(true);

        ent.setState("rtsp://late");
        await flush();
        expect(requests.filter(r => r.ha_properties)).toEqual([]);
    });

    it("destroy removes the camera from HA", async () => {
        const ent = new TDStreamCamera("ent1");
        const { requests, subs } = await wsRegistered(ent);

        await ent.destroy();
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "camera" }]);
        expect(subs[0].unsubscribed).toBe(true);
    });

    it("autoclean removes a no-longer-declared camera from HA through the websocket backend", async () => {
        const cleaner: Autocleaner = (TDStreamCamera as any)[SymbolAutocleaner];
        // Separate from MQTT cameras
        expect(cleaner.key).not.toEqual((TDCamera as any)[SymbolAutocleaner].key);

        const { store, requests } = await wsRegistered(new TDStreamCamera("ent1"));
        const entry = JSON.parse(JSON.stringify(cleaner.make_entry(Object.assign(new TDStreamCamera("ent1"), { _bound_store: store }))));
        expect(entry.backend).toBe("websocket");

        await cleaner.destroy_entity(entry, store as any);
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "camera" }]);
    });

    it("autoclean cleans up the MQTT camera when a verbatim ('/') id switches to a stream camera", async () => {
        const ws = fakeWsStore();
        const mqtt = fakeStore();
        let saved: Record<string, any> = {};
        const persistedStorage = {
            objectSet: (_key: string, sub: string, v: any) => { saved[sub] = v },
            getValue: () => saved,
            setValue: (_key: string, v: any) => { saved = v },
        };
        // The `entities` option was switched from mqtt to integration: the store still reaches the MQTT backend
        const store: any = {
            ...ws.store,
            backendFor: (kind: string) => kind == "mqtt" ? mqtt.store.backend : ws.store.backend,
            plugin: { [HyperWrapper]: { id: "ha" } }, tracked_entities: new Set(),
            application: { uuid: "app1", persistedStorage },
        };
        const bind = <T>(e: T, backend: any) => { (e as any)._bound_store = { ...store, backend }; return e };

        // Previous run declared an MQTT camera, this one a stream camera, both with the same verbatim uuid
        trackAutocleanEntity(store, bind(new TDCamera("/cam"), mqtt.store.backend));
        const stream = bind(new TDStreamCamera("/cam"), ws.store.backend);
        trackAutocleanEntity(store, stream);
        store.tracked_entities.add(stream);

        await autocleanEntities(store);

        expect(mqtt.published).toContainEqual(expect.objectContaining({ topic: "homeassistant/camera/cam/config", payload: null }));
        expect(ws.requests).toEqual([]);
        expect(Object.values(saved).map(e => e.cleaner_key)).toEqual([(TDStreamCamera as any)[SymbolAutocleaner].key]);
    });
});
