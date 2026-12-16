"""Generic bridge entities: HA entities whose properties TypeDaemon pushes and whose services TypeDaemon handles.

TypeDaemon registers an entity (`typedaemon/entity/register`, see websocket.py) with its domain and a snapshot of HA
entity properties (`name`, `is_on`, ...), which are applied as the entity's `_attr_<property>`. Each domain's platform
module is one `bridge_platform(...)` call: it builds the entity class from `TypeDaemonEntity` and HA's entity class for
the domain, with the service methods forwarded to TypeDaemon.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import contextlib
from enum import IntFlag
import inspect
import logging
import re
import types
from typing import Any, ClassVar

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity import Entity, EntityCategory
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .calls import CallForwarder
from .const import CONF_DEVICE, CONF_UNIQUE_ID, DATA_BRIDGE_PLATFORMS, DATA_ENTITIES, DOMAIN

_LOGGER = logging.getLogger(__name__)

# Keys of TypeDaemon's device description passed through to DeviceInfo verbatim
_DEVICE_PASSTHROUGH = ("name", "manufacturer", "model", "sw_version", "configuration_url")

# Properties the bridge manages itself, which TypeDaemon may not set through ha_properties
RESERVED_PROPERTIES = frozenset(
    {"unique_id", "available", "device_info", "should_poll", "has_entity_name", "entity_id", "hass", "platform"}
)
_PROPERTY_NAME = re.compile(r"^[a-z][a-z0-9_]*$")



def valid_property_name(name: str) -> bool:
    """Whether TypeDaemon may set HA entity property `name`."""
    return bool(_PROPERTY_NAME.match(name)) and name not in RESERVED_PROPERTIES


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


def device_info_from_td(device: dict[str, Any] | None) -> DeviceInfo | None:
    """Convert TypeDaemon's (MQTT-discovery style) device description to DeviceInfo.

    Devices belong to a single config entry (HA >= 2026.x), so this yields a TypeDaemon-integration device mirroring the
    app's MQTT device (same name/identifiers/connections) rather than the MQTT device itself.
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
    return info


class Registration:
    """One `typedaemon/entity/register` subscription: owns the entity while it's open and carries its service calls."""

    def __init__(self, forwarder: CallForwarder) -> None:
        self.forwarder = forwarder


class TypeDaemonEntity(Entity):
    """Base of the bridge entities. Combine with HA's entity class for the domain."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    # Properties HA wants as enums (or other types) rather than the JSON values TypeDaemon sends: name -> converter
    property_types: ClassVar[Mapping[str, Callable[[Any], Any]]] = {"entity_category": EntityCategory}

    @classmethod
    def coerce_properties(cls, properties: dict[str, Any]) -> dict[str, Any]:
        """Convert property values per `property_types`. Raises InvalidProperties for values HA can't take."""
        coerced = dict(properties)
        for key, convert in cls.property_types.items():
            if coerced.get(key) is not None:
                try:
                    coerced[key] = convert(coerced[key])
                except (ValueError, KeyError, TypeError) as err:
                    raise InvalidProperties(f"Invalid {key}: {err}") from err
        return coerced

    def __init__(self, domain: str, config: dict[str, Any]) -> None:
        """Initialize from a register message."""
        super().__init__()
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
        """Replace the HA property snapshot. Properties left out fall back to the entity class's defaults."""
        for key in self._property_keys - properties.keys():
            # Deleting (not popping __dict__) goes through HA's cached-property descriptors
            with contextlib.suppress(AttributeError):
                delattr(self, f"_attr_{key}")
        for key, value in properties.items():
            setattr(self, f"_attr_{key}", value)
        self._property_keys = set(properties)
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
        entities = self.hass.data.get(DOMAIN, {}).get(DATA_ENTITIES, {})
        if entities.get((self.td_domain, self.unique_id)) is self:
            del entities[(self.td_domain, self.unique_id)]

    async def async_call_td(self, service: str, data: dict[str, Any]) -> None:
        """Have TypeDaemon run `service` on the entity; raises its handler's error."""
        if self.owner is None:
            raise HomeAssistantError(f"TypeDaemon is not connected; can't run {service} on {self.entity_id}")
        await self.owner.forwarder.async_call({"service": service, "data": data})


