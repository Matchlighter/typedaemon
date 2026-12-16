import { CommandHandlers, EntityClass, EntityOptionsCommon, EntityOptionsCommonW, WsServiceDecoders } from "./base";

export interface SceneOptions extends EntityOptionsCommon, EntityOptionsCommonW {
}

type SceneServices = {
    pressed: [];
}

/** Scene. `on_pressed` is called when HA activates it. Works with both entity backends. */
export class TDScene extends EntityClass<boolean, SceneServices, SceneOptions> {
    /** The HA domain */
    static domain = "scene";

    static { this._defaultAutocleaner(); }

    protected ws_services(): WsServiceDecoders<SceneServices> {
        return {
            // HA's `transition`/`entity_id` arguments aren't passed on: MQTT can't carry them
            pressed: () => [],
        };
    }

    handle_command(payload: any) {
        if (payload == "ON") return this.invoke("pressed", []);
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDScene extends CommandHandlers<SceneServices> { }
