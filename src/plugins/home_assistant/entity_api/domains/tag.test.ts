import { APP_DEVICE_MQTT, APP_DEVICE_WS, BASE, bindFakeStore, fakeWsStore, flush } from "../../../../../test/helpers/entity_api";
import { TDTag } from "./tag";

describe("TDTag MQTT encoding", () => {
    it("discovers on tag domain with only topic, value_template and device", async () => {
        const tag = new TDTag("uuid:ent1", { mqtt: { value_template: "{{ value_json.uid }}" } });
        const { published } = bindFakeStore(tag);
        await (tag as any)._register_in_ha();
        const cfg = published.find(p => p.topic == "homeassistant/tag/ent1/config")!;
        expect(JSON.parse(cfg.payload)).toEqual({
            topic: `${BASE}/stat`,
            value_template: "{{ value_json.uid }}",
            device: APP_DEVICE_MQTT,
        });
    });

    it("subscribes to no command topics", async () => {
        const tag = new TDTag("uuid:ent1");
        const { subscriptions } = bindFakeStore(tag);
        await (tag as any)._register_in_ha();
        expect(Object.keys(subscriptions)).toEqual([]);
    });

    it("scan() publishes the raw tag id and state is never published", async () => {
        const tag = new TDTag("uuid:ent1");
        const { published } = bindFakeStore(tag);
        await (tag as any)._register_in_ha();
        tag.scan("04A1B2");
        const onState = published.filter(p => p.topic == `${BASE}/stat`);
        expect(onState.map(p => p.payload)).toEqual(["04A1B2"]);
    });
});

describe("TDTag websocket encoding", () => {
    function wsTag() {
        const tag = new TDTag("uuid:ent1");
        const ws = fakeWsStore();
        Object.assign(tag, { _bound_store: ws.store });
        return { tag, ...ws };
    }

    it("registers nothing in HA", async () => {
        const { tag, subs, requests } = wsTag();
        await (tag as any)._register_in_ha();
        await tag.reconfigure();
        expect(subs).toEqual([]);
        expect(requests).toEqual([]);
    });

    it("scan() reports the scan with the device, without MQTT", async () => {
        const { tag, requests } = wsTag();
        tag.scan("04A1B2");
        await flush();
        expect(requests).toEqual([expect.objectContaining({ type: "typedaemon/tag/scan", tag_id: "04A1B2", device: APP_DEVICE_WS })]);
    });
});
