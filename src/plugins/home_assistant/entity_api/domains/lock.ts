
import { CommandHandlers, EntityClass, EntityOptionsCommon, HATemplate, MqttEntityOptions, MqttOptionsCommonW, WsServiceDecoders, definedProperties, discoveryPassOptions, parseJsonOrRaw } from "./base";

export interface LockOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** A regular expression to validate a supplied code when it is set during the service call to open, lock or unlock the MQTT lock. */
    code_format?: string;

    // /** The payload that represents the available state. */
    // payload_available?: string;

    // /** The payload sent to the lock to lock it. */
    // payload_lock?: string;

    // /** The payload that represents the unavailable state. */
    // payload_not_available?: string;

    // /** The payload sent to the lock to unlock it. */
    // payload_unlock?: string;

    // /** The payload sent to the lock to open it. */
    // payload_open?: string;

    // /** A special payload that resets the state to unknown when received on the state_topic. */
    // payload_reset?: string;

    // /** The payload sent to state_topic by the lock when it’s jammed. */
    // state_jammed?: string;

    // /** The payload sent to state_topic by the lock when it’s locked. */
    // state_locked?: string;

    // /** The payload sent to state_topic by the lock when it’s locking. */
    // state_locking?: string;

    // /** The payload sent to state_topic by the lock when it’s unlocked. */
    // state_unlocked?: string;

    // /** The payload sent to state_topic by the lock when it’s unlocking. */
    // state_unlocking?: string;
}

/** State of a `lock` */
export type LockState = "locked" | "unlocked" | "locking" | "unlocking" | "jammed" | "open" | "opening";

/** Each handler gets the code the user entered, if the lock has a `code_format` */
type LockServices = {
    lock: [code?: string];
    unlock: [code?: string];
    open: [code?: string];
}

/** MQTT payloads HA sends for each service */
const COMMANDS = { LOCK: "lock", UNLOCK: "unlock", OPEN: "open" } as const;

/**
 * Lock. Commands from HA call the matching `on_*` handler; update `state` from them (or let the device do so) to
 * reflect the result. Commands without a handler fail. HA offers `open` only if `on_open` is set when the entity
 * registers. Works with both entity backends.
 */
export class TDLock extends EntityClass<LockState, LockServices, LockOptions> {
    /** The HA domain */
    static domain = "lock";

    static { this._defaultAutocleaner(); }

    /** Whether HA should offer `open` */
    private get supports_open() {
        return typeof this.on_open == "function";
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            // Enables HA's open service; the payload is the one `handle_command` accepts
            ...(this.supports_open ? { payload_open: "OPEN" } : {}),
            // HA collects a code only with a code_format; then send it along as JSON (`handle_command` reads both)
            ...(this.options?.code_format ? { command_template: '{"command": "{{ value }}", "code": {{ code | tojson }}}' } : {}),
            ...discoveryPassOptions(this.options, [
                "code_format",
            ]),
        })
        return dd;
    }

    protected _serializeState(state: LockState) {
        return state?.toUpperCase();
    }

    handle_command(payload: any) {
        // `LOCK`, or `{"command": "LOCK", "code": ...}` with a code_format
        const p = parseJsonOrRaw(payload);
        const { command, code } = typeof p == "object" && p != null ? p : { command: p, code: undefined };
        const service = COMMANDS[command as keyof typeof COMMANDS];
        if (service) return this.invoke(service, withCode(code));
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const state = this.state;
        const is = (s: LockState) => state == null ? null : state == s;
        return {
            ...super.ha_properties(),
            ...definedProperties({ code_format: this.options?.code_format }),
            is_locked: is("locked"),
            is_locking: is("locking"),
            is_unlocking: is("unlocking"),
            is_jammed: is("jammed"),
            is_open: is("open"),
            is_opening: is("opening"),
            supported_features: this.supports_open ? ["open"] : [],
        };
    }

    protected ws_services(): WsServiceDecoders<LockServices> {
        return {
            lock: ({ code }) => withCode(code),
            unlock: ({ code }) => withCode(code),
            open: ({ code }) => withCode(code),
        };
    }

    // #endregion
}

function withCode(code: unknown): [code?: string] {
    return code == null ? [] : [String(code)];
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDLock extends CommandHandlers<LockServices> { }
