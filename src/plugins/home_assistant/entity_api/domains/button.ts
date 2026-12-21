import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, WsServiceDecoders, definedProperties, discoveryPassOptions } from "./base";

type ButtonDeviceClass = string;

export interface ButtonOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** The type/class of the button to set the icon in the frontend. The device_class can be null. */
    device_class?: ButtonDeviceClass;
}

type ButtonServices = {
    pressed: [];
}

/** Button. `on_pressed` is called when it's pressed in HA. Works with both entity backends. */
export class TDButton extends EntityClass<boolean, ButtonServices, ButtonOptions> {
    /** The HA domain */
    static domain = "button";

    static { this._defaultAutocleaner(); }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "device_class",
            ]),
        })
        return dd;
    }

    handle_command(payload: any) {
        if (payload == "PRESS") return this.invoke("pressed", []);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return {
            ...super.ha_properties(),
            ...definedProperties({ device_class: this.options?.device_class }),
        };
    }

    protected ws_services(): WsServiceDecoders<ButtonServices> {
        return {
            pressed: () => [],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDButton extends CommandHandlers<ButtonServices> { }
