"""Scenes created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.scene import Scene
from homeassistant.const import Platform

from .entity import bridge_platform

# `Scene` (not `BaseScene`): its `scene.turn_on` handler records the activation, then calls `async_activate`
async_setup_entry = bridge_platform(
    Platform.SCENE,
    Scene,
    services={"async_activate": "pressed"},
)
