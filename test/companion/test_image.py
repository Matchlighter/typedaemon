"""Images through the entity bridge: TypeDaemon sends the URL, HA fetches it."""

from homeassistant.components.image import ImageEntity
from homeassistant.core import HomeAssistant

from bridge import command, register_entity

UID = "td-app1-image-cam"
ENTITY_ID = "image.app_device_cam"


async def register(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "image", UID, {"name": "Cam", **props})
    await hass.async_block_till_done()


async def update(hass: HomeAssistant, ws, **props) -> None:
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="image", ha_properties={"name": "Cam", **props})
    assert msg["success"], msg
    await hass.async_block_till_done()


def entity(hass: HomeAssistant) -> ImageEntity:
    return hass.data["image"].get_entity(ENTITY_ID)


async def test_state_is_unknown_without_an_image(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, image_url=None)
    assert hass.states.get(ENTITY_ID).state == "unknown"
    assert await entity(hass).async_image() is None


async def test_url_is_the_image_source(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, image_url="http://example.test/a.png")
    state = hass.states.get(ENTITY_ID)
    assert entity(hass).image_url == "http://example.test/a.png"
    assert state.state != "unknown"
    assert state.attributes["entity_picture"].startswith("/api/image_proxy/image.app_device_cam?token=")


async def test_new_url_marks_a_new_image(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, image_url="http://example.test/a.png")
    first = hass.states.get(ENTITY_ID)
    ent = entity(hass)
    ent._cached_image = object()  # an image fetched from the old URL

    await update(hass, ws, image_url="http://example.test/a.png")
    assert ent._cached_image is not None  # same URL: untouched

    await update(hass, ws, image_url="http://example.test/b.png")
    second = hass.states.get(ENTITY_ID)
    assert ent._cached_image is None
    assert ent.image_url == "http://example.test/b.png"
    assert second.state > first.state
    assert second.attributes["access_token"] != first.attributes["access_token"]
