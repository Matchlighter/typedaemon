import type { EntityBackendKind } from "../backends";
import { dateOrDatetimeText } from "./date_text";
import { CommandHandlers, EntityClass, EntityOptionsCommon, InvalidServiceCall, WsServiceDecoders } from "./base";

/** Status of a to-do item */
export type TodoItemStatus = "needs_action" | "completed";

const STATUSES: readonly TodoItemStatus[] = ["needs_action", "completed"];

/** An item of a {@link TDTodoList} */
export interface TodoItem {
    /** Identifies the item in HA. Unique in the list; assigned by the app */
    uid: string;
    summary: string;
    /** Default: `needs_action` */
    status?: TodoItemStatus;
    /**
     * When the item is due: a date (`"2026-12-24"`, or a `Date`, which is a point in time) or a datetime with a zone
     * (`"2026-12-24T09:30:00+01:00"`). A list may mix both. Text, so the items survive a JSON round trip
     */
    due?: string | Date;
    description?: string;
}

/** An item HA asks the app to create: HA doesn't assign the `uid`, the app does */
export type NewTodoItem = Omit<TodoItem, "uid">;

export interface TodoListOptions extends EntityOptionsCommon { }

export type TodoListServices = {
    create_todo_item: [item: NewTodoItem];
    update_todo_item: [item: TodoItem];
    delete_todo_items: [uids: string[]];
    /** `previous_uid`: the item the moved one goes after; `null` moves it to the top */
    move_todo_item: [uid: string, previous_uid: string | null];
}

/**
 * `item` as HA's JSON (defaults applied, dates as text); throws a `TypeError` if it isn't an item.
 * `uid` is `false` for items HA asks to create, which have none.
 */
function checkItem(item: any, uid: boolean): Record<string, string> {
    const bad = (why: string) => new TypeError(`${JSON.stringify(item)} is not a valid to-do item: ${why}`);
    if (item == null || typeof item != "object") throw bad("not an object");
    if (typeof item.summary != "string" || !item.summary) throw bad("summary must be non-empty text");
    if (uid && (typeof item.uid != "string" || !item.uid)) throw bad("uid must be non-empty text");
    const status = item.status ?? "needs_action";
    if (!STATUSES.includes(status)) throw bad(`status '${status}' isn't one of ${STATUSES.join(", ")}`);
    const out: Record<string, string> = { ...(uid && { uid: item.uid }), summary: item.summary, status };
    if (item.due != null) {
        const due = dateOrDatetimeText(item.due);
        if (due === undefined) throw bad("due must be a date or a datetime with a zone");
        out.due = due;
    }
    if (item.description != null) {
        if (typeof item.description != "string") throw bad("description must be text");
        out.description = item.description;
    }
    return out;
}

/** HA's JSON for each of `items` (`undefined` is an empty list); throws a `TypeError` for anything but a list of valid items with unique uids */
function checkItems(items: unknown): Record<string, string>[] {
    if (items == null) return [];
    if (!Array.isArray(items)) throw new TypeError(`${JSON.stringify(items)} is not a list of to-do items`);
    const checked = items.map(i => checkItem(i, true));
    const uids = new Set<string>();
    for (const { uid } of checked) {
        if (uids.has(uid)) throw new TypeError(`Duplicate to-do item uid '${uid}'`);
        uids.add(uid);
    }
    return checked;
}

/** Decode an item HA sends */
function decodeItem(data: Record<string, any>, uid: boolean) {
    try {
        return checkItem(data.item, uid) as unknown as TodoItem;
    } catch (ex) {
        throw new InvalidServiceCall(ex.message);
    }
}

/**
 * To-do list. `state` is the list's items (`TodoItem[]`), which HA shows; HA's own state is the number of items that
 * need action, so it follows the list. Assign a new list or change it in place: it's observable. Items are validated
 * (a `TypeError` when assigned, or when sent for a list changed in place or provided by a decorated accessor).
 * Persisted state is restored through `state`, so dates may come back as text (`due`).
 *
 * HA's to-do commands call the matching handler: `on_create_todo_item(item)` (a new item without a `uid`),
 * `on_update_todo_item(item)`, `on_delete_todo_items(uids)` and `on_move_todo_item(uid, previous_uid)`. HA offers a command
 * only if its handler is set when the entity registers; setting `on_create_todo_item` or `on_update_todo_item` also
 * offers `due` dates, datetimes and descriptions.
 *
 * Handlers change the list themselves: there are no optimistic updates. An item needs a `uid` and the app is the one that
 * can assign it, an app may refuse or alter a change (it may be a mirror of another service's list), and HA reads the
 * result back from the list, so a handler that doesn't update `state` leaves HA showing the old list.
 *
 * Always uses the `integration` entity backend, whatever the HA plugin's `entities` option says: HA's MQTT has no
 * to-do platform.
 */
export class TDTodoList extends EntityClass<TodoItem[], TodoListServices, TodoListOptions> {
    /** The HA domain */
    static domain = "todo";
    /** @internal HA's MQTT has no to-do platform */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    /** Throws a `TypeError` if `value` isn't a list of valid items with unique uids */
    protected checkState(value: TodoItem[]) {
        checkItems(value);
        return super.checkState(value);
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const features: string[] = [];
        if (this.on_create_todo_item) features.push("create_todo_item");
        if (this.on_delete_todo_items) features.push("delete_todo_item");
        if (this.on_update_todo_item) features.push("update_todo_item");
        if (this.on_move_todo_item) features.push("move_todo_item");
        if (this.on_create_todo_item || this.on_update_todo_item) {
            features.push("set_due_date_on_item", "set_due_datetime_on_item", "set_description_on_item");
        }
        return {
            ...super.ha_properties(),
            // As HA's JSON (dates as text)
            todo_items: checkItems(this.getState()),
            supported_features: features,
        };
    }

    protected ws_services(): WsServiceDecoders<TodoListServices> {
        return {
            ...super.ws_services(),
            create_todo_item: (data) => [decodeItem(data, false)],
            update_todo_item: (data) => [decodeItem(data, true)],
            delete_todo_items: ({ uids }) => {
                if (!Array.isArray(uids) || uids.some(u => typeof u != "string")) throw new InvalidServiceCall("uids must be a list of text");
                return [uids];
            },
            move_todo_item: ({ uid, previous_uid }) => {
                if (typeof uid != "string" || (previous_uid != null && typeof previous_uid != "string")) throw new InvalidServiceCall("uid and previous_uid must be text");
                return [uid, previous_uid ?? null];
            },
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDTodoList extends CommandHandlers<TodoListServices> { }
