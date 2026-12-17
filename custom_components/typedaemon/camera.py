"""Cameras created by TypeDaemon through the entity bridge (see entity.py).

TypeDaemon sends `image` (the pushed still, base64), `stream_source`, `still_image_url` and `content_type` (of the
stills) as properties. `image` is sent only when it changes: an update without it keeps the last one. HA's `stream`
integration turns the stream URL into HLS/WebRTC (MQTT cameras can't carry a stream). Stills come from the pushed image,
else the still image URL, else the stream.
"""

from __future__ import annotations

import base64
import logging

from homeassistant.components.camera import DEFAULT_CONTENT_TYPE, Camera
from homeassistant.const import Platform
from homeassistant.core import callback
from homeassistant.helpers.httpx_client import get_async_client

from .entity import bridge_platform

_LOGGER = logging.getLogger(__name__)

GET_IMAGE_TIMEOUT = 10


def decode_image(value: str) -> bytes:
    """Property type of `image`: base64 from TypeDaemon, kept decoded."""
    return base64.b64decode(value, validate=True)


class CameraMixin:
    """The camera behaviour of TypeDaemon's cameras, on top of HA's `Camera`."""

    retained_properties = frozenset({"image"})

    _attr_image: bytes | None = None
    _attr_stream_source: str | None = None
    _attr_still_image_url: str | None = None
    _attr_content_type: str | None = None
    _last_image: bytes | None = None
    _applied_stream_source: str | None = None

    @callback
    def on_properties_applied(self) -> None:
        """Take the stills' content type. Hand a changed stream source to a running stream, or stop it when the source is gone."""
        self.content_type = self._attr_content_type or DEFAULT_CONTENT_TYPE
        source = self._attr_stream_source or None
        if source == self._applied_stream_source:
            return
        self._applied_stream_source = source
        if self.stream is None:
            return
        if source:
            self.stream.update_source(source)
        else:
            stream, self.stream = self.stream, None
            self.hass.async_create_task(stream.stop())

    @property
    def use_stream_for_stills(self) -> bool:
        """Grab stills from the stream unless TypeDaemon pushed an image or gave a still image URL."""
        return self._attr_image is None and not self._attr_still_image_url and bool(self._attr_stream_source)

    async def stream_source(self) -> str | None:
        """Return the stream URL pushed by TypeDaemon."""
        return self._attr_stream_source or None

    async def async_camera_image(
        self, width: int | None = None, height: int | None = None
    ) -> bytes | None:
        """The pushed image, else a still fetched from the still image URL, if one was given."""
        if self._attr_image is not None:
            return self._attr_image
        if not self._attr_still_image_url:
            return None
        try:
            response = await get_async_client(self.hass).get(
                self._attr_still_image_url,
                follow_redirects=True,
                timeout=GET_IMAGE_TIMEOUT,
            )
            response.raise_for_status()
            self._last_image = response.content
        except Exception as err:  # noqa: BLE001 - HTTP client exception types vary across HA versions
            _LOGGER.warning("Error fetching still image for %s: %s", self.entity_id, err)
        return self._last_image


async_setup_entry = bridge_platform(
    Platform.CAMERA,
    Camera,
    services={},
    property_types={"image": decode_image},
    mixins=(CameraMixin,),
)
