"""Custom alarm control panel entities TypeDaemon creates through the entity bridge (see entity.py)."""

from .entity import generic_platform

async_setup_entry = generic_platform(__name__)
