"""`typedaemon/info`: what the integration speaks, so TypeDaemon can tell whether either side needs updating."""

import json
from pathlib import Path

from homeassistant.core import HomeAssistant

from bridge import command

MANIFEST = Path(__file__).resolve().parents[2] / "custom_components" / "typedaemon" / "manifest.json"


async def test_info_reports_protocol_and_release(hass: HomeAssistant, ws) -> None:
    msg = await command(ws, "typedaemon/info")
    assert msg["success"], msg
    result = msg["result"]
    assert result["protocol"] >= result["min_protocol"] >= 1
    assert result["version"] == json.loads(MANIFEST.read_text())["version"]
    assert result["loaded"] is True


async def test_info_after_unload(hass: HomeAssistant, setup, ws) -> None:
    assert await hass.config_entries.async_unload(setup.entry_id)
    msg = await command(ws, "typedaemon/info")
    assert msg["success"], msg
    assert msg["result"]["loaded"] is False
