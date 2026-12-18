"""Device triggers TypeDaemon creates through the entity bridge.

A TypeDaemon device trigger (`TDDeviceTrigger`) registers like an entity (`typedaemon/entity/register`) with domain
`device_automation` and `ha_properties` `{type, subtype?}`, but it isn't an entity: HA lists it among the triggers of
the app's device (`async_get_triggers`) and runs the automations attached to it (`async_attach_trigger`) when
TypeDaemon fires it (`typedaemon/entity/fire`). Registrations are kept until removed (autoclean), also while TypeDaemon
is disconnected, so automations that use them stay editable.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from homeassistant.components.device_automation import DEVICE_TRIGGER_BASE_SCHEMA
from homeassistant.const import CONF_DEVICE_ID, CONF_DOMAIN, CONF_PLATFORM, CONF_TYPE
from homeassistant.core import CALLBACK_TYPE, HassJob, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.trigger import TriggerActionType, TriggerInfo
from homeassistant.helpers.typing import ConfigType

from .compat import vol
from .const import CONF_DEVICE, CONF_UNIQUE_ID, DATA_ENTRY, DATA_TRIGGERS, DOMAIN
from .entity import InvalidProperties, Registration, device_info_from_td

# The `domain` TypeDaemon registers device triggers under (HA's name for the feature)
DEVICE_TRIGGER_DOMAIN = "device_automation"

CONF_SUBTYPE = "subtype"

TRIGGER_SCHEMA = DEVICE_TRIGGER_BASE_SCHEMA.extend(
    {vol.Required(CONF_TYPE): str, vol.Optional(CONF_SUBTYPE): str}
)

_Key = tuple[str, str, str | None]


@dataclass
class DeviceTrigger:
    """A trigger TypeDaemon registered."""

    unique_id: str
    device_id: str
    type: str
    subtype: str | None
    # The registration that last registered it, while open
    owner: Registration | None = field(default=None, compare=False)

    @property
    def key(self) -> _Key:
        return (self.device_id, self.type, self.subtype)


class TriggerStore:
    """Registered triggers and the automations attached to them (`hass.data[DOMAIN][DATA_TRIGGERS]`)."""

    def __init__(self) -> None:
        self.triggers: dict[str, DeviceTrigger] = {}
        self.attached: dict[_Key, list[HassJob]] = {}


def _store(hass: HomeAssistant) -> TriggerStore:
    return hass.data[DOMAIN][DATA_TRIGGERS]


def _properties(properties: dict[str, Any]) -> tuple[str, str | None]:
    trigger_type, subtype = properties.get(CONF_TYPE), properties.get(CONF_SUBTYPE)
    if not isinstance(trigger_type, str) or not trigger_type:
        raise InvalidProperties("A device trigger needs a 'type'")
    if subtype is not None and not isinstance(subtype, str):
        raise InvalidProperties("A device trigger's 'subtype' must be a string")
    return trigger_type, subtype


def _prune_device(hass: HomeAssistant, device_id: str) -> None:
    """Drop the app's device once nothing is left on it (it exists only to hold triggers, if no entities share it)."""
    if any(t.device_id == device_id for t in _store(hass).triggers.values()):
        return
    registry = dr.async_get(hass)
    if device_id in registry.devices and not er.async_entries_for_device(er.async_get(hass), device_id):
        registry.async_update_device(device_id, remove_config_entry_id=hass.data[DOMAIN][DATA_ENTRY].entry_id)


def _check_unique(store: TriggerStore, unique_id: str, key: _Key) -> None:
    """HA tells a device's triggers apart by type/subtype only (automations reference nothing else), so a second one
    with the same pair would fire together with the first. Raises InvalidProperties."""
    for other in store.triggers.values():
        if other.key == key and other.unique_id != unique_id:
            _, trigger_type, subtype = key
            label = f"{trigger_type} {subtype}" if subtype else trigger_type
            raise InvalidProperties(
                f"Device trigger '{unique_id}' clashes with '{other.unique_id}': both are '{label}' on the same device. "
                "HA can't tell them apart, so give each a distinct type/subtype"
            )


def get_trigger(hass: HomeAssistant, unique_id: str) -> DeviceTrigger | None:
    """A registered trigger."""
    return _store(hass).triggers.get(unique_id)


