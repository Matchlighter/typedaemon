import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, WsServiceDecoders } from "./base";

export interface NotifyOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
}

type NotifyServices = {
    send_message: [message: string, title?: string];
}

/**
 * Notify. `on_send_message(message, title)` is called when a notification is sent to it from HA. Works with both entity
 * backends. Over MQTT HA only sends the message (no `title`).
 */
export class TDNotify extends EntityClass<boolean, NotifyServices, NotifyOptions> {
    /** The HA domain */
    static domain = "notify";

    static { this._defaultAutocleaner(); }

    // #region MQTT encoding

    handle_command(payload: any) {
        return this.invoke("send_message", [String(payload)]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ws_services(): WsServiceDecoders<NotifyServices> {
        return {
            send_message: ({ message, title }) => title == null ? [message] : [message, title],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDNotify extends CommandHandlers<NotifyServices> { }
