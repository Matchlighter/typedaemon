# To-do lists

`ha.entity.todo` shows a list of items in HA. Its `state` is the items (`{ uid, summary, status?, due?, description? }`). HA's own state, the number of items that need action, follows the list, so you never set it. Assign a new list or change it in place; it is observable. Items are checked: a missing `uid` or `summary`, an unknown `status`, a `due` that isn't a date or a datetime with a zone, or a repeated `uid` throws a `TypeError`.

HA's commands go to `on_create_todo_item(item)` (a new item without a `uid`), `on_update_todo_item(item)`, `on_delete_todo_items(uids)` and `on_move_todo_item(uid, previous_uid)`. HA offers a command only if its handler is set when the entity registers. Setting `on_create_todo_item` or `on_update_todo_item` also lets HA set due dates, due datetimes and descriptions.

There are no optimistic updates: a handler changes the list itself, and HA shows what the list then holds. The app assigns the `uid`, and it can refuse or alter a change.

```ts
const list = new ha.entity.todo("chores");
list.state = [{ uid: "1", summary: "Mow", due: "2026-12-20" }];
list.on_create_todo_item = (item) => { list.state = [...list.state, { ...item, uid: crypto.randomUUID() }]; };
list.on_delete_todo_items = (uids) => { list.state = list.state.filter(i => !uids.includes(i.uid)); };
await ha.registerEntity(list, { persist_state: true });
```