@callback
def async_upsert_trigger(hass: HomeAssistant, config: dict[str, Any], owner: Registration) -> DeviceTrigger:
    """Create the trigger (and the app's device) or update an existing one, owned by `owner` while it's open (the
    trigger stays after). Raises InvalidProperties."""
    trigger_type, subtype = _properties(config["ha_properties"])
    device_info = device_info_from_td(config.get(CONF_DEVICE))
    if device_info is None:
        raise InvalidProperties("A device trigger needs a device with identifiers or connections")
    entry = hass.data[DOMAIN][DATA_ENTRY]
    store = _store(hass)
    registry = dr.async_get(hass)
    existing = registry.async_get_device(
        identifiers=device_info.get("identifiers"), connections=device_info.get("connections")
    )
    if existing is not None:
        _check_unique(store, config[CONF_UNIQUE_ID], (existing.id, trigger_type, subtype))
    device = registry.async_get_or_create(config_entry_id=entry.entry_id, **device_info)

    previous = store.triggers.get(config[CONF_UNIQUE_ID])
    trigger = DeviceTrigger(config[CONF_UNIQUE_ID], device.id, trigger_type, subtype, owner)
    store.triggers[trigger.unique_id] = trigger

    @callback
    def release() -> None:
        if trigger.owner is owner:
            trigger.owner = None

    owner.on_end(release)
    if previous is not None and previous.device_id != device.id:
        _prune_device(hass, previous.device_id)
    return trigger


@callback
def async_update_trigger(hass: HomeAssistant, unique_id: str, properties: dict[str, Any]) -> bool:
    """Replace a trigger's type/subtype. False if it doesn't exist. Raises InvalidProperties."""
    store = _store(hass)
    trigger = store.triggers.get(unique_id)
    if trigger is None:
        return False
    trigger_type, subtype = _properties(properties)
    _check_unique(store, unique_id, (trigger.device_id, trigger_type, subtype))
    trigger.type, trigger.subtype = trigger_type, subtype
    return True


@callback
def async_remove_trigger(hass: HomeAssistant, unique_id: str) -> None:
    """Forget the trigger; automations attached to it stay but never fire."""
    trigger = _store(hass).triggers.pop(unique_id, None)
    if trigger is not None:
        _prune_device(hass, trigger.device_id)


@callback
def async_fire_trigger(hass: HomeAssistant, unique_id: str) -> bool:
    """Run the automations attached to the trigger. False if it doesn't exist."""
    store = _store(hass)
    trigger = store.triggers.get(unique_id)
    if trigger is None:
        return False
    # Triggers of one device with the same type/subtype fire together: HA can't tell them apart
    for job in list(store.attached.get(trigger.key, ())):
        hass.async_run_hass_job(job)
    return True


# HA's device trigger platform

async def async_get_triggers(hass: HomeAssistant, device_id: str) -> list[dict[str, str]]:
    """The triggers TypeDaemon registered on the device."""
    result = []
    seen: set[_Key] = set()
    for trigger in _store(hass).triggers.values():
        if trigger.device_id != device_id or trigger.key in seen:
            continue
        seen.add(trigger.key)
        item = {
            CONF_PLATFORM: "device",
            CONF_DOMAIN: DOMAIN,
            CONF_DEVICE_ID: device_id,
            CONF_TYPE: trigger.type,
        }
        if trigger.subtype is not None:
            item[CONF_SUBTYPE] = trigger.subtype
        result.append(item)
    return result


async def async_attach_trigger(
    hass: HomeAssistant, config: ConfigType, action: TriggerActionType, trigger_info: TriggerInfo
) -> CALLBACK_TYPE:
    """Run `action` when TypeDaemon fires a trigger of the device with the config's type/subtype."""
    store = _store(hass)
    key: _Key = (config[CONF_DEVICE_ID], config[CONF_TYPE], config.get(CONF_SUBTYPE))
    trigger_data = trigger_info["trigger_data"]
    description = f"{key[1]} {key[2]}" if key[2] else key[1]

    async def run() -> None:
        await action(
            {
                "trigger": {
                    **trigger_data,
                    CONF_PLATFORM: "device",
                    CONF_DOMAIN: DOMAIN,
                    CONF_DEVICE_ID: key[0],
                    CONF_TYPE: key[1],
                    CONF_SUBTYPE: key[2],
                    "description": description,
                }
            },
            None,
        )

    job = HassJob(run, f"TypeDaemon device trigger {description}")
    store.attached.setdefault(key, []).append(job)

    @callback
    def detach() -> None:
        jobs = store.attached.get(key, [])
        if job in jobs:
            jobs.remove(job)
        if not jobs:
            store.attached.pop(key, None)

    return detach
