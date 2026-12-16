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
    """Loading a services.yaml with supported-feature filters (eg fan's) makes HA import every base component
    (`homeassistant.helpers.service._base_components`), some of which need requirements this test venv doesn't install.
    Import only the components the filters name.

    Not fixable through requirements.txt: assist_pipeline (via ai_task, assist_satellite) imports pymicro-vad and
    pyspeex-noise, which don't build on Python 3.14 (HA 2026.10.4). Remove once they do (or HA stops importing every
    base component), adding conversation's, assist_pipeline's and tts' requirements instead."""
    components = _LazyBaseComponents()
    with patch("homeassistant.helpers.service._base_components", lambda: components):
        yield


@pytest.fixture(autouse=True)
def unfrozen_router():
    """The bridge sets up entity platforms (eg camera, whose component adds HTTP views) when TypeDaemon first registers
    an entity of the domain, after HA started. HA's HTTP server keeps its router from freezing for this
    (`HomeAssistantHTTP.start`); the aiohttp test server behind `hass_ws_client` freezes it, so do what HA does.

    Not a workaround for the integration: production HA behaves like this. Remove if
    pytest-homeassistant-custom-component's test server stops freezing the router."""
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
