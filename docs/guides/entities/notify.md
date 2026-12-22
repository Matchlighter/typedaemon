# Notify

A `notify` entity receives notifications sent to it from HA. Set `on_send_message(message, title)`; without a handler the call fails with an error. Over MQTT HA sends only the message, so `title` is undefined there.

Decorate a method to make it the handler:

```ts
@ha.entity.notify({ id: "alert" })
alert(message: string, title?: string) {
    console.log(title, message);
}
```

Or create it in code:

```ts
const alert = new ha.entity.notify("alert");
alert.on_send_message = (message, title) => console.log(title, message);
ha.registerEntity(alert);
```
