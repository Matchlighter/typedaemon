"""Geolocation events created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.geo_location import GeolocationEvent
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(Platform.GEO_LOCATION, GeolocationEvent, services={})
