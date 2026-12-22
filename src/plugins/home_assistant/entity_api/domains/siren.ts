import { useStateValueTemplate } from "../general";
import { BooleanEntityClass, CommandHandlers, EntityOptionsCommon, InvalidServiceCall, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, discoveryPassOptions, parseJsonOrRaw, parseOnOff, requireFeature, requireOneOf } from "./base";

export interface SirenOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** List of available tones. Enables `tone` support and the `tone` attribute. */
    available_tones?: string[];

    /** Enables the `duration` turn-on parameter and attribute. HA default: true */
    support_duration?: boolean;

    /** Enables the `volume_set` turn-on parameter and `volume_level` attribute. HA default: true */
    support_volume_set?: boolean;
}

/** Turn-on parameters HA includes in the default JSON command, mirrored as attributes */
const TURN_ON_PARAMS = ["tone", "duration", "volume_level"] as const;

/** Turn-on parameters of a `siren` */
export interface SirenTurnOnParams { tone?: string, duration?: number, volume_level?: number }

type SirenServices = {
    turn_on: [params?: SirenTurnOnParams];
    turn_off: [];
}

/**
 * Siren. Commands from HA call `on_turn_on(params)`/`on_turn_off()`; without a handler the state is set optimistically
 * and the turn-on parameters (`tone`, `duration`, `volume_level`) are exposed as attributes. Works with both entity backends.
 * Over MQTT uses HA's default command format: `{"state":"ON","tone":..,"duration":..,"volume_level":..}`
 * (plain `ON`/`OFF` also accepted).
 */
export class TDSiren extends BooleanEntityClass<SirenServices, SirenOptions> {
    /** The HA domain */
    static domain = "siren";

    static { this._defaultAutocleaner(); }

    protected optimistic_updates(): OptimisticUpdates<SirenServices> {
        return {
            ...super.optimistic_updates(),
            turn_on: (params) => this.setState(true, { ...this.appAttrs(), ...params }),
            turn_off: () => this.setState(false, this.appAttrs()),
        };
    }

    /** `state_attrs` without the turn-on parameters an optimistic turn_on exposed */
    private appAttrs() {
        const attrs = { ...this.state_attrs };
        for (const k of TURN_ON_PARAMS) delete attrs[k];
        return attrs;
    }

    protected service_validators(): ServiceValidators<SirenServices> {
        return {
            ...super.service_validators(),
            turn_on: (params) => {
                if (params?.tone != null) {
                    requireFeature(this.options?.available_tones?.length, "tones");
                    requireOneOf(params.tone, this.options!.available_tones, "siren's available tones");
                }
                if (params?.duration != null) requireFeature(this.options?.support_duration ?? true, "duration");
                if (params?.volume_level != null) {
                    requireFeature(this.options?.support_volume_set ?? true, "volume");
                    if (!(params.volume_level >= 0 && params.volume_level <= 1)) {
                        throw new InvalidServiceCall(`volume_level must be in 0..1, got ${params.volume_level}`);
                    }
                }
            },
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        useStateValueTemplate(dd);
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "available_tones",
                "support_duration",
                "support_volume_set",
            ]),
        })
        return dd;
    }

    handle_command(payload: any) {
        // JSON `{"state", ...params}` or plain ON/OFF; malformed JSON is ignored
        const p = parseJsonOrRaw(payload);
        const params: Record<string, any> = typeof p == "object" ? p : {};
        const on = parseOnOff(typeof p == "object" ? p.state : p);
        if (on === true) {
            return this.invoke("turn_on", [pickTurnOnParams(params)]);
        } else if (on === false) {
            return this.invoke("turn_off", []);
        }
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const features = ["turn_on", "turn_off"];
        const props: Record<string, any> = { ...super.ha_properties(), is_on: this.state ?? null };
        if (o?.available_tones?.length) {
            features.push("tones");
            props.available_tones = o.available_tones;
        }
        if (o?.support_volume_set ?? true) features.push("volume_set");
        if (o?.support_duration ?? true) features.push("duration");
        props.supported_features = features;
        return props;
    }

    protected ws_services(): WsServiceDecoders<SirenServices> {
        return {
            turn_on: (data) => [pickTurnOnParams(data)],
            turn_off: () => [],
        };
    }

    // #endregion
}

function pickTurnOnParams(data: Record<string, any>): SirenTurnOnParams {
    const params: Record<string, any> = {};
    for (const k of TURN_ON_PARAMS) if (data[k] !== undefined) params[k] = data[k];
    return params;
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDSiren extends CommandHandlers<SirenServices> { }
