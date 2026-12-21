
import { TDAlarmControlPanel } from "./alarm_control_panel";
import { TDBinarySensor } from "./binary_sensor";
import { TDButton } from "./button";
import { TDCalendar } from "./calendar";
import { TDCamera } from "./camera";
import { TDClimate } from "./climate";
import { TDCover } from "./cover";
import { TDCustomEntity } from "./custom";
import { TDDate } from "./date";
import { TDDateTime } from "./datetime";
import { TDDeviceTracker } from "./device_tracker";
import { TDDeviceTrigger } from "./device_trigger";
import { TDEvent } from "./event";
import { TDFan } from "./fan";
import { TDGeoLocation } from "./geo_location";
import { TDHumidifier } from "./humidifier";
import { TDImage } from "./image";
import { TDInfraredEmitter, TDInfraredReceiver } from "./infrared";
import { TDLawnMower } from "./lawn_mower";
import { TDLight } from "./light";
import { TDLock } from "./lock";
import { TDMediaPlayer } from "./media_player";
import { TDNotify } from "./notify";
import { TDNumber } from "./number";
import { TDRadioFrequencyTransmitter } from "./radio_frequency";
import { TDRemote } from "./remote";
import { TDScene } from "./scene";
import { TDSiren } from "./siren";
import { TDStreamCamera } from "./stream_camera";
import { TDSelect } from "./select";
import { TDSensor } from "./sensor";
import { TDSwitch } from "./switch";
import { TDTag } from "./tag";
import { TDText } from "./text";
import { TDTime } from "./time";
import { TDTodoList } from "./todo";
import { TDUpdate } from "./update";
import { TDVacuum } from "./vacuum";
import { TDValve } from "./valve";
import { TDWaterHeater } from "./water_heater";
import { TDWeather } from "./weather";

