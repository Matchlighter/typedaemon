import { current } from "../../../hypervisor/current";
import type { ApplicationInstance } from "../../../hypervisor/application_instance";

/** A device described as a plain object, in HA's MQTT discovery `device` schema. Sent to HA as is */
export interface TDDeviceInfo {
    /** A link to the webpage that can manage the configuration of this device. Can be either an HTTP or HTTPS link. */
    configuration_url?: string;

    /** A list of connections of the device to the outside world as a list of tuples [connection_type, connection_identifier]. For example the MAC address of a network interface: "connections": [["mac", "02:5b:26:a8:dc:12"]]. */
    connections?: [string, string][];

    /** A list of IDs that uniquely identify the device. For example a serial number. */
    identifiers?: string | string[];

    /** The manufacturer of the device. */
    manufacturer?: string;

    /** The model of the device. */
    model?: string;

    /** The name of the device. */
    name?: string;

    /** The firmware version of the device. */
    sw_version?: string;
}

/** HA's kind of device: `"service"` (a software service, listed under Services) or `"device"` (a regular device) */
export type DeviceEntryType = "service" | "device";

/** Options of `new ha.device(key, options)` */
export interface TDDeviceOptions extends Omit<TDDeviceInfo, "identifiers"> {
    /**
     * Identifiers used as given, shared with any other device (of any app instance) that names them: HA merges devices
     * that share an identifier. TypeDaemon always adds `td-<app uuid>-dev-<key>`, so this is rarely needed.
     */
    identifiers?: string | string[];

    /** Identifiers scoped to the app instance: each is sent as `td-<app uuid>-<value>` (eg `scoped_identifiers: [config.serial]`) */
    scoped_identifiers?: string | string[];

    /** Default `"device"` */
    entry_type?: DeviceEntryType;

    /**
     * The device this one is connected through. Default: the app's service device (`ha.application_device`) for a regular
     * device, none for a service. `null` for none.
     */
    via_device?: TDDevice | null;
}

/** The `device` option of an entity: a device, a plain description, or the app's built-in `"service"` or `"device"` */
export type EntityDeviceOption = TDDevice | TDDeviceInfo | DeviceEntryType;

const asList = (v: string | string[] | undefined) => v == null ? [] : [v].flat();

/**
 * A Home Assistant device that entities can belong to: `new ha.device("pump", { name: "Pump" })`, then pass it as an
 * entity's `device` option. Create it in the app's code (module level, decorator options, constructor), where it binds
 * to the app instance: its identifiers are scoped to that instance (see {@link TDDeviceOptions}).
 */
export class TDDevice implements TDDeviceInfo {
    constructor(key: string, options: TDDeviceOptions = {}) {
        const app = current.application;
        if (!app) throw new Error("ha.device() must be created in an app");
        const { identifiers, scoped_identifiers, entry_type, via_device, ...info } = options;
        Object.assign(this, info);
        this.identifiers = [
            this.ownIdentifier(app, key),
            ...asList(scoped_identifiers).map(v => `td-${app.uuid}-${v}`),
            ...asList(identifiers),
        ];
        this.entry_type = entry_type ?? "device";
        this.via_device = via_device !== undefined ? via_device : this.entry_type == "device" ? applicationDevice(app) : null;
    }

    /**
     * @internal A device from a plain description (an entity's `device` option), as it was before devices were keyed:
     * its fields and identifiers as given, no kind unless it names one (HA then keeps the device's kind), and no parent
     * unless it names one (eg spread from a device)
     */
    static _fromInfo(info: TDDeviceInfo): TDDevice {
        const { identifiers, entry_type, via_device, ...rest } = info as TDDeviceInfo & Partial<Pick<TDDevice, "entry_type" | "via_device">>;
        return Object.assign(Object.create(TDDevice.prototype), rest, {
            identifiers: asList(identifiers),
            entry_type,
            via_device: via_device ?? null,
        });
    }

    /** The identifier TypeDaemon adds, scoped to the app instance and `key` */
    protected ownIdentifier(app: ApplicationInstance, key: string) {
        return `td-${app.uuid}-dev-${key}`;
    }

    configuration_url?: string;
    connections?: [string, string][];
    manufacturer?: string;
    model?: string;
    name?: string;
    sw_version?: string;

    /** All identifiers: TypeDaemon's own one first, then the scoped ones, then the given ones */
    readonly identifiers: string[];
    /** Unset only on a device from a plain description that names none: HA keeps the device's kind */
    readonly entry_type?: DeviceEntryType;
    /** The parent device. A string only on a device from a plain description: the parent's identifier, which only MQTT sends */
    readonly via_device: TDDevice | string | null;

    /** The device's HA fields: everything but `entry_type` and `via_device` */
    private info(): Record<string, any> {
        const { entry_type, via_device, ...info } = this;
        return Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined));
    }

    /** @internal The websocket (integration) encoding: `via_device` as the parent's own encoding (so the integration can create it first) */
    _wsConfig(): Record<string, any> {
        return {
            ...this.info(),
            ...(this.entry_type ? { entry_type: this.entry_type } : {}),
            ...(this.via_device instanceof TDDevice ? { via_device: this.via_device._wsConfig() } : {}),
        };
    }

    /** @internal The MQTT discovery encoding: no `entry_type` (discovery has none), `via_device` as the parent's first identifier */
    _mqttConfig(): Record<string, any> {
        const parent = this.via_device instanceof TDDevice ? this.via_device.identifiers[0] : this.via_device;
        return { ...this.info(), ...(parent != null ? { via_device: parent } : {}) };
    }
}

/** A built-in device of the app, with a fixed identifier */
class BuiltinDevice extends TDDevice {
    protected ownIdentifier(app: ApplicationInstance, key: string) {
        return key;
    }
}

/** Whether `device` is one of the app's built-in devices (`"service"`, `"device"`) rather than one the app created */
export const isBuiltinDevice = (device: unknown) => device instanceof BuiltinDevice;

const builtins = new WeakMap<ApplicationInstance, Partial<Record<DeviceEntryType, TDDevice>>>();

function builtin(app: ApplicationInstance, kind: DeviceEntryType, make: () => TDDevice) {
    let devices = builtins.get(app);
    if (!devices) builtins.set(app, devices = {});
    return devices[kind] ??= make();
}

const appName = (app: ApplicationInstance) => app.options?.human_name || `TypeDaemon - ${app.id}`;

/** The app's service device (`"service"`): identifier `td-<app uuid>`. The default device of entities */
export function applicationDevice(app: ApplicationInstance = current.application): TDDevice {
    return builtin(app, "service", () => new BuiltinDevice(`td-${app.uuid}`, {
        name: appName(app),
        manufacturer: "TypeDaemon",
        connections: [["td_app", app.uuid]],
        entry_type: "service",
    }));
}

/** The app's default regular device (`"device"`): "<App Name> Default", identifier `td-<app uuid>-device` */
export function applicationRegularDevice(app: ApplicationInstance = current.application): TDDevice {
    return builtin(app, "device", () => new BuiltinDevice(`td-${app.uuid}-device`, {
        name: `${appName(app)} Default`,
        manufacturer: "TypeDaemon",
    }));
}

/** The device an entity's `device` option names (default the app's service device) */
export function resolveDevice(option: EntityDeviceOption | undefined): TDDevice {
    if (option == null || option == "service") return applicationDevice();
    if (option == "device") return applicationRegularDevice();
    return option instanceof TDDevice ? option : TDDevice._fromInfo(option);
}
