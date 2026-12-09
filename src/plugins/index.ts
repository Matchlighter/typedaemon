
import { HomeAssistantPlugin } from "./home_assistant/plugin";
import { HttpPlugin } from "./http/plugin";
import { MqttPlugin } from "./mqtt/plugin";

/** @internal */
export const PLUGIN_TYPES = {
    "home_assistant": HomeAssistantPlugin,
    "mqtt": MqttPlugin,
    "http": HttpPlugin,
}

export { api as ha } from "./home_assistant/api"
export type * from "./home_assistant/entity_ids"
export { api as mqtt } from "./mqtt/api"
export { api as http } from "./http/api"

// Types used by the APIs above, so apps can name them (`import type { ActionCall } from "@td"`)
export type { HomeAssistantApi, FullState, ActionField, ActionOptions, ActionCall, ActionResponse, WebhookMethods, WebhookPayload, HassEntities, HassEntity, HassEvent, HassService, HassServiceTarget, HassBoolean, EventDataFilter, EntityClass, EntityClassConstructor, EntityClassOptions, EntityDomain, EntityClassForDomain, EntityOptionsForDomain } from "./home_assistant/api"
export type { EntityRegistrationOptions } from "./home_assistant/api_entities"
export type { HomeAssistantPluginConfig } from "./home_assistant/plugin"
export type { TDDevice, TDEntity, EntityOptions, InputEntity, InputButton, InputSelect, InputOptions, NumberInputOptions, ButtonOptions as InputButtonOptions, SelectOptions as InputSelectOptions } from "./home_assistant/entity_api"
export type { TDAbstractEntity, TDAbstractEntityOptions } from "./home_assistant/entity_api/general"
export type { BooleanEntityClass, EntityClassType, CommandHandlers, HATemplate, EntityOptionsCommon, EntityOptionsCommonW } from "./home_assistant/entity_api/domains/base"
export type * from "./home_assistant/entity_api/domains/alarm_control_panel"
export type * from "./home_assistant/entity_api/domains/binary_sensor"
export type * from "./home_assistant/entity_api/domains/button"
export type * from "./home_assistant/entity_api/domains/camera"
export type * from "./home_assistant/entity_api/domains/climate"
export type * from "./home_assistant/entity_api/domains/cover"
export type * from "./home_assistant/entity_api/domains/custom"
export type * from "./home_assistant/entity_api/domains/device_tracker"
export type * from "./home_assistant/entity_api/domains/device_trigger"
export type * from "./home_assistant/entity_api/domains/event"
export type * from "./home_assistant/entity_api/domains/fan"
export type * from "./home_assistant/entity_api/domains/humidifier"
export type * from "./home_assistant/entity_api/domains/image"
export type * from "./home_assistant/entity_api/domains/light"
export type * from "./home_assistant/entity_api/domains/lock"
export type * from "./home_assistant/entity_api/domains/number"
export type * from "./home_assistant/entity_api/domains/scene"
export type * from "./home_assistant/entity_api/domains/select"
export type * from "./home_assistant/entity_api/domains/sensor"
export type * from "./home_assistant/entity_api/domains/siren"
export type * from "./home_assistant/entity_api/domains/stream_camera"
export type * from "./home_assistant/entity_api/domains/switch"
export type * from "./home_assistant/entity_api/domains/tag"
export type * from "./home_assistant/entity_api/domains/text"
export type * from "./home_assistant/entity_api/domains/update"
export type * from "./home_assistant/entity_api/domains/vacuum"
export type * from "./home_assistant/entity_api/domains/water_heater"

export type { MqttApi, SubscribeOptions, PublishOptions, MqttMessageHandler, Unsubscriber } from "./mqtt/api"
export type { MQTTPluginConfig } from "./mqtt/plugin"
export type { HttpApi, RequestHandler } from "./http/api"
export type { HttpPluginConfig } from "./http/plugin"
export type { PluginConfiguration, BasePluginConfig, OtherPluginConfig } from "../hypervisor/config_plugin"
export type { Annotable } from "./base"
export type { COD2ReturnSignatureBase, COD2ReturnSignatureDirect, COD2ReturnSignatureWithDirect } from "./util"
export type { FuncOrNew } from "../common/alternative_calls"