def _forward_service(method: str, td_service: str, ha_method: Callable[..., Any]):
    """An implementation of HA entity method `method` that runs `td_service` in TypeDaemon.

    The method's arguments (bound against HA's signature, `**kwargs` flattened, None left out) become the service data.
    """
    signature = inspect.signature(ha_method)

    async def forward(self: TypeDaemonEntity, *args: Any, **kwargs: Any) -> None:
        bound = signature.bind(self, *args, **kwargs)
        data: dict[str, Any] = {}
        for name, value in list(bound.arguments.items())[1:]:
            if signature.parameters[name].kind is inspect.Parameter.VAR_KEYWORD:
                data.update(value)
            else:
                data[name] = value
        await self.async_call_td(td_service, {k: v for k, v in data.items() if v is not None})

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
) -> type[TypeDaemonEntity]:
    """Build a bridge entity class for HA's entity class of a domain.

    - `services`: HA entity method -> TypeDaemon service it runs (eg `{"async_oscillate": "set_oscillating"}`)
    - `property_types`: extra `TypeDaemonEntity.property_types` (eg `{"supported_features": flags(FanEntityFeature)}`)
    - `attr_properties`: properties HA's class computes from others (eg FanEntity's `is_on`) that should read
      `_attr_<name>`, as TypeDaemon sends them, instead
    - `mixins`: classes placed before `TypeDaemonEntity`, to override its hooks (eg `on_properties_applied`) or HA's methods
    """
    namespace: dict[str, Any] = {
        "property_types": {**TypeDaemonEntity.property_types, **(property_types or {})},
        **{name: _attr_property(name) for name in attr_properties},
        **{
            method: _forward_service(method, td_service, getattr(ha_entity_class, method))
            for method, td_service in services.items()
        },
    }
    return types.new_class(
        f"TypeDaemon{ha_entity_class.__name__}",
        (*mixins, TypeDaemonEntity, ha_entity_class),
        exec_body=lambda ns: ns.update(namespace),
    )


def bridge_platform(
    domain: str,
    ha_entity_class: type[Entity],
    services: Mapping[str, str],
    property_types: Mapping[str, Callable[[Any], Any]] | None = None,
    attr_properties: Iterable[str] = (),
    mixins: Iterable[type] = (),
):
    """A platform `async_setup_entry` that lets TypeDaemon create `domain` entities (see `bridge_entity_class`)."""
    entity_class = bridge_entity_class(ha_entity_class, services, property_types, attr_properties, mixins)

    async def async_setup_entry(
        hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
    ) -> None:
        hass.data[DOMAIN][DATA_BRIDGE_PLATFORMS][domain] = (entity_class, async_add_entities)

    return async_setup_entry


class UnsupportedDomain(HomeAssistantError):
    """TypeDaemon has no bridge platform for the domain."""


def get_entity(hass: HomeAssistant, domain: str, unique_id: str) -> TypeDaemonEntity | None:
    """A registered bridge entity, if loaded."""
    return hass.data.get(DOMAIN, {}).get(DATA_ENTITIES, {}).get((domain, unique_id))


@callback
def async_upsert_entity(
    hass: HomeAssistant, domain: str, config: dict[str, Any], owner: Registration
) -> TypeDaemonEntity:
    """Create the entity, or update and take over an existing one, backed by registration `owner`.

    Raises UnsupportedDomain, or InvalidProperties (before creating or changing anything).
    """
    platform = hass.data[DOMAIN][DATA_BRIDGE_PLATFORMS].get(domain)
    if platform is None:
        raise UnsupportedDomain(f"TypeDaemon can't create {domain} entities")
    entity_class, async_add_entities = platform
    properties = entity_class.coerce_properties(config["ha_properties"])

    entities: dict[tuple[str, str], TypeDaemonEntity] = hass.data[DOMAIN][DATA_ENTITIES]
    key = (domain, config[CONF_UNIQUE_ID])
    entity = entities.get(key)
    is_new = entity is None
    if is_new:
        entity = entity_class(domain, config)
        entities[key] = entity

    entity.apply_properties(properties)
    entity.set_td_available(config.get("available", True))
    entity.set_owner(owner)
    if is_new:
        async_add_entities([entity])
    else:
        entity.async_write_if_added()
    return entity


async def async_remove_entity(hass: HomeAssistant, domain: str, unique_id: str) -> None:
    """Remove an entity and its registry entry. Also works for entities not registered since HA started."""
    entity: TypeDaemonEntity | None = hass.data[DOMAIN][DATA_ENTITIES].pop((domain, unique_id), None)
    registry = er.async_get(hass)
    if entity_id := registry.async_get_entity_id(domain, DOMAIN, unique_id):
        # Removing the registry entry also removes a loaded entity
        registry.async_remove(entity_id)
    elif entity is not None and entity.hass is not None and entity.entity_id:
        await entity.async_remove(force_remove=True)
