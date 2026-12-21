"""Generic bridge entities: HA entities whose properties TypeDaemon pushes and whose services TypeDaemon handles.

TypeDaemon registers an entity (`typedaemon/entity/register`, see websocket.py) with its domain and a snapshot of HA
entity properties (`name`, `is_on`, ...), which are applied as the entity's `_attr_<property>`. Each domain's platform
module is one `bridge_platform(...)` call: it builds the entity class from `TypeDaemonEntity` and HA's entity class for
the domain, with the service methods forwarded to TypeDaemon.

HA only sets up an integration's entity platform from a module of that name, so every domain the bridge can create has a
module here. Domains with a TypeDaemon encoding (switch, fan, ...) configure theirs with `bridge_platform(...)`, or
`bridge_role_platform(...)` for domains with several HA entity classes (infrared's emitters and receivers); the rest are
`generic_platform(__name__)` stubs. A platform is set up the first time TypeDaemon registers an entity of its domain.

Custom entities (TypeDaemon's escape hatch; the register message carries `services`) use a generic class for the domain
instead (`generic_entity_class`): HA's entity class for the domain, with each listed service forwarded by its HA entity
method name (`async_start_mowing` -> `start_mowing`) and its raw arguments.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import contextlib
from dataclasses import dataclass, field
from enum import Enum, IntFlag
import functools
import importlib
import inspect
import logging
import re
import secrets
import types
from typing import Any, ClassVar

from homeassistant import loader
from homeassistant.components.websocket_api.connection import ActiveConnection
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform, UnitOfTemperature
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity import Entity, EntityCategory
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .backend_switch import async_adopt_mqtt_entity
from .compat import set_via_device
from .devices import async_prune_device
from .calls import CallForwarder
from .const import (
    CONF_DEVICE,
    CONF_SERVICES,
    CONF_UNIQUE_ID,
    DATA_BRIDGE_PLATFORMS,
    DATA_ENTITIES,
    DATA_ENTITY_LOCKS,
    DATA_ENTRY,
    DATA_FORWARDED_PLATFORMS,
    DATA_PLATFORM_LOCKS,
    DOMAIN,
)
from .convert import date_type, datetime_type, json_type, needs_conversion, time_type, to_json, type_hints

_LOGGER = logging.getLogger(__name__)

# Seconds HA waits for TypeDaemon to run a service call on an entity before failing it
ENTITY_CALL_TIMEOUT = 60

# Keys of TypeDaemon's device description passed through to DeviceInfo verbatim
_DEVICE_PASSTHROUGH = ("name", "manufacturer", "model", "sw_version", "configuration_url")

# Properties the bridge manages itself, which TypeDaemon may not set through ha_properties
RESERVED_PROPERTIES = frozenset(
    {"unique_id", "available", "device_info", "should_poll", "has_entity_name", "entity_id", "hass", "platform"}
)
# Names of the HA entity properties and services TypeDaemon may name
IDENTIFIER = r"^[a-z][a-z0-9_]*$"


def valid_property_name(name: str) -> bool:
    """Whether TypeDaemon may set HA entity property `name`."""
    return bool(re.match(IDENTIFIER, name)) and name not in RESERVED_PROPERTIES


class InvalidProperties(HomeAssistantError):
    """A property value HA can't take (eg not a member of the property's enum)."""


def flags(enum_class: type[IntFlag]) -> Callable[[Any], IntFlag]:
    """Property type for a feature flag enum: TypeDaemon sends a list of member names (any case) or a bitmask."""

    def coerce(value: Any) -> IntFlag:
        if isinstance(value, int) and not isinstance(value, bool):
            return enum_class(value)
        if not isinstance(value, list):
            raise ValueError(f"expected a list of {enum_class.__name__} names, got {value!r}")
        result = enum_class(0)
        for name in value:
            try:
                result |= enum_class[str(name).upper()]
            except KeyError:
                raise ValueError(f"'{name}' is not a {enum_class.__name__}") from None
        return result

    return coerce


def enum_list(enum_class: type[Enum]) -> Callable[[Any], list[Enum]]:
    """Property type for a list of enum members (eg climate's `hvac_modes`), given as their values."""

    def coerce(value: Any) -> list[Enum]:
        if isinstance(value, str) or not isinstance(value, list):
            raise ValueError(f"expected a list of {enum_class.__name__} values, got {value!r}")
        return [enum_class(item) for item in value]

    return coerce


def temperature_unit_type(value: Any) -> UnitOfTemperature:
    """Property type for a temperature unit: TypeDaemon sends `C` or `F` (HA's own `°C`/`°F` work too)."""
    return {"C": UnitOfTemperature.CELSIUS, "F": UnitOfTemperature.FAHRENHEIT}.get(value) or UnitOfTemperature(value)


class SystemTemperatureUnit:
    """Mixin (pass in `mixins`) for entities whose `temperature_unit` falls back to HA's system unit when TypeDaemon
    sets none, like HA's MQTT entities (HA's own class has no default)."""

    @property
    def temperature_unit(self) -> str:
        return getattr(self, "_attr_temperature_unit", None) or self.hass.config.units.temperature_unit


# TypeDaemon's device kinds (`entry_type`): None makes a service device regular again
_ENTRY_TYPES = {"service": DeviceEntryType.SERVICE, "device": None}


def device_info_from_td(device: dict[str, Any] | None) -> DeviceInfo | None:
    """Convert TypeDaemon's (MQTT-discovery style) device description to DeviceInfo.

    Devices belong to a single config entry (HA >= 2026.x), so this yields a TypeDaemon-integration device mirroring the
    app's MQTT device (same name/identifiers/connections) rather than the MQTT device itself.

    `entry_type` is `"service"` or `"device"` (left out: HA keeps the device's kind). `via_device` links the parent
    only once `async_resolve_parent_device` replaced the parent's description with its registry entry.
    """
    if not device:
        return None
    info = DeviceInfo()
    identifiers = device.get("identifiers")
    if isinstance(identifiers, str):
        identifiers = [identifiers]
    if identifiers:
        info["identifiers"] = {(DOMAIN, str(i)) for i in identifiers}
    if connections := device.get("connections"):
        info["connections"] = {(str(c[0]), str(c[1])) for c in connections}
    for key in _DEVICE_PASSTHROUGH:
        if device.get(key) is not None:
            info[key] = device[key]
    if "identifiers" not in info and "connections" not in info:
        return None
    if (entry_type := device.get("entry_type")) in _ENTRY_TYPES:
        info["entry_type"] = _ENTRY_TYPES[entry_type]
    if isinstance(parent := device.get("via_device"), dr.DeviceEntry):
        set_via_device(info, parent)
    return info


@callback
def async_resolve_parent_device(hass: HomeAssistant, device: Any) -> Any:
    """`device` with its `via_device` chain created (outermost first) and replaced by the parent's registry entry, so
    `device_info_from_td` links HA's device to it. Raises InvalidProperties on a description HA refuses."""
    if not isinstance(device, dict) or not isinstance(device.get("via_device"), dict):
        return device
    return {**device, "via_device": async_ensure_device(hass, device["via_device"])}


@callback
def async_ensure_device(hass: HomeAssistant, device: Any) -> dr.DeviceEntry | None:
    """Create or update the device a TypeDaemon device description names, and its parents (see
    `async_resolve_parent_device`). None if it names no device. Raises InvalidProperties on a description HA refuses."""
    if not (info := device_info_from_td(async_resolve_parent_device(hass, device))):
        return None
    entry = hass.data[DOMAIN][DATA_ENTRY]
    try:
        return dr.async_get(hass).async_get_or_create(config_entry_id=entry.entry_id, **info)
    except ValueError as err:  # eg an invalid configuration_url
        raise InvalidProperties(f"Invalid device: {err}") from err


class Registration:
    """One `typedaemon/entity/register` subscription of a TypeDaemon connection: owns what it registered (an entity or
    a device trigger) while it's open and carries the entity's service calls.

    `owner_key` is the registering TypeDaemon instance's key, the same in each of its sessions (see `managed_by`)."""

    def __init__(self, connection: ActiveConnection, forwarder: CallForwarder, owner_key: str | None = None) -> None:
        self.connection = connection
        self.owner_key = owner_key
        self.forwarder = forwarder
        self.active = True
        self._on_end: list[Callable[[], None]] = []

    @callback
    def on_end(self, listener: Callable[[], None]) -> None:
        """Call `listener` when the subscription ends (now if it has)."""
        if self.active:
            self._on_end.append(listener)
        else:
            listener()

    @callback
    def end(self) -> None:
        """The subscription ended (unsubscribed, connection closed, or the registration failed)."""
        if not self.active:
            return
        self.active = False
        for listener in self._on_end:
            listener()
        self._on_end.clear()
        self.forwarder.fail_pending("TypeDaemon disconnected before responding")


def managed_by(owner: Registration | None, connection: ActiveConnection, owner_key: str | None = None) -> bool:
    """Whether `connection` (presenting `owner_key`) may change or remove what `owner` registered: its own, what a closed
    registration left (eg autoclean in a new TypeDaemon session), or what was registered with the same owner key: a new
    session of the same TypeDaemon while HA hasn't yet noticed the old connection died. Taking over by registering again is
    always allowed (reconnects)."""
    if owner is None or owner.connection is connection:
        return True
    return owner_key is not None and owner.owner_key is not None and secrets.compare_digest(owner_key, owner.owner_key)


class TypeDaemonEntity(Entity):
    """Base of the bridge entities. Combine with HA's entity class for the domain."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    # Properties HA wants as enums (or other types) rather than the JSON values TypeDaemon sends: name -> converter
    property_types: ClassVar[Mapping[str, Callable[[Any], Any]]] = {"entity_category": EntityCategory}

    # Properties an update keeps when it leaves them out (TypeDaemon sends them only when they change; null clears them)
    retained_properties: ClassVar[frozenset[str]] = frozenset()

    # `(property, value)` the entity's properties must carry, for classes of a role (see `bridge_role_platform`)
    td_role: ClassVar[tuple[str, Any] | None] = None

    # Properties HA's class reads unchecked, so registers and updates must carry them (not null)
    required_properties: ClassVar[frozenset[str]] = frozenset()

    @classmethod
    def coerce_properties(cls, properties: dict[str, Any]) -> dict[str, Any]:
        """Convert property values per `property_types`. Raises InvalidProperties for values HA can't take, for missing
        `required_properties` and for a role other than the class's."""
        if missing := sorted(key for key in cls.required_properties if properties.get(key) is None):
            raise InvalidProperties(f"Missing {', '.join(missing)}")
        if cls.td_role is not None and properties.get(cls.td_role[0]) != cls.td_role[1]:
            name, value = cls.td_role
            raise InvalidProperties(f"{name} must stay {value!r}, got {properties.get(name)!r}")
        coerced = dict(properties)
        for key, convert in cls.property_types.items():
            if coerced.get(key) is not None:
                try:
                    coerced[key] = convert(coerced[key])
                except (ValueError, KeyError, TypeError) as err:
                    raise InvalidProperties(f"Invalid {key}: {err}") from err
        return coerced

    # Whether HA's entity class takes `hass` in its constructor (eg images); set by `bridge_entity_class`
    ha_needs_hass: ClassVar[bool] = False

    def __init__(self, domain: str, config: dict[str, Any], hass: HomeAssistant) -> None:
        """Initialize from a register message."""
        if self.ha_needs_hass:
            super().__init__(hass)
        else:
            super().__init__()
        # Services TypeDaemon handles (see `forwards`)
        self.td_services: frozenset[str] = frozenset()
        self.td_domain = domain
        self._attr_unique_id = config[CONF_UNIQUE_ID]
        self._attr_device_info = device_info_from_td(config.get(CONF_DEVICE))
        if default_entity_id := config.get("default_entity_id"):
            if default_entity_id.startswith(f"{domain}."):
                self.entity_id = default_entity_id
        self._property_keys: set[str] = set()
        # Registration currently backing this entity; unavailable while None
        self.owner: Registration | None = None
        self._td_available = True
        self._attr_available = False

    @callback
    def apply_properties(self, properties: dict[str, Any]) -> None:
        """Replace the HA property snapshot. Properties left out fall back to the entity class's defaults, except
        `retained_properties`, which keep their value."""
        kept = (self._property_keys & self.retained_properties) - properties.keys()
        for key in self._property_keys - properties.keys() - kept:
            # Deleting (not popping __dict__) goes through HA's cached-property descriptors
            with contextlib.suppress(AttributeError):
                delattr(self, f"_attr_{key}")
        for key, value in properties.items():
            setattr(self, f"_attr_{key}", value)
        self._property_keys = set(properties) | kept
        self.on_properties_applied()

    @callback
    def on_properties_applied(self) -> None:
        """Called after each `apply_properties`, before state is written. For domains reacting to property changes."""

    @callback
    def set_td_available(self, available: bool) -> None:
        """TypeDaemon's own availability flag (`markAvailable`/`markUnavailable`)."""
        self._td_available = available
        self._update_available()

    @callback
    def set_owner(self, owner: Registration | None) -> None:
        """Mark which registration backs this entity (None: TypeDaemon disconnected)."""
        self.owner = owner
        self._update_available()

    @callback
    def _update_available(self) -> None:
        self._attr_available = self.owner is not None and self._td_available

    @callback
    def async_write_if_added(self) -> None:
        """Write state if the entity has been added to HA."""
        if self.hass is not None and self.entity_id and self.platform is not None:
            self.async_write_ha_state()

    async def async_will_remove_from_hass(self) -> None:
        """Forget the entity once removed (eg its registry entry was deleted), so TypeDaemon re-creates it."""
        await super().async_will_remove_from_hass()
        entities = self.hass.data.get(DOMAIN, {}).get(DATA_ENTITIES, {})
        if entities.get((self.td_domain, self.unique_id)) is self:
            del entities[(self.td_domain, self.unique_id)]

    def forwards(self, td_service: str) -> bool:
        """Whether TypeDaemon handles `td_service`; when not, the HA entity class's own method runs."""
        return True

    @callback
    def async_fire(self, msg: dict[str, Any]) -> bool:
        """Handle `typedaemon/entity/fire` (eg an event entity's event): whether the message fired the entity. Raises
        HomeAssistantError for a message HA refuses. Domains that are fired override it (in a mixin)."""
        return False

    async def async_call_td(self, service: str, data: dict[str, Any]) -> Any:
        """Have TypeDaemon run `service` on the entity; returns its handler's result (JSON) or raises its error."""
        if self.owner is None:
            raise HomeAssistantError(f"TypeDaemon is not connected; can't run {service} on {self.entity_id}")
        return await self.owner.forwarder.async_call({"service": service, "data": data}, timeout=ENTITY_CALL_TIMEOUT)


def _forward_service(method: str, td_service: str, ha_method: Callable[..., Any]):
    """An implementation of HA entity method `method` that runs `td_service` in TypeDaemon.

    The method's arguments (bound against HA's signature, `**kwargs` flattened without `entity_id`, None and `hass` left
    out) become the service data, as JSON (see `to_json`). A method returning data (eg a calendar's `async_get_events`)
    returns the handler's result, converted to the method's return annotation (see `json_type`).
    """
    signature = inspect.signature(ha_method)
    returns = type_hints(ha_method).get("return", type(None))
    convert_result = None if returns is type(None) else (json_type(returns) or (lambda result: result))

    async def forward(self: TypeDaemonEntity, *args: Any, **kwargs: Any) -> Any:
        if not self.forwards(td_service):
            return await ha_method(self, *args, **kwargs)
        bound = signature.bind(self, *args, **kwargs)
        data: dict[str, Any] = {}
        for name, value in list(bound.arguments.items())[1:]:
            if signature.parameters[name].kind is inspect.Parameter.VAR_KEYWORD:
                # HA's service helpers leave the target (`entity_id`) in methods taking **kwargs (climate's set_temperature)
                data.update({k: v for k, v in value.items() if k != "entity_id"})
            elif not isinstance(value, HomeAssistant):
                data[name] = value
        result = await self.async_call_td(td_service, to_json({k: v for k, v in data.items() if v is not None}))
        if convert_result is None:
            return None
        try:
            return convert_result(result)
        except ValueError as err:
            raise HomeAssistantError(f"Invalid result of {td_service} from TypeDaemon: {err}") from err

    forward.__name__ = forward.__qualname__ = method
    return forward


def _attr_property(name: str) -> property:
    attr = f"_attr_{name}"
    return property(lambda self: getattr(self, attr, None), doc=f"`{name}` as TypeDaemon sets it")


def bridge_entity_class(
    ha_entity_class: type[Entity],
    services: Mapping[str, str],
    property_types: Mapping[str, Callable[[Any], Any]] | None = None,
    attr_properties: Iterable[str] = (),
    mixins: Iterable[type] = (),
    name: str | None = None,
    role: tuple[str, Any] | None = None,
    required_properties: Iterable[str] = (),
) -> type[TypeDaemonEntity]:
    """Build a bridge entity class for HA's entity class of a domain.

    - `services`: HA entity method -> TypeDaemon service it runs (eg `{"async_oscillate": "set_oscillating"}`)
    - `property_types`: extra `TypeDaemonEntity.property_types` (eg `{"supported_features": flags(FanEntityFeature)}`)
    - `attr_properties`: properties HA's class computes from others (eg FanEntity's `is_on`) that should read
      `_attr_<name>`, as TypeDaemon sends them, instead
    - `mixins`: classes placed before `TypeDaemonEntity`, to override its hooks (eg `on_properties_applied`) or HA's methods
    - `role`: `(property, value)` the class's properties must carry (see `bridge_role_platform`)
    - `required_properties`: properties the class's properties must carry, not null (eg those HA's class reads unchecked)

    Properties of HA's class whose values are dataclasses (a todo list's `todo_items`, a calendar's `event`) are converted
    from JSON objects, and made to read `_attr_<name>` where HA's class doesn't (see `_data_properties`).
    """
    data_properties = _data_properties(ha_entity_class)
    namespace: dict[str, Any] = {
        "ha_needs_hass": "hass" in inspect.signature(ha_entity_class.__init__).parameters,
        "property_types": {**TypeDaemonEntity.property_types, **data_properties, **(property_types or {})},
        "td_role": role,
        "required_properties": frozenset(required_properties),
        **{name: _attr_property(name) for name in attr_properties},
        **{
            method: _forward_service(method, td_service, getattr(ha_entity_class, method))
            for method, td_service in services.items()
        },
    }
    return types.new_class(
        name or f"TypeDaemon{ha_entity_class.__name__}",
        (*mixins, _attr_overrides(ha_entity_class, data_properties), TypeDaemonEntity, ha_entity_class),
        exec_body=lambda ns: ns.update(namespace),
    )


@dataclass(frozen=True)
class BridgeClass:
    """A bridge entity class of a domain, as `bridge_entity_class` takes it (`bridge_role_platform` builds it).
    `supported_features` and `device_class` are converted to the domain's enums unless `property_types` says otherwise
    (see `domain_property_types`)."""

    ha_entity_class: type[Entity]
    services: Mapping[str, str] = field(default_factory=dict)
    property_types: Mapping[str, Callable[[Any], Any]] | None = None
    attr_properties: Iterable[str] = ()
    mixins: Iterable[type] = ()
    required_properties: Iterable[str] = ()

    def build(self, domain: str, role: tuple[str, Any] | None = None) -> type[TypeDaemonEntity]:
        """The entity class for `domain` entities (in `role`, if given)."""
        return bridge_entity_class(
            self.ha_entity_class,
            self.services,
            {**domain_property_types(_domain_module(domain)), **(self.property_types or {})},
            self.attr_properties,
            self.mixins,
            role=role,
            required_properties=self.required_properties,
        )


# The bridge class for a typed entity's registered properties (raises InvalidProperties when none fits)
EntityClassSelector = Callable[[Mapping[str, Any]], type[TypeDaemonEntity]]


def _platform_setup(domain: str, select: EntityClassSelector | None):
    async def async_setup_entry(
        hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
    ) -> None:
        hass.data[DOMAIN][DATA_BRIDGE_PLATFORMS][domain] = (select, async_add_entities)

    return async_setup_entry


def bridge_platform(
    domain: str,
    ha_entity_class: type[Entity],
    services: Mapping[str, str],
    property_types: Mapping[str, Callable[[Any], Any]] | None = None,
    attr_properties: Iterable[str] = (),
    mixins: Iterable[type] = (),
    required_properties: Iterable[str] = (),
):
    """A platform `async_setup_entry` that lets TypeDaemon create `domain` entities of HA's `ha_entity_class` (see
    `BridgeClass`)."""
    entity_class = BridgeClass(
        ha_entity_class, services, property_types, attr_properties, mixins, required_properties
    ).build(domain)
    return _platform_setup(domain, lambda properties: entity_class)


def bridge_role_platform(domain: str, role_property: str, roles: Mapping[str, BridgeClass]):
    """A platform `async_setup_entry` for a domain whose entities are of one of several HA entity classes (eg infrared's
    emitters and receivers): TypeDaemon names the class by the `role_property` it registers (eg `device_class`), the
    key of `roles`. An entity keeps its role: properties with another (or none) are refused as invalid."""
    classes = {key: spec.build(domain, (role_property, key)) for key, spec in roles.items()}

    def select(properties: Mapping[str, Any]) -> type[TypeDaemonEntity]:
        if (entity_class := classes.get(properties.get(role_property))) is None:
            raise InvalidProperties(
                f"{domain} entities need {role_property} {' or '.join(map(str, classes))}, "
                f"got {properties.get(role_property)!r}"
            )
        return entity_class

    return _platform_setup(domain, select)


def generic_platform(module_name: str):
    """The platform `async_setup_entry` of a domain TypeDaemon has no encoding for: only custom entities.

    Pass the platform module's `__name__`, which names the domain.
    """
    return _platform_setup(module_name.rpartition(".")[2], None)


class UnsupportedDomain(HomeAssistantError):
    """TypeDaemon can't create entities of the domain (or not this way)."""


class InvalidServices(HomeAssistantError):
    """A custom entity lists services HA's entity class for the domain doesn't have."""


_ENTITY_PLATFORMS = frozenset(Platform)


async def async_setup_bridge_platform(
    hass: HomeAssistant, domain: str
) -> tuple[EntityClassSelector | None, AddConfigEntryEntitiesCallback]:
    """Set up the bridge platform for `domain` unless it is already; returns `(selector of the domain's bridge class,
    None for custom entities only; async_add_entities)`. Raises UnsupportedDomain when this integration has no platform for the domain."""
    data = hass.data[DOMAIN]
    platforms = data[DATA_BRIDGE_PLATFORMS]
    if domain not in platforms:
        integration = await loader.async_get_integration(hass, DOMAIN)
        if domain not in _ENTITY_PLATFORMS or not integration.platforms_exists((domain,)):
            raise UnsupportedDomain(f"TypeDaemon can't create {domain} entities")
        async with data[DATA_PLATFORM_LOCKS].hold(domain):
            if domain not in platforms:
                await hass.config_entries.async_forward_entry_setups(data[DATA_ENTRY], [domain])
                data[DATA_FORWARDED_PLATFORMS].add(domain)
        if domain not in platforms:
            raise UnsupportedDomain(f"Setting up TypeDaemon's {domain} platform failed (see HA's log)")
    return platforms[domain]


class GenericEntity(TypeDaemonEntity):
    """Base of `generic_entity_class`es: forwards the services the entity's registration lists."""

    # HA entity methods' names without `async_`, which TypeDaemon may list
    forwardable_services: ClassVar[frozenset[str]] = frozenset()

    def forwards(self, td_service: str) -> bool:
        """Only the listed services; HA's defaults (eg toggle via turn_on/turn_off) run for the rest."""
        return td_service in self.td_services

    @classmethod
    def check_services(cls, services: Iterable[str]) -> frozenset[str]:
        """The services as a set. Raises InvalidServices for names HA's entity class has no method for."""
        services = frozenset(services)
        if unknown := services - cls.forwardable_services:
            raise InvalidServices(
                f"{cls.__name__} has no services {', '.join(sorted(unknown))}; "
                f"it has {', '.join(sorted(cls.forwardable_services))}"
            )
        return services


def _domain_entity_class(domain: str, module: types.ModuleType) -> type[Entity]:
    """HA's base entity class for the domain: the one every entity class the domain's package exports derives from."""
    package = module.__name__
    candidates = {
        c for c in vars(module).values() if inspect.isclass(c) and issubclass(c, Entity) and c.__module__.startswith(package)
    }
    roots = [c for c in candidates if not any(c is not o and issubclass(c, o) for o in candidates)]
    if len(roots) != 1:
        raise UnsupportedDomain(f"TypeDaemon can't tell HA's entity class for {domain}")
    return roots[0]


def _domain_enum(module: types.ModuleType, suffix: str, base: type[Enum]) -> type[Enum] | None:
    """The domain package's one `base` subclass named `*<suffix>` (eg `LawnMowerEntityFeature`), if any."""
    found = [
        c
        for name, c in vars(module).items()
        if name.endswith(suffix) and inspect.isclass(c) and issubclass(c, base) and c.__module__.startswith(module.__name__)
    ]
    return found[0] if len(found) == 1 else None


def _domain_module(domain: str) -> types.ModuleType:
    """HA's component package for the domain."""
    try:
        return importlib.import_module(f"homeassistant.components.{domain}")
    except ImportError as err:
        raise UnsupportedDomain(f"TypeDaemon can't create {domain} entities: {err}") from err


# Domains whose `native_value` HA wants as a date/time object (it formats the state with `isoformat()`)
_NATIVE_VALUE_TYPES: dict[str, Callable[[Any], Any]] = {
    "date": date_type,
    "datetime": datetime_type,
    "time": time_type,
}


def domain_property_types(module: types.ModuleType) -> dict[str, Callable[[Any], Any]]:
    """Property types for the domain package's enums: `supported_features` as its `*EntityFeature` flags,
    `device_class` as its `*DeviceClass`. For date/time domains, `native_value` from its ISO 8601 string."""
    property_types: dict[str, Callable[[Any], Any]] = {}
    if native_value := _NATIVE_VALUE_TYPES.get(module.__name__.rpartition(".")[2]):
        property_types["native_value"] = native_value
    if features := _domain_enum(module, "EntityFeature", IntFlag):
        property_types["supported_features"] = flags(features)
    if device_class := _domain_enum(module, "DeviceClass", Enum):
        property_types["device_class"] = device_class
    return property_types


def _data_properties(ha_entity_class: type[Entity]) -> dict[str, Callable[[Any], Any]]:
    """Converters for the properties of HA's entity class (not `Entity`'s) whose values are dataclasses (eg a todo
    list's `todo_items`, a calendar's `event`), from the JSON objects TypeDaemon sends (see `json_type`)."""
    converters: dict[str, Callable[[Any], Any]] = {}
    for name in dir(ha_entity_class):
        if name.startswith("_") or hasattr(Entity, name):
            continue
        attribute = inspect.getattr_static(ha_entity_class, name)
        # property or (propcache) cached_property
        if not hasattr(attribute, "fget") and not hasattr(attribute, "func"):
            continue
        hint = type_hints(attribute).get("return")
        if needs_conversion(hint) and (convert := json_type(hint)) is not None:
            converters[name] = convert
    return converters


def _attr_overrides(ha_entity_class: type[Entity], names: Iterable[str]) -> type:
    """A mixin making the named properties of HA's entity class that don't read `_attr_<name>` (eg a calendar's
    `event`) return it when TypeDaemon sets it, else HA's own value (None where HA's class leaves it unimplemented)."""

    def override(name: str) -> property:
        attr, original = f"_attr_{name}", inspect.getattr_static(ha_entity_class, name)

        def get(self: Entity) -> Any:
            if hasattr(self, attr):
                return getattr(self, attr)
            try:
                return original.__get__(self, type(self))
            except NotImplementedError:
                return None

        return property(get, doc=f"`{name}` as TypeDaemon sets it")

    return type(
        "AttrOverrides",
        (),
        {name: override(name) for name in names if not hasattr(ha_entity_class, f"_attr_{name}")},
    )


@functools.cache
def generic_entity_class(domain: str) -> type[GenericEntity]:
    """The bridge class for custom entities of `domain`: HA's entity class for it, with every service method
    (`async_<service>` coroutines that `Entity` itself doesn't have) forwarded to TypeDaemon as `<service>` when the
    registration lists it. Methods returning data (eg a calendar's `get_events`) return the handler's result.
    `supported_features` and `device_class` are converted to the domain's enums, properties holding dataclasses (eg a
    todo list's `todo_items`) from JSON objects; such properties HA's class doesn't read from `_attr_<name>` (a
    calendar's `event`) are made to."""
    module = _domain_module(domain)
    ha_entity_class = _domain_entity_class(domain, module)
    methods = [
        name
        for name in dir(ha_entity_class)
        if name.startswith("async_")
        and not hasattr(Entity, name)
        and inspect.iscoroutinefunction(getattr(ha_entity_class, name))
    ]
    entity_class = bridge_entity_class(
        ha_entity_class,
        services={method: method.removeprefix("async_") for method in methods},
        property_types=domain_property_types(module),
        mixins=(GenericEntity,),
        name=f"TypeDaemonCustom{ha_entity_class.__name__}",
    )
    entity_class.forwardable_services = frozenset(method.removeprefix("async_") for method in methods)
    return entity_class


def get_entity(hass: HomeAssistant, domain: str, unique_id: str) -> TypeDaemonEntity | None:
    """A registered bridge entity, if loaded."""
    return hass.data.get(DOMAIN, {}).get(DATA_ENTITIES, {}).get((domain, unique_id))


async def async_upsert_entity(
    hass: HomeAssistant, domain: str, config: dict[str, Any], owner: Registration
) -> TypeDaemonEntity:
    """Create the entity, or update and take over an existing one, backed by registration `owner` until it ends.

    A config with `services` makes a custom entity (see `generic_entity_class`). Raises UnsupportedDomain,
    InvalidServices or InvalidProperties (before creating or changing anything).
    """
    select, async_add_entities = await async_setup_bridge_platform(hass, domain)
    td_services: frozenset[str] = frozenset()
    if (services := config.get(CONF_SERVICES)) is not None:
        entity_class = generic_entity_class(domain)
        td_services = entity_class.check_services(services)
    elif select is None:
        raise UnsupportedDomain(f"TypeDaemon can only create {domain} entities as custom entities")
    else:
        entity_class = select(config["ha_properties"])
    properties = entity_class.coerce_properties(config["ha_properties"])

    key = (domain, config[CONF_UNIQUE_ID])
    # Registrations of one entity (eg a reconnect overlapping the old connection) mustn't both create it
    async with hass.data[DOMAIN][DATA_ENTITY_LOCKS].hold(key):
        entities: dict[tuple[str, str], TypeDaemonEntity] = hass.data[DOMAIN][DATA_ENTITIES]
        entity = entities.get(key)
        if entity is not None and type(entity) is not entity_class:
            # The app replaced a custom entity with a domain entity of the same id, or the other way round
            del entities[key]
            if entity.hass is not None and entity.platform is not None:
                await entity.async_remove()
            entity = None
        is_new = entity is None
        if is_new:
            # The app switched this entity from the MQTT backend: keep its entity_id and customizations
            await async_adopt_mqtt_entity(hass, domain, config[CONF_UNIQUE_ID])
            entity = entity_class(domain, config, hass)
            entities[key] = entity

        entity.td_services = td_services
        entity.apply_properties(properties)
        entity.set_td_available(config.get("available", True))
        entity.set_owner(owner)

        @callback
        def release() -> None:
            # Leave the entity (TypeDaemon may come back); just mark it unavailable if still ours
            if entity.owner is owner:
                entity.set_owner(None)
                entity.async_write_if_added()

        # Releases at once if the subscription ended while this awaited
        owner.on_end(release)
        if is_new:
            async_add_entities([entity])
        else:
            entity.async_write_if_added()
        return entity


@callback
def async_update_entity(hass: HomeAssistant, domain: str, unique_id: str, changes: dict[str, Any]) -> bool:
    """Replace the entity's `ha_properties` snapshot and/or set TypeDaemon's `available` flag, as given. False if
    there's no such entity. Raises InvalidProperties (changing nothing)."""
    entity = get_entity(hass, domain, unique_id)
    if entity is None:
        return False
    if "ha_properties" in changes:
        entity.apply_properties(entity.coerce_properties(changes["ha_properties"]))
    if "available" in changes:
        entity.set_td_available(changes["available"])
    entity.async_write_if_added()
    return True


async def async_remove_entity(hass: HomeAssistant, domain: str, unique_id: str) -> None:
    """Remove an entity and its registry entry. Also works for entities not registered since HA started."""
    async with hass.data[DOMAIN][DATA_ENTITY_LOCKS].hold((domain, unique_id)):
        entity: TypeDaemonEntity | None = hass.data[DOMAIN][DATA_ENTITIES].pop((domain, unique_id), None)
        registry = er.async_get(hass)
        if entity_id := registry.async_get_entity_id(domain, DOMAIN, unique_id):
            device_id = registry.async_get(entity_id).device_id
            # Removing the registry entry also removes a loaded entity
            registry.async_remove(entity_id)
            async_prune_device(hass, device_id)
        elif entity is not None and entity.hass is not None and entity.entity_id:
            await entity.async_remove(force_remove=True)
