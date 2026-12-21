# Remotes

`ha.entity.remote` is an IR/RF blaster or universal remote. Its state is on/off, with `turn_on(activity?)` and `turn_off` handled optimistically when there's no handler. It always uses the integration, whatever the `entities` option says.

- `activity_list`: the activities the remote can run. Enables HA's activity feature, `turn_on`'s `activity` (checked against the list), and the `current_activity` property you set on the entity.
- `on_send_command(command, { device, num_repeats, delay_secs, hold_secs })`: `command` is a list of command names; the options are only present if the caller set them. Without a handler the call fails.
- `on_learn_command({ device, command, command_type, alternative, timeout })` and `on_delete_command(command, { device })`: HA only offers learning and deleting if the handler is set when the entity registers.

```ts
const tv = new ha.entity.remote("tv", { activity_list: ["Watch TV", "Listen"] });
tv.on_send_command = (commands, { device } = {}) => blaster.send(device, commands);
tv.on_learn_command = ({ command }) => blaster.learn(command);
await ha.registerEntity(tv, { auto_clean: true });
tv.current_activity = "Listen";
```

Decorating a method makes it the `send_command` handler:

```ts
@ha.entity.remote({ id: "tv", activity_list: ["Watch TV", "Listen"] })
send(commands: string[], { device }: RemoteSendCommandOptions = {}) {
    blaster.send(device, commands);
}
```
