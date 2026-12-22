import { ENTITY_ENCODINGS, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDTodoList, TodoItem } from "./todo";

const SERVICES = ["create_todo_item", "update_todo_item", "delete_todo_items", "move_todo_item"] as const;

const ITEMS: TodoItem[] = [
    { uid: "1", summary: "Mow", due: "2026-12-20" },
    { uid: "2", summary: "Rake", status: "completed", description: "Front yard" },
];

/** What HA gets for `ITEMS` */
const ITEMS_FOR_HA = [
    { uid: "1", summary: "Mow", status: "needs_action", due: "2026-12-20" },
    { uid: "2", summary: "Rake", status: "completed", description: "Front yard" },
];

const connect = ENTITY_ENCODINGS.websocket;

describe("TDTodoList websocket encoding", () => {
    it("is always created through the integration: HA's MQTT has no to-do platform", () => {
        expect(TDTodoList.backend).toBe("websocket");
        expect(TDTodoList.domain).toBe("todo");
    });

    it("sends an empty list without features", async () => {
        const { subs } = await wsRegistered(new TDTodoList("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, todo_items: [], supported_features: [] });
    });

    it("sends the items with HA's defaults, and follows changes to the list", async () => {
        const list = new TDTodoList("ent1");
        list.state = ITEMS;
        const { subs, requests } = await wsRegistered(list);
        expect(subs[0].msg.ha_properties.todo_items).toEqual(ITEMS_FOR_HA);

        list.state = [...ITEMS, { uid: "3", summary: "Sweep" }];
        await flush();
        expect(requests.pop().ha_properties.todo_items).toHaveLength(3);

        // In-place changes too
        list.state[2].summary = "Sweep the porch";
        list.state.pop();
        await flush();
        expect(requests.pop().ha_properties.todo_items).toEqual(ITEMS_FOR_HA);
    });

    it("sends due dates as ISO 8601 text", async () => {
        const list = new TDTodoList("ent1");
        list.state = [{ uid: "1", summary: "Call", due: new Date("2026-12-20T09:30:00Z") }, { uid: "2", summary: "Mail", due: "2026-12-21T10:00:00+01:00" }];
        const { subs } = await wsRegistered(list);
        expect(subs[0].msg.ha_properties.todo_items.map((i: any) => i.due)).toEqual(["2026-12-20T09:30:00.000Z", "2026-12-21T10:00:00+01:00"]);
    });

    it("offers each item command only with its handler", async () => {
        const features = async (handlers: readonly string[]) => {
            const list = new TDTodoList("ent1");
            for (const h of handlers) (list as any)[`on_${h}`] = () => { };
            return (await wsRegistered(list)).subs[0].msg.ha_properties.supported_features;
        };
        expect(await features(["delete_todo_items"])).toEqual(["delete_todo_item"]);
        expect(await features(["move_todo_item"])).toEqual(["move_todo_item"]);
        expect(await features(["create_todo_item"])).toEqual(["create_todo_item", "set_due_date_on_item", "set_due_datetime_on_item", "set_description_on_item"]);
        expect(await features(["update_todo_item"])).toEqual(["update_todo_item", "set_due_date_on_item", "set_due_datetime_on_item", "set_description_on_item"]);
        expect(await features(SERVICES)).toEqual([
            "create_todo_item", "delete_todo_item", "update_todo_item", "move_todo_item",
            "set_due_date_on_item", "set_due_datetime_on_item", "set_description_on_item",
        ]);
    });

    it("sends the items of a decorated accessor, not this.state", async () => {
        const list = new TDTodoList("ent1");
        (list as any).getState = () => ITEMS;
        const { subs } = await wsRegistered(list);
        expect(subs[0].msg.ha_properties.todo_items).toEqual(ITEMS_FOR_HA);
    });

    it("survives a JSON round trip of the items, as a persisted state does", async () => {
        const list = new TDTodoList("ent1");
        list.state = [{ uid: "0", summary: "Call", due: new Date("2026-12-20T09:30:00Z"), status: "completed" }, ...ITEMS];
        const { subs } = await wsRegistered(list);

        const restored = new TDTodoList("ent1");
        restored.setState(JSON.parse(JSON.stringify(list.state)));
        expect((await wsRegistered(restored)).subs[0].msg.ha_properties.todo_items).toEqual(subs[0].msg.ha_properties.todo_items);
    });
});

describe("TDTodoList item validation", () => {
    const BAD: [string, any][] = [
        ["a missing summary", { uid: "1" }],
        ["an empty summary", { uid: "1", summary: "" }],
        ["a missing uid", { summary: "Mow" }],
        ["an unknown status", { uid: "1", summary: "Mow", status: "maybe" }],
        ["a due that isn't a date", { uid: "1", summary: "Mow", due: "soon" }],
        ["an invalid Date", { uid: "1", summary: "Mow", due: new Date("nope") }],
        ["a due datetime without a zone", { uid: "1", summary: "Mow", due: "2026-12-20T09:30:00" }],
        ["a non-text description", { uid: "1", summary: "Mow", description: 5 }],
        ["a non-object item", "Mow"],
        ["a due day that doesn't exist", { uid: "1", summary: "Mow", due: "2026-02-30" }],
        ["a due datetime at hour 24", { uid: "1", summary: "Mow", due: "2026-12-20T24:00:00Z" }],
    ];

    it.each(BAD)("refuses %s", (_title, item) => {
        const list = new TDTodoList("ent1");
        expect(() => { list.state = [item] }).toThrow(TypeError);
    });

    it("refuses duplicate uids and a list that isn't one", () => {
        const list = new TDTodoList("ent1");
        expect(() => { list.state = [{ uid: "1", summary: "A" }, { uid: "1", summary: "B" }] }).toThrow(TypeError);
        expect(() => { list.state = "Mow" as any }).toThrow(TypeError);
        list.state = undefined as any;
        list.state = [];
    });

    it("refuses invalid items of a decorated accessor, keeping the last good ones", () => {
        const list = new TDTodoList("ent1");
        expect(() => list.applyDecoratedValue([{ uid: "1", summary: "Mow", due: "soon" }])).toThrow(/not a valid to-do item/);
        expect(list.state).toBeUndefined();
    });
});

describe("TDTodoList commands over websocket", () => {
    it.each([
        ["create_todo_item", { item: { summary: "Sweep", status: "needs_action", due: "2026-12-24" } }, [{ summary: "Sweep", status: "needs_action", due: "2026-12-24" }]],
        ["update_todo_item", { item: { uid: "2", summary: "Rake", status: "needs_action", description: "Back" } }, [{ uid: "2", summary: "Rake", status: "needs_action", description: "Back" }]],
        ["delete_todo_items", { uids: ["1", "2"] }, [["1", "2"]]],
        ["move_todo_item", { uid: "2", previous_uid: "1" }, ["2", "1"]],
        ["move_todo_item", { uid: "2" }, ["2", null]],
    ])("%s calls its handler", async (service, data, args) => {
        const list = new TDTodoList("uuid:ent1");
        const calls = recordHandlers(list, SERVICES);
        expect(await (await connect(list))({ mqtt: [], ws: [service, data] })).toEqual([]);
        expect(calls).toEqual([[service, args]]);
    });

    it("lets a handler update the list, which HA then reads", async () => {
        const list = new TDTodoList("uuid:ent1");
        list.state = ITEMS;
        list.on_create_todo_item = (item) => { list.state = [...list.state, { ...item, uid: "3" }] };
        const ctx = await wsRegistered(list);
        ctx.subs[0].callback({ call_id: "c1", service: "create_todo_item", data: { item: { summary: "Sweep", status: "needs_action" } } });
        await flush();
        expect(ctx.requests.find(r => r.type == "typedaemon/action/response" && r.call_id == "c1")).not.toHaveProperty("error");
        expect(ctx.requests.filter(r => r.ha_properties).pop().ha_properties.todo_items.at(-1)).toEqual({ uid: "3", summary: "Sweep", status: "needs_action" });
    });

    it("doesn't change the list itself: without a handler the call is refused", async () => {
        const list = new TDTodoList("uuid:ent1");
        list.state = ITEMS;
        const errors = await (await connect(list))({ mqtt: [], ws: ["delete_todo_items", { uids: ["1"] }] });
        expect(errors).toEqual([expect.stringMatching(/No on_delete_todo_items handler/)]);
        expect(list.state).toHaveLength(2);
    });

    it("refuses an item from HA that isn't one", async () => {
        const list = new TDTodoList("uuid:ent1");
        const calls = recordHandlers(list, SERVICES);
        const errors = await (await connect(list))({ mqtt: [], ws: ["create_todo_item", { item: { status: "needs_action" } }] });
        expect(errors).toEqual([expect.stringMatching(/not a valid to-do item/)]);
        expect(calls).toEqual([]);
    });
});
