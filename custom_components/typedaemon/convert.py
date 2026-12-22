"""Conversions between the JSON TypeDaemon sends and receives and the Python values of HA's entity API.

HA's entity classes pass and take dataclasses and date/time objects (a todo list's `TodoItem`s, a calendar's
`CalendarEvent`s). `to_json` turns arguments into JSON for TypeDaemon; `json_type(hint)` builds a converter back to the
annotated type for the hints that need one.
"""

from __future__ import annotations

from collections.abc import Callable
import dataclasses
from datetime import date, datetime, time
from enum import Enum
import types
import typing
from typing import Any

from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util


def datetime_type(value: Any) -> datetime:
    """Converter for a datetime: TypeDaemon sends an ISO 8601 string."""
    if not isinstance(value, str) or (parsed := dt_util.parse_datetime(value)) is None:
        raise ValueError(f"expected an ISO 8601 datetime, got {value!r}")
    return parsed


def _iso(parse: Callable[[str], Any], what: str) -> Callable[[Any], Any]:
    def coerce(value: Any) -> Any:
        if not isinstance(value, str):
            raise ValueError(f"expected an ISO 8601 {what}, got {value!r}")
        return parse(value)

    return coerce


date_type = _iso(date.fromisoformat, "date")
time_type = _iso(time.fromisoformat, "time")


# Encoders of HA argument types JSON can't carry otherwise (eg an infrared command), registered by the platforms using them
_ENCODERS: dict[type, Callable[[Any], Any]] = {}


def register_json_encoder(cls: type, encode: Callable[[Any], Any]) -> None:
    """Have `to_json` encode instances of `cls` (and subclasses) with `encode`, which returns JSON (or values `to_json`
    takes)."""
    _ENCODERS[cls] = encode


def to_json(value: Any) -> Any:
    """`value` as JSON: dataclasses as objects without their None fields, dates and times as ISO 8601, enums as their
    values, sets and tuples as lists, types with a registered encoder (see `register_json_encoder`) as it says."""
    for cls, encode in _ENCODERS.items():
        if isinstance(value, cls):
            return to_json(encode(value))
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return {
            field.name: to_json(item)
            for field in dataclasses.fields(value)
            if (item := getattr(value, field.name)) is not None
        }
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, Enum):
        return to_json(value.value)
    if isinstance(value, dict):
        return {key: to_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [to_json(item) for item in value]
    return value


def type_hints(obj: Any) -> dict[str, Any]:
    """`obj`'s resolved annotations (a property's or cached_property's getter's for them); empty if they don't
    resolve."""
    obj = getattr(obj, "fget", None) or getattr(obj, "func", None) or obj
    try:
        return typing.get_type_hints(obj)
    except Exception:  # noqa: BLE001 - unresolvable annotations: nothing to convert
        return {}


def needs_conversion(hint: Any) -> bool:
    """Whether values of `hint` involve a dataclass, which JSON can't carry as is."""
    if dataclasses.is_dataclass(hint):
        return True
    return any(needs_conversion(arg) for arg in typing.get_args(hint))


_SCALAR_TYPES: dict[type, Callable[[Any], Any]] = {datetime: datetime_type, date: date_type, time: time_type}


def json_type(hint: Any) -> Callable[[Any], Any] | None:
    """A converter from JSON to annotation `hint`: dataclasses from objects, dates and times from ISO 8601, enums from
    their values, recursively through lists and unions. None when JSON values already fit `hint`. Converters raise
    ValueError for values that don't."""
    if hint is Any or hint is None or hint is type(None):
        return None
    origin = typing.get_origin(hint)
    if origin is typing.Union or origin is types.UnionType:
        return _union_type(typing.get_args(hint))
    if origin is list:
        (item_hint,) = typing.get_args(hint) or (Any,)
        if (item := json_type(item_hint)) is None:
            return None
        return lambda value: [item(v) for v in _expect(value, list, hint)]
    if origin is not None:
        return None
    if dataclasses.is_dataclass(hint):
        return _dataclass_type(hint)
    if hint in _SCALAR_TYPES:
        return _SCALAR_TYPES[hint]
    if isinstance(hint, type) and issubclass(hint, Enum):
        return hint
    return None


def _expect(value: Any, cls: type, hint: Any) -> Any:
    if not isinstance(value, cls):
        raise ValueError(f"expected {_name(hint)}, got {value!r}")
    return value


def _name(hint: Any) -> str:
    return getattr(hint, "__name__", None) or str(hint)


def _union_type(members: tuple[Any, ...]) -> Callable[[Any], Any] | None:
    converters = [(member, json_type(member)) for member in members if member is not type(None)]
    if all(convert is None for _, convert in converters):
        return None
    optional = type(None) in members
    names = " or ".join(_name(member) for member in members)

    def coerce(value: Any) -> Any:
        if value is None and optional:
            return None
        # The first member taking the value (eg `date | datetime`: a date-only string is a date)
        for member, convert in converters:
            try:
                if convert is not None:
                    return convert(value)
                if not isinstance(member, type) or isinstance(value, member):
                    return value
            except (ValueError, TypeError, KeyError):
                continue
        raise ValueError(f"expected {names}, got {value!r}")

    return coerce


def _dataclass_type(cls: type) -> Callable[[Any], Any]:
    hints = type_hints(cls)
    fields = {field.name: json_type(hints.get(field.name, Any)) for field in dataclasses.fields(cls) if field.init}

    def coerce(value: Any) -> Any:
        if isinstance(value, cls):
            return value
        _expect(value, dict, cls)
        if unknown := value.keys() - fields.keys():
            raise ValueError(f"{cls.__name__} has no {', '.join(sorted(unknown))}")
        kwargs = {
            key: item if (convert := fields[key]) is None or item is None else convert(item) for key, item in value.items()
        }
        try:
            return cls(**kwargs)
        except TypeError as err:
            raise ValueError(f"invalid {cls.__name__}: {err}") from err
        except HomeAssistantError as err:
            # The dataclass's own validation (eg CalendarEvent's)
            raise ValueError(str(err)) from err

    return coerce
