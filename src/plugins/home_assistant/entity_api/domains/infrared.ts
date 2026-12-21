import { omitDiscoveryKeys } from "../general";
import { action } from "mobx";
import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommon, ServiceValidators, WsServiceDecoders, parseJsonOrRaw } from "./base";
import { RawSignal, RawSignalCommand, requirePositiveInt, requireRawSignal, requireRawSignalCommand } from "./raw_signal";

/**
 * An infrared command HA asks an emitter to transmit: the raw signal of whatever protocol HA's caller encoded (NEC, Sony,
 * Pronto, ...). `repeat_count` is always 0: HA's infrared encoders put the protocol's repeats (which may differ from
 * its first frame, eg NEC's repeat codes) in `timings` already, so there are none left to send (see
 * {@link RawSignalCommand}).
 */
export interface InfraredCommand extends RawSignalCommand {
    /** Carrier frequency in Hz (eg 38000) */
    modulation: number;
}

/** A signal an infrared receiver picked up */
export interface InfraredSignal extends RawSignal {
    /** Carrier frequency in Hz, if the receiver measures it */
    modulation?: number | null;
}

/** Options of infrared emitters and receivers */
export interface InfraredOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommon> { }

/** Options of infrared emitters */
export interface InfraredEmitterOptions extends InfraredOptions {
    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: MqttOptionsCommon & {
        /** Whether HA publishes commands retained */
        retain?: boolean;
    };
}

type InfraredEmitterServices = {
    send_command: [command: InfraredCommand];
}

/** Throws `InvalidServiceCall` unless `command` is an {@link InfraredCommand} */
function requireInfraredCommand(command: unknown): asserts command is InfraredCommand {
    requireRawSignalCommand(command, "infrared command");
    requirePositiveInt((command as InfraredCommand).modulation, "infrared command", "modulation", "Hz");
}

/**
 * HA's infrared command (`{timings, modulation, repeat_count}`, the same over MQTT and the integration) as the app gets
 * it: HA's `repeat_count` counts the repeats its encoder put in `timings`, so the app's is 0 (see {@link InfraredCommand})
 */
function fromHACommand(command: unknown): InfraredCommand {
    return (command && typeof command == "object" ? { ...command, repeat_count: 0 } : command) as InfraredCommand;
}

/**
 * Infrared emitter: HA's infrared consumers (eg a TV integration) send commands through it, which `on_send_command`
 * transmits. Works with both entity backends. HA keeps the state (the time of the last command); the app doesn't set it.
 *
 * Emitters and receivers are separate classes (not one class with a role option) because they share nothing an app
 * uses: an emitter handles `on_send_command`, a receiver reports with `received()`.
 */
export class TDInfraredEmitter extends EntityClass<never, InfraredEmitterServices, InfraredEmitterOptions> {
    /** The HA domain */
    static domain = "infrared";
    /** Namespaces the uuid and autoclean entries apart from receivers */
    static entity_kind = "infrared_emitter";

    static { this._defaultAutocleaner(); }

    protected service_validators(): ServiceValidators<InfraredEmitterServices> {
        return {
            ...super.service_validators(),
            send_command: requireInfraredCommand,
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        omitDiscoveryKeys(dd, "state_topic", "value_template");
        dd.schema = "emitter";
        return dd;
    }

    handle_command(payload: any) {
        return this.invoke("send_command", [fromHACommand(parseJsonOrRaw(payload))]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return { ...super.ha_properties(), device_class: "emitter" };
    }

    protected ws_services(): WsServiceDecoders<InfraredEmitterServices> {
        return {
            send_command: ({ command }) => [fromHACommand(command)],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDInfraredEmitter extends CommandHandlers<InfraredEmitterServices> { }

/**
 * Infrared receiver: the app reports the signals its hardware picks up with `received()`, which HA hands to its
 * infrared consumers. Works with both entity backends. HA keeps the state (the time of the last signal); the app doesn't
 * set it.
 */
export class TDInfraredReceiver extends EntityClass<never, {}, InfraredOptions> {
    /** The HA domain */
    static domain = "infrared";
    /** Namespaces the uuid and autoclean entries apart from emitters */
    static entity_kind = "infrared_receiver";

    static { this._defaultAutocleaner(); }

    /** Report a received signal to HA. Throws for a malformed signal */
    @action received(signal: InfraredSignal) {
        requireRawSignal(signal, "infrared signal");
        const modulation = signal.modulation ?? null;
        if (modulation !== null) requirePositiveInt(modulation, "infrared signal", "modulation", "Hz");
        const payload: InfraredSignal = { timings: signal.timings, modulation };
        // HA ignores retained signals
        this.fire_in_ha({ signal: payload }, JSON.stringify(payload), { retain: false });
    }

    // #region MQTT encoding

    /** MQTT topic received signals are published to (HA's `state_topic` for receivers); the state topic carries attributes */
    protected get mqtt_fire_topic() {
        return `${this.mqtt_topic}/signal`;
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        omitDiscoveryKeys(dd, "command_topic", "value_template");
        dd.schema = "receiver";
        dd.state_topic = this.mqtt_fire_topic;
        return dd;
    }

    protected command_keys(): string[] {
        return [];
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return { ...super.ha_properties(), device_class: "receiver" };
    }

    // #endregion
}
