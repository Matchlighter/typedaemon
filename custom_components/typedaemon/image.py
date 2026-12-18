"""Images created by TypeDaemon through the entity bridge (see entity.py).

TypeDaemon sends the image's URL (`image_url`); HA fetches it when someone views the image. The image's state (the time
it last changed) is the time TypeDaemon last sent a different URL.
"""

from __future__ import annotations

from homeassistant.components.image import ImageEntity
from homeassistant.const import Platform
from homeassistant.core import callback
from homeassistant.util import dt as dt_util

from .entity import bridge_platform


class ImageMixin:
    """Image behaviour of TypeDaemon's images on top of HA's `ImageEntity`."""

    _applied_image_url: str | None = None

    @callback
    def on_properties_applied(self) -> None:
        """A different URL is a new image: stamp it, drop the cached bytes, rotate the access token."""
        url = getattr(self, "_attr_image_url", None)
        if url == self._applied_image_url:
            return
        self._applied_image_url = url
        self._cached_image = None
        self._attr_image_last_updated = dt_util.utcnow()
        self.async_update_token()


async_setup_entry = bridge_platform(
    Platform.IMAGE,
    ImageEntity,
    services={},
    mixins=(ImageMixin,),
)
