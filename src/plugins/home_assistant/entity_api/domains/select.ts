import { comparer } from "mobx";

import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, discoveryPassOptions, requireOneOf } from "./base";

export interface SelectOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** List of options that can be selected. An empty list or a list with a single item is allowed. Change it later with `set_options()` */
    options: string[];
}

type SelectServices = {
    select_option: [option: string];
}

/**
 * Select. `on_select_option` is called when HA picks an option (one of `options`); without a handler it's applied to
 * `state`. Works with both entity backends.
 */
export class TDSelect extends EntityClass<string, SelectServices, SelectOptions> {
    /** The HA domain */
    static domain = "select";

    static { this._defaultAutocleaner(); }

    /** The last `set_options()` didn't reach HA */
    private options_unsent = false;

    /**
     * Change the options that can be selected. HA is updated if the entity is registered, unless they're the same.
     * `state` is left as it is: assign it too if it's no longer one of them.
     */
    async set_options(options: string[]) {
        if (!this.options_unsent && comparer.structural(this.options.options, options)) return;
        (this as { options: TDSelect["options"] }).options = { ...this.options, options: [...options] };
        this.options_unsent = false;
        try {
            await this.reconfigure();
        } catch (ex) {
            this.options_unsent = true;
            throw ex;
        }
    }

    protected optimistic_updates(): OptimisticUpdates<SelectServices> {
        return {
            select_option: (option) => { this.state = option },
        };
    }

    protected service_validators(): ServiceValidators<SelectServices> {
        return {
            select_option: (option) => requireOneOf(option, this.options?.options, "options"),
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "options",
            ]),
        })
        return dd;
    }

    handle_command(payload: any) {
        if (payload == null) return;
        return this.invoke("select_option", [String(payload)]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return {
            ...super.ha_properties(),
            options: this.options?.options ?? [],
            current_option: this.state ?? null,
        };
    }

    protected ws_services(): WsServiceDecoders<SelectServices> {
        return {
            select_option: ({ option }) => [option],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDSelect extends CommandHandlers<SelectServices> { }
