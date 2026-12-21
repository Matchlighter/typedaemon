/**
 * Types used by the `@td` API, for apps that need to name them (`import type { ActionCall } from "@td/types"`).
 * Kept out of `@td` itself so its exports stay the API.
 * @module @td/types
 */

export type { AppEntryConfiguration } from "./hypervisor/config_app"
export type { LogLevel } from "./hypervisor/logging"

export type { AppProxy } from "./runtime/application"
export type { WhenOptions, RepeatConfig, ResumeConfig, WhenDecorator } from "./runtime/when";
export type { WaitOptions } from "./runtime/wait";
export type { SleeperPromise } from "./runtime/sleep";
export type { ScriptOptions } from "./runtime/script/store";
export type { ResumablePromise, ICancellablePromise, CancellableResumablePromise, PromiseCancelled } from "./runtime/resumable/resumable_promise";
export type { CrosscallConfig, CrossqueryConfig } from "./hypervisor/cross_call";
export type { PersistentEntryOptions } from "./hypervisor/persistent_storage";

export type { HomeAssistantApi, FullState, ActionField, ActionOptions, ActionCall, ActionResponse, WebhookMethods, WebhookOptions, WebhookPayload, HassEntities, HassEntity, HassEvent, HassService, HassServiceTarget, HassBoolean, EventDataFilter, EntityClass, EntityClassConstructor, EntityClassOptions, EntityDomain, EntityClassForDomain, EntityOptionsForDomain } from "./plugins/home_assistant/api"
export type { EntityRegistrationOptions } from "./plugins/home_assistant/api_entities"
export type { HomeAssistantPluginConfig, HomeAssistantAppConfig } from "./plugins/home_assistant/plugin"
export type { TDDevice, TDDeviceOptions, TDDeviceInfo, EntityDeviceOption, TDEntity, EntityOptions, InputEntity, InputButton, InputSelect, InputOptions, HelperOptions as InputHelperOptions, NumberInputOptions, ButtonOptions as InputButtonOptions, SelectOptions as InputSelectOptions } from "./plugins/home_assistant/entity_api"
export type { TDAbstractEntity, TDAbstractEntityOptions, DiscoveryData } from "./plugins/home_assistant/entity_api/general"
export type { BooleanEntityClass, EntityClassType, CommandHandlers, HATemplate, EntityOptionsCommon, EntityOptionsCommonW, MqttOptionsCommon, MqttOptionsCommonW, MqttEntityOptions } from "./plugins/home_assistant/entity_api/domains/base"
export type * from "./plugins/home_assistant/entity_api/domains/alarm_control_panel"
export type * from "./plugins/home_assistant/entity_api/domains/binary_sensor"
export type * from "./plugins/home_assistant/entity_api/domains/button"
export type * from "./plugins/home_assistant/entity_api/domains/calendar"
export type * from "./plugins/home_assistant/entity_api/domains/camera"
export type * from "./plugins/home_assistant/entity_api/domains/climate"
export type * from "./plugins/home_assistant/entity_api/domains/cover"
export type * from "./plugins/home_assistant/entity_api/domains/custom"
export type * from "./plugins/home_assistant/entity_api/domains/date"
export type * from "./plugins/home_assistant/entity_api/domains/datetime"
export type * from "./plugins/home_assistant/entity_api/domains/device_tracker"
export type * from "./plugins/home_assistant/entity_api/domains/device_trigger"
export type * from "./plugins/home_assistant/entity_api/domains/event"
export type * from "./plugins/home_assistant/entity_api/domains/fan"
export type * from "./plugins/home_assistant/entity_api/domains/geo_location"
export type * from "./plugins/home_assistant/entity_api/domains/humidifier"
export type * from "./plugins/home_assistant/entity_api/domains/image"
export type * from "./plugins/home_assistant/entity_api/domains/infrared"
export type * from "./plugins/home_assistant/entity_api/domains/lawn_mower"
export type * from "./plugins/home_assistant/entity_api/domains/light"
export type * from "./plugins/home_assistant/entity_api/domains/lock"
export type * from "./plugins/home_assistant/entity_api/domains/media_player"
export type * from "./plugins/home_assistant/entity_api/domains/notify"
export type * from "./plugins/home_assistant/entity_api/domains/number"
export type * from "./plugins/home_assistant/entity_api/domains/radio_frequency"
export type * from "./plugins/home_assistant/entity_api/domains/raw_signal"
export type * from "./plugins/home_assistant/entity_api/domains/remote"
export type * from "./plugins/home_assistant/entity_api/domains/scene"
export type * from "./plugins/home_assistant/entity_api/domains/select"
export type * from "./plugins/home_assistant/entity_api/domains/sensor"
export type * from "./plugins/home_assistant/entity_api/domains/siren"
export type * from "./plugins/home_assistant/entity_api/domains/stream_camera"
export type * from "./plugins/home_assistant/entity_api/domains/switch"
export type * from "./plugins/home_assistant/entity_api/domains/tag"
export type * from "./plugins/home_assistant/entity_api/domains/temporal"
export type * from "./plugins/home_assistant/entity_api/domains/text"
export type * from "./plugins/home_assistant/entity_api/domains/time"
export type * from "./plugins/home_assistant/entity_api/domains/todo"
export type * from "./plugins/home_assistant/entity_api/domains/update"
export type * from "./plugins/home_assistant/entity_api/domains/vacuum"
export type * from "./plugins/home_assistant/entity_api/domains/valve"
export type * from "./plugins/home_assistant/entity_api/domains/water_heater"
export type * from "./plugins/home_assistant/entity_api/domains/weather"

export type { MqttApi, SubscribeOptions, PublishOptions, MqttMessageHandler, Unsubscriber } from "./plugins/mqtt/api"
export type { MQTTPluginConfig } from "./plugins/mqtt/plugin"
export type { HttpApi, RequestHandler } from "./plugins/http/api"
export type { HttpPluginConfig } from "./plugins/http/plugin"
export type {
    PluginConfiguration, PluginEntryConfiguration, BasePluginConfig, OtherPluginConfig,
    PluginRegistry, PluginRegistration, PluginType, PluginConfig, PluginAppConfig, PluginApiOf, AppPluginsConfiguration,
    PluginTypeWithApi, SourcePluginConfig, PluginIdRegistry, PluginIdApi, PluginIdWithApi,
} from "./hypervisor/config_plugin"
export type { Annotable } from "./plugins/base"
export type { FuncOrNew } from "./common/alternative_calls"
