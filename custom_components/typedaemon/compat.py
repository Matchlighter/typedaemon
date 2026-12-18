"""Shims over differences between the HA versions the integration supports."""

try:
    # HA >= 2026.10 builds its schemas with probatio (voluptuous' successor, same API), which ignores voluptuous'
    # markers: a voluptuous `Required` in a schema extending one of HA's isn't enforced
    import probatio as vol
except ImportError:  # pragma: no cover
    import voluptuous as vol

__all__ = ["vol"]
