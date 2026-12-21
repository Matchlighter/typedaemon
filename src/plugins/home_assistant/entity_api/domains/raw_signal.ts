import { InvalidServiceCall } from "./base";

/**
 * Types and checks shared by the raw infrared and radio frequency signals (infrared emitters and receivers, radio
 * frequency transmitters).
 */

/** A raw signal: what an infrared or radio frequency emitter transmits, or a receiver picks up */
export interface RawSignal {
    /** Durations in µs: positive for pulses (carrier on), negative for spaces */
    timings: number[];
}

/**
 * A raw signal HA asks an emitter or transmitter to send. Send `timings`, then send it `repeat_count` more times (the
 * repeat count ESPHome's and Broadlink's transmitters take). The same on infrared and radio frequency, so one transmit
 * function can serve both.
 */
export interface RawSignalCommand extends RawSignal {
    /** How many more times to send `timings`, after the first */
    repeat_count: number;
}

export const isInt = (n: unknown): n is number => Number.isInteger(n);

/** Throws `InvalidServiceCall` (`Invalid <what>: ...`) unless `value` is a positive integer */
export function requirePositiveInt(value: unknown, what: string, name: string, unit = ""): asserts value is number {
    if (!isInt(value) || value <= 0) throw new InvalidServiceCall(`Invalid ${what}: ${name} must be a positive integer${unit && ` (${unit})`}, got ${JSON.stringify(value)}`);
}

/** Throws `InvalidServiceCall` (`Invalid <what>: ...`) unless `signal` is a {@link RawSignal} */
export function requireRawSignal(signal: unknown, what: string): asserts signal is RawSignal {
    const timings = (signal as RawSignal)?.timings;
    if (!Array.isArray(timings) || timings.length == 0 || !timings.every(isInt)) {
        throw new InvalidServiceCall(`Invalid ${what}: timings must be a non-empty list of integers (µs), got ${JSON.stringify(timings)}`);
    }
}

/** Throws `InvalidServiceCall` (`Invalid <what>: ...`) unless `command` is a {@link RawSignalCommand} */
export function requireRawSignalCommand(command: unknown, what: string): asserts command is RawSignalCommand {
    requireRawSignal(command, what);
    const { repeat_count } = command as RawSignalCommand;
    if (!isInt(repeat_count) || repeat_count < 0) throw new InvalidServiceCall(`Invalid ${what}: repeat_count must be a non-negative integer, got ${JSON.stringify(repeat_count)}`);
}
