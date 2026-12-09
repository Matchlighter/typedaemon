
import { EntityClass, EntityOptionsCommon, EntityOptionsCommonW, HATemplate, discoveryPassOptions } from "./base";

type ButtonDeviceClass = string;

export interface ButtonOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** The type/class of the button to set the icon in the frontend. The device_class can be null. */
    device_class?: ButtonDeviceClass;
}

export class TDButton extends EntityClass<boolean, {}, ButtonOptions> {
    /** The HA domain */
    static domain = "button";

    static { this._defaultAutocleaner(); }

    /** Called when the button is pressed in HA */
    on_pressed: () => void;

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
        if (payload == "PRESS") this.on_pressed?.();
    }
}
