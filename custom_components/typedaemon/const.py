"""Constants for the TypeDaemon integration."""

DOMAIN = "typedaemon"

# The websocket protocol this integration speaks (`typedaemon/info`), independent of its release version. Bump it with
# TypeDaemon's INTEGRATION_PROTOCOL (src/plugins/home_assistant/integration_compat.ts) when TypeDaemon starts relying on
# a command or field added here. Raise MIN_PROTOCOL_VERSION when a change stops serving an older TypeDaemon.
PROTOCOL_VERSION = 1
MIN_PROTOCOL_VERSION = 1

CONF_CALL_ID = "call_id"
CONF_ERROR = "error"
CONF_FIELDS = "fields"
CONF_RESPONSE = "response"
CONF_SERVICE = "service"
CONF_UNIQUE_ID = "unique_id"
CONF_DEVICE = "device"
CONF_WEBHOOK_ID = "webhook_id"
CONF_ALLOWED_METHODS = "allowed_methods"
CONF_LOCAL_ONLY = "local_only"

DATA_SERVICES = "services"
DATA_PENDING_CALLS = "pending_calls"
DATA_WEBHOOKS = "webhooks"
DATA_ENTITIES = "entities"
DATA_BRIDGE_PLATFORMS = "bridge_platforms"
CONF_DOMAIN = "domain"
CONF_HA_PROPERTIES = "ha_properties"
CONF_AVAILABLE = "available"
CONF_DEFAULT_ENTITY_ID = "default_entity_id"
CONF_OWNER_KEY = "owner_key"
DATA_ENTRY = "entry"
DATA_FORWARDED_PLATFORMS = "forwarded_platforms"
DATA_PLATFORM_LOCKS = "platform_locks"
CONF_SERVICES = "services"
DATA_TRIGGERS = "triggers"
DATA_ENTITY_LOCKS = "entity_locks"
