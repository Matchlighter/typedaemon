"""Weather entities created by TypeDaemon through the entity bridge (see entity.py).

Forecasts come from TypeDaemon's handlers (`async_forecast_*` forwarded); TypeDaemon reports changed forecasts with
`typedaemon/entity/fire` (`forecast_types`, all when left out), which pushes them to HA's forecast subscribers.
"""

from collections.abc import Callable, Iterable
import logging
from typing import Any

from homeassistant.components import weather
from homeassistant.components.weather import WeatherEntity
from homeassistant.components.weather.const import (
    VALID_UNITS_PRECIPITATION,
    VALID_UNITS_PRESSURE,
    VALID_UNITS_TEMPERATURE,
    VALID_UNITS_VISIBILITY,
    VALID_UNITS_WIND_SPEED,
)
from homeassistant.const import Platform
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError

from .entity import bridge_platform, temperature_unit_type

_LOGGER = logging.getLogger(__name__)

FORECAST_TYPES = ("daily", "hourly", "twice_daily")

# HA's conditions (`ATTR_CONDITION_*` but `condition_class`, which names the attribute)
CONDITIONS = frozenset(
    value for name, value in vars(weather).items() if name.startswith("ATTR_CONDITION_") and name != "ATTR_CONDITION_CLASS"
)


def one_of(valid: Iterable[str], what: str) -> Callable[[Any], str]:
    """Property type for a value that must be one of `valid`."""
    valid = frozenset(valid)

    def coerce(value: Any) -> str:
        if value not in valid:
            raise ValueError(f"{value!r} is not a {what} ({', '.join(sorted(valid))})")
        return value

    return coerce


_temperature_unit = one_of(VALID_UNITS_TEMPERATURE, "temperature unit")


def weather_temperature_unit(value: Any) -> str:
    """Property type for a weather temperature unit: `C` or `F` (or HA's `°C`/`°F`), not kelvin."""
    return _temperature_unit(temperature_unit_type(value))


class ForecastUpdates:
    """Mixin: `typedaemon/entity/fire` pushes the forecasts of `forecast_types` (all if left out) to HA's subscribers."""

    @callback
    def async_fire(self, msg: dict[str, Any]) -> bool:
        if self.hass is not None:
            # Not eagerly: the fire is answered before HA asks TypeDaemon for the forecasts
            self.hass.async_create_task(
                self._async_push_forecasts(msg.get("forecast_types", FORECAST_TYPES)),
                f"{self.entity_id} forecast update",
                eager_start=False,
            )
        return True

    async def _async_push_forecasts(self, forecast_types: Iterable[str]) -> None:
        # One type at a time, so a forecast TypeDaemon fails to give doesn't keep the others from their subscribers
        for forecast_type in forecast_types:
            try:
                await self.async_update_listeners([forecast_type])
            except (HomeAssistantError, ValueError) as err:
                _LOGGER.warning("Error updating the %s forecast of %s: %s", forecast_type, self.entity_id, err)


async_setup_entry = bridge_platform(
    Platform.WEATHER,
    WeatherEntity,
    services={
        "async_forecast_daily": "forecast_daily",
        "async_forecast_hourly": "forecast_hourly",
        "async_forecast_twice_daily": "forecast_twice_daily",
    },
    property_types={
        "condition": one_of(CONDITIONS, "weather condition"),
        "native_temperature_unit": weather_temperature_unit,
        "native_pressure_unit": one_of(VALID_UNITS_PRESSURE, "pressure unit"),
        "native_wind_speed_unit": one_of(VALID_UNITS_WIND_SPEED, "wind speed unit"),
        "native_visibility_unit": one_of(VALID_UNITS_VISIBILITY, "visibility unit"),
        "native_precipitation_unit": one_of(VALID_UNITS_PRECIPITATION, "precipitation unit"),
    },
    mixins=(ForecastUpdates,),
)