export const domain_entities = {
    /** The `alarm_control_panel` entity class: `new ha.entity.alarm_control_panel(id, options)`, then `ha.registerEntity()` */
    alarm_control_panel: TDAlarmControlPanel,
    /** The `binary_sensor` entity class: `new ha.entity.binary_sensor(id, options)`, then `ha.registerEntity()` */
    binary_sensor: TDBinarySensor,
    /** The `button` entity class: `new ha.entity.button(id, options)`, then `ha.registerEntity()` */
    button: TDButton,
    /** The `calendar` entity class: `new ha.entity.calendar(id, options)`, then `ha.registerEntity()`. Integration backend only */
    calendar: TDCalendar,
    /** The `camera` entity class: `new ha.entity.camera(id, options)`, then `ha.registerEntity()` */
    camera: TDCamera,
    /** The `climate` entity class: `new ha.entity.climate(id, options)`, then `ha.registerEntity()` */
    climate: TDClimate,
    /** The `cover` entity class: `new ha.entity.cover(id, options)`, then `ha.registerEntity()` */
    cover: TDCover,
    /** The `custom` entity class: `new ha.entity.custom(id, options)`, then `ha.registerEntity()` */
    custom: TDCustomEntity,
    /** The `date` entity class: `new ha.entity.date(id, options)`, then `ha.registerEntity()` */
    date: TDDate,
    /** The `datetime` entity class: `new ha.entity.datetime(id, options)`, then `ha.registerEntity()` */
    datetime: TDDateTime,
    /** The `device_tracker` entity class: `new ha.entity.device_tracker(id, options)`, then `ha.registerEntity()` */
    device_tracker: TDDeviceTracker,
    /** The `device_trigger` entity class: `new ha.entity.device_trigger(id, options)`, then `ha.registerEntity()` */
    device_trigger: TDDeviceTrigger,
    /** The `event` entity class: `new ha.entity.event(id, options)`, then `ha.registerEntity()` */
    event: TDEvent,
    /** The `fan` entity class: `new ha.entity.fan(id, options)`, then `ha.registerEntity()` */
    fan: TDFan,
    /** The `geo_location` entity class: `new ha.entity.geo_location(id, options)`, then `ha.registerEntity()`. Integration backend only */
    geo_location: TDGeoLocation,
    /** The `humidifier` entity class: `new ha.entity.humidifier(id, options)`, then `ha.registerEntity()` */
    humidifier: TDHumidifier,
    /** The `image` entity class: `new ha.entity.image(id, options)`, then `ha.registerEntity()` */
    image: TDImage,
    /** The `infrared` emitter entity class (HA's infrared consumers send commands through it): `new ha.entity.infrared_emitter(id, options)`, then `ha.registerEntity()` */
    infrared_emitter: TDInfraredEmitter,
    /** The `infrared` receiver entity class (reports received signals to HA): `new ha.entity.infrared_receiver(id, options)`, then `ha.registerEntity()` */
    infrared_receiver: TDInfraredReceiver,
    /** The `lawn_mower` entity class: `new ha.entity.lawn_mower(id, options)`, then `ha.registerEntity()` */
    lawn_mower: TDLawnMower,
    /** The `light` entity class: `new ha.entity.light(id, options)`, then `ha.registerEntity()` */
    light: TDLight,
    /** The `lock` entity class: `new ha.entity.lock(id, options)`, then `ha.registerEntity()` */
    lock: TDLock,
    /** The `media_player` entity class (integration backend only): `new ha.entity.media_player(id, options)`, then `ha.registerEntity()` */
    media_player: TDMediaPlayer,
    /** The `notify` entity class: `new ha.entity.notify(id, options)`, then `ha.registerEntity()` */
    notify: TDNotify,
    /** The `number` entity class: `new ha.entity.number(id, options)`, then `ha.registerEntity()` */
    number: TDNumber,
    /** The `radio_frequency` transmitter entity class (HA's RF consumers send commands through it; integration backend only): `new ha.entity.radio_frequency_transmitter(id, options)`, then `ha.registerEntity()` */
    radio_frequency_transmitter: TDRadioFrequencyTransmitter,
    /** The `remote` entity class: `new ha.entity.remote(id, options)`, then `ha.registerEntity()`. Integration backend only */
    remote: TDRemote,
    /** The `scene` entity class: `new ha.entity.scene(id, options)`, then `ha.registerEntity()` */
    scene: TDScene,
    /** The `select` entity class: `new ha.entity.select(id, options)`, then `ha.registerEntity()` */
    select: TDSelect,
    /** The `siren` entity class: `new ha.entity.siren(id, options)`, then `ha.registerEntity()` */
    siren: TDSiren,
    /** The `sensor` entity class: `new ha.entity.sensor(id, options)`, then `ha.registerEntity()` */
    sensor: TDSensor,
    /** @deprecated Use `camera` with the `stream_source` option. HA `camera` whose state is its stream URL, always via the companion integration */
    stream_camera: TDStreamCamera,
    /** The `switch` entity class: `new ha.entity.switch(id, options)`, then `ha.registerEntity()` */
    switch: TDSwitch,
    /** The `tag` entity class: `new ha.entity.tag(id, options)`, then `ha.registerEntity()` */
    tag: TDTag,
    /** The `text` entity class: `new ha.entity.text(id, options)`, then `ha.registerEntity()` */
    text: TDText,
    /** The `time` entity class: `new ha.entity.time(id, options)`, then `ha.registerEntity()` */
    time: TDTime,
    /** The `todo` entity class: `new ha.entity.todo(id, options)`, then `ha.registerEntity()`. Integration backend only */
    todo: TDTodoList,
    /** The `update` entity class: `new ha.entity.update(id, options)`, then `ha.registerEntity()` */
    update: TDUpdate,
    /** The `vacuum` entity class: `new ha.entity.vacuum(id, options)`, then `ha.registerEntity()` */
    vacuum: TDVacuum,
    /** The `valve` entity class: `new ha.entity.valve(id, options)`, then `ha.registerEntity()` */
    valve: TDValve,
    /** The `water_heater` entity class: `new ha.entity.water_heater(id, options)`, then `ha.registerEntity()` */
    water_heater: TDWaterHeater,
    /** The `weather` entity class: `new ha.entity.weather(id, options)`, then `ha.registerEntity()`. Integration backend only */
    weather: TDWeather,
}
