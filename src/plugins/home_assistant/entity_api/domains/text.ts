
import { CommandHandlers, EntityClass, EntityOptionsCommon, HATemplate, InvalidServiceCall, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, requireInRange } from "./base";

export interface TextOptions extends EntityOptionsCommon {
    /** The maximum size of a text being set or received (maximum is 255). */
    max?: number;

    /** The minimum size of a text being set or received. */
    min?: number;

    /** The mode off the text entity. Must be either text or password. */
    mode?: "text" | "password";

    /** A valid regular expression the text being set or received must match with. */
    pattern?: string;

    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: MqttOptionsCommonW & {
        /** Defines a template to generate the payload to send to command_topic. */
        command_template?: HATemplate;
    };
}

type TextServices = {
    set_value: [value: string];
}

/** HA's defaults for the length of a text (its MQTT text's too) */
const DEFAULT_MIN = 0;
const DEFAULT_MAX = 255;

/**
 * Text. `on_set_value` is called when HA sets it (length within `min`..`max`, matching `pattern`); without a handler
 * it's applied to `state`. Works with both entity backends.
 */
export class TDText extends EntityClass<string, TextServices, TextOptions> {
    /** The HA domain */
    static domain = "text";

    static { this._defaultAutocleaner(); }

    protected optimistic_updates(): OptimisticUpdates<TextServices> {
        return {
            set_value: (value) => { this.state = value },
        };
    }

    protected service_validators(): ServiceValidators<TextServices> {
        const o = this.options;
        return {
            set_value: (value) => {
                requireInRange(value.length, "length of the text", o?.min ?? DEFAULT_MIN, o?.max ?? DEFAULT_MAX);
                // Like HA: the pattern has to match from the start of the text
                if (o?.pattern && !new RegExp(`^(?:${o.pattern})`).test(value)) {
                    throw new InvalidServiceCall(`'${value}' doesn't match pattern ${o.pattern}`);
                }
            },
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "min",
                "max",
                "mode",
                "pattern",
            ]),
            ...discoveryPassOptions(this.options?.mqtt, ["command_template"]),
        })
        return dd;
    }

    handle_command(payload: any) {
        if (payload == null) return;
        return this.invoke("set_value", [String(payload)]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        return {
            ...super.ha_properties(),
            ...definedProperties({ mode: o?.mode, pattern: o?.pattern }),
            native_min: o?.min ?? DEFAULT_MIN,
            native_max: o?.max ?? DEFAULT_MAX,
            native_value: this.state ?? null,
        };
    }

    protected ws_services(): WsServiceDecoders<TextServices> {
        return {
            set_value: ({ value }) => [value],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDText extends CommandHandlers<TextServices> { }
