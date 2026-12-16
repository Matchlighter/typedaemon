"""Alarm control panels created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.alarm_control_panel import (
    AlarmControlPanelEntity,
    AlarmControlPanelEntityFeature,
    AlarmControlPanelState,
    CodeFormat,
)
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.ALARM_CONTROL_PANEL,
    AlarmControlPanelEntity,
    services={
        "async_alarm_arm_home": "arm_home",
        "async_alarm_arm_away": "arm_away",
        "async_alarm_arm_night": "arm_night",
        "async_alarm_arm_vacation": "arm_vacation",
        "async_alarm_arm_custom_bypass": "arm_custom_bypass",
        "async_alarm_disarm": "disarm",
        "async_alarm_trigger": "trigger",
    },
    property_types={
        "supported_features": flags(AlarmControlPanelEntityFeature),
        "alarm_state": AlarmControlPanelState,
        "code_format": CodeFormat,
    },
)
