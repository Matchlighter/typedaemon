"""Pytest setup for the companion integration (pytest-homeassistant-custom-component)."""

import importlib
from pathlib import Path
import sys
import types
from typing import Any
from unittest.mock import patch

import pytest

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

# The repo's custom_components/ is a namespace package, which loses to the regular `custom_components` package
# pytest-homeassistant-custom-component ships (testing_config/). Pin the package HA's loader imports to the repo's dir.
_custom_components = types.ModuleType("custom_components")
_custom_components.__path__ = [str(Path(__file__).resolve().parents[2] / "custom_components")]
sys.modules["custom_components"] = _custom_components


class _LazyBaseComponents(dict):
    """HA's base components, imported on first lookup."""

    def get(self, domain: str, default: Any = None) -> Any:
        if domain not in self:
            try:
                self[domain] = importlib.import_module(f"homeassistant.components.{domain}")
            except ImportError:
                return default
        return super().get(domain, default)


@pytest.fixture(autouse=True, scope="session")
def lazy_base_components():
    """Loading a services.yaml with supported-feature filters (eg fan's) makes HA import every base component, some of
    which (ai_task -> conversation, assist_pipeline, ...) need requirements this test venv doesn't install. Import
    only the components the filters name."""
    components = _LazyBaseComponents()
    with patch("homeassistant.helpers.service._base_components", lambda: components):
        yield


@pytest.fixture(autouse=True)
def unfrozen_router():
    """The bridge sets up entity platforms (eg camera, whose component adds HTTP views) when TypeDaemon first registers
    an entity of the domain, after HA started. HA's HTTP server keeps its router from freezing for this
    (`HomeAssistantHTTP.start`); the test client's app doesn't, so do the same."""
    with patch("aiohttp.web_urldispatcher.UrlDispatcher.freeze", lambda self: None):
        yield


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    """Load custom_components/ from the repo root."""
    yield


@pytest.fixture
async def setup(hass: HomeAssistant):
    """Set up the integration; returns its config entry."""
    entry = MockConfigEntry(domain="typedaemon")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


@pytest.fixture
async def ws(hass: HomeAssistant, setup, hass_ws_client):
    """A websocket client to the set-up integration."""
    return await hass_ws_client(hass)
