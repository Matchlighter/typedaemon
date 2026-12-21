import type { EntityBackendKind } from "../backends";
import { CommandHandlers, EntityClass, EntityOptionsCommon, InvalidServiceCall, ServiceValidators, WsServiceDecoders } from "./base";
import { RawSignalCommand, isInt, requirePositiveInt, requireRawSignalCommand } from "./raw_signal";

/** The modulations HA has: rf_protocols' `ModulationType` (HA's transmitters only support those) */
export const RADIO_FREQUENCY_MODULATIONS = ["OOK"] as const;

/** A modulation HA has (see {@link RADIO_FREQUENCY_MODULATIONS}) */
export type RadioFrequencyModulation = typeof RADIO_FREQUENCY_MODULATIONS[number];

/**
 * A radio frequency command HA asks a transmitter to send: the raw signal of whatever protocol HA's caller encoded
 * (Kaku, Somfy RTS, ...), with everything the command carries. `timings` is one transmission: send it `repeat_count`
 * more times (see {@link RawSignalCommand}).
 */
export interface RadioFrequencyCommand extends RawSignalCommand {
    /** Carrier frequency in Hz (eg 433920000). Within one of the transmitter's `frequency_ranges` */
    frequency: number;
    /** Modulation */
    modulation: RadioFrequencyModulation;
    /** Symbol rate in symbols per second, if the protocol has one */
    symbol_rate?: number;
    /** Output power in dBm, if the protocol asks for one */
    output_power?: number;
}

/** Options of `ha.entity.radio_frequency_transmitter` */
export interface RadioFrequencyTransmitterOptions extends EntityOptionsCommon {
    /** The frequencies the transmitter can send on, as `[min, max]` pairs in Hz. HA only offers commands inside them */
    frequency_ranges: [min_hz: number, max_hz: number][];
}

type RadioFrequencyTransmitterServices = {
    send_command: [command: RadioFrequencyCommand];
}

/** Throws `InvalidServiceCall` unless `command` is a {@link RadioFrequencyCommand} */
function requireRadioFrequencyCommand(command: unknown): asserts command is RadioFrequencyCommand {
    const what = "radio frequency command";
    requireRawSignalCommand(command, what);
    const c = command as RadioFrequencyCommand;
    const invalid = (why: string) => new InvalidServiceCall(`Invalid ${what}: ${why}`);
    requirePositiveInt(c.frequency, what, "frequency", "Hz");
    if (!RADIO_FREQUENCY_MODULATIONS.includes(c.modulation)) throw invalid(`modulation must be one of ${JSON.stringify(RADIO_FREQUENCY_MODULATIONS)}, got ${JSON.stringify(c.modulation)}`);
    if (c.symbol_rate != null) requirePositiveInt(c.symbol_rate, what, "symbol_rate");
    if (c.output_power != null && !Number.isFinite(c.output_power)) throw invalid(`output_power must be a number (dBm), got ${JSON.stringify(c.output_power)}`);
}

/**
 * Radio frequency transmitter: HA's RF consumers (eg a fan or blind integration) send commands through it, which
 * `on_send_command` transmits. HA picks a transmitter whose `frequency_ranges` contain the command's frequency.
 * HA keeps the state (the time of the last command); the app doesn't set it.
 *
 * HA's MQTT integration has no radio frequency entity, so this always uses the `integration` entity backend, whatever
 * the HA plugin's `entities` option says.
 */
export class TDRadioFrequencyTransmitter extends EntityClass<never, RadioFrequencyTransmitterServices, RadioFrequencyTransmitterOptions> {
    /** The HA domain */
    static domain = "radio_frequency";
    /** Namespaces the uuid and autoclean entries */
    static entity_kind = "radio_frequency_transmitter";
    /** @internal HA's MQTT has no radio frequency entity */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    /** Refuses invalid `frequency_ranges` */
    protected validate_options() {
        super.validate_options();
        const ranges = this.options?.frequency_ranges;
        if (!Array.isArray(ranges) || ranges.length == 0 || !ranges.every(r => Array.isArray(r) && r.length == 2 && isInt(r[0]) && isInt(r[1]) && 0 < r[0] && r[0] <= r[1])) {
            throw new Error(`Invalid frequency_ranges of '${this.uuid}': must be a non-empty list of [min_hz, max_hz] integer pairs, got ${JSON.stringify(ranges)}`);
        }
    }

    protected service_validators(): ServiceValidators<RadioFrequencyTransmitterServices> {
        return {
            ...super.service_validators(),
            send_command: requireRadioFrequencyCommand,
        };
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return { ...super.ha_properties(), supported_frequency_ranges: this.options.frequency_ranges };
    }

    protected ws_services(): WsServiceDecoders<RadioFrequencyTransmitterServices> {
        return {
            send_command: ({ command }) => [command],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDRadioFrequencyTransmitter extends CommandHandlers<RadioFrequencyTransmitterServices> { }
