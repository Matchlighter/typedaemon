
import { BooleanEntityClass, CommandHandlers, EntityOptionsCommon, EntityOptionsCommonW, HATemplate, OptimisticUpdates, WsServiceDecoders, definedProperties, discoveryPassOptions, parseOnOff } from "./base";

type SwitchDeviceClass = string;

export interface SwitchOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** The type/class of the switch to set the icon in the frontend. The device_class can be null. */
    device_class?: SwitchDeviceClass;

    // /* The payload that represents off state. If specified, will be used for both comparing to the value in the state_topic (see value_template and state_off for details) and sending as off command to the command_topic. */
    // payload_off?: string;

    // /* The payload that represents on state. If specified, will be used for both comparing to the value in the state_topic (see value_template and state_on for details) and sending as on command to the command_topic. */
    // payload_on?: string;

    // /**
    //  * The payload that represents the off state. Used when value that represents off state in the state_topic is different from value that should be sent to the command_topic to turn the device off.
    //  * Default: payload_off if defined, else OFF
    //  */
    // state_off?: string;

    // /**
    //  * The payload that represents the on state. Used when value that represents on state in the state_topic is different from value that should be sent to the command_topic to turn the device on.
    //  * Default: payload_on if defined, else ON
    //  */
    // state_on?: string;

    // /* Defines a template to extract device’s state from the state_topic. To determine the switches’s state result of this template will be compared to state_on and state_off. */
    // value_template?: HATemplate;
}

type SwitchServices = {
    turn_on: [];
    turn_off: [];
}

/**
 * Switch. State is boolean (on/off). Commands from HA call `on_turn_on`/`on_turn_off`; when a handler isn't set
 * the command is applied optimistically. Works with both entity backends.
 */
export class TDSwitch extends BooleanEntityClass<SwitchServices, SwitchOptions> {
    /** The HA domain */
    static domain = "switch";

    static { this._defaultAutocleaner(); }

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "device_class",
            ]),
        })
        return dd;
    }

    protected optimistic_updates(): OptimisticUpdates<SwitchServices> {
        return {
            turn_on: () => { this.state = true },
            turn_off: () => { this.state = false },
        };
    }

    protected ha_properties() {
        return {
            ...super.ha_properties(),
            ...definedProperties({ device_class: this.options?.device_class }),
            is_on: this.state ?? null,
        };
    }

    protected ws_services(): WsServiceDecoders<SwitchServices> {
        return {
            turn_on: () => [],
            turn_off: () => [],
        };
    }

    handle_command(payload: any) {
        const on = parseOnOff(payload);
        if (on == null) return;
        return this.invoke(on ? "turn_on" : "turn_off", []);
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDSwitch extends CommandHandlers<SwitchServices> { }
