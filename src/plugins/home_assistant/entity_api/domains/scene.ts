import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, WsServiceDecoders } from "./base";

export interface SceneOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
}

type SceneServices = {
    /** `transition`: seconds, if the activation asked for one (websocket backend only: HA's MQTT scene doesn't send it) */
    pressed: [transition?: number];
}

/** Scene. `on_pressed(transition?)` is called when HA activates it. Works with both entity backends. */
export class TDScene extends EntityClass<boolean, SceneServices, SceneOptions> {
    /** The HA domain */
    static domain = "scene";

    static { this._defaultAutocleaner(); }

    // #region MQTT encoding

    handle_command(payload: any) {
        if (payload == "ON") return this.invoke("pressed", []);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ws_services(): WsServiceDecoders<SceneServices> {
        return {
            // HA's `entity_id` argument isn't passed on (it is this entity)
            pressed: ({ transition }) => transition == null ? [] : [Number(transition)],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDScene extends CommandHandlers<SceneServices> { }
