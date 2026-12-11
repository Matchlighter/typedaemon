
import type { HassEntity, HassEvent } from 'home-assistant-js-websocket'

import { Application, get_app, ha, mqtt, persistence, resumable, schedule, sleep, lifecycle, get_plugin, current } from "@td"
import * as mobx from 'mobx'

// TypeDaemon uses MobX to make things automatically react when values change
// Read more about MobX here: https://mobx.js.org/README.html

// The type argument to `Application` is used to type-check this app's `config` in `typedaemon_config.ts`
export default class MyApp extends Application<{ some_option: string }> {

    // Make a property automatically persist to disk, surviving restarts
    @persistence.property
    accessor pvalue = 1;

    // Perform logic when the application starts
    @lifecycle.on_started
    async handle_app_started() {
        // Publish something via MQTT. Objects will be automatically converted to JSON strings
        mqtt.publish("bob/boberts", { a: 1 })

        // Imperatively subscribe to an MQTT topic
        mqtt.subscribe("#", console.log)

        // Get the state of some entity in Home Assistant
        console.log(ha.states['input_select.test'])

        // Mobx autorun can be used to automatically run JS when an observed value changes
        mobx.autorun(() => {
            console.log("Input 'test' changed:", ha.states['input_select.test'])
        });

        // Access custom config parameters from `typedaemon_config.ts`:
        this.config['your_param'];
        // or
        current.config['your_param'];
    }

    // Advanced: You can also/alternatively provide an initialize method.
    // It is executed _before_ the application is considered started and _before_ TypeDaemon @annotations are fully applied, so
    // you should be wary and understand that @annotations may not yet be fully setup.
    async initialize() { }

    // Create a Button Helper in Home Assistant that will call the method when it is pressed
    @ha.button({ id: "td_button", name: "TD Button" })
    btn() {
        console.log("PRESSED")
    }

    // Create a Dropdown Helper in Home Assistant, syncing (2-way) it's state to `input_select_value`.
    @ha.input.select(['A', 'B', 'C'], { name: "TD Test" })
    accessor input_select_value = 'B';

    // Create a Sensor entity in Home Assistant.
    // MobX @computed is automatically applied, so any changes to observed MobX observables - in this
    // case just `input_select_value` (which has MobX @observable automatically applied by `@ha.input.select`) - will
    // automatically update the sensor value in Home Assistant
    @ha.entity.sensor({ id: "test", name: "TD Test Sensor" })
    get test_sensor() {
        return this.input_select_value?.charCodeAt(0);
    }

    // Run some logic when a Home Assistant entity changes
    @ha.subscribe_state(["binary_sensor.front_door", "binary_sensor.back_door", "binary_sensor.garage_side_door"])
    handle_door_state(new_state: HassEntity, old_state, entity: string) { }

    // Run some logic when a Home Assistant event fires (eg a remote button press), optionally filtered by `event.data`
    @ha.subscribe_events("zha_event", { device_id: "<device_id>", command: "on" })
    handle_remote_on(event: HassEvent) { }

    // Do something everyday at 4:30AM (Hover over the second `schedule` to see more accepted date formats)
    @schedule.schedule("4:30 AM")
    scheduled_task() { }

    // Subscribe to a MQTT topic or wildcard
    @mqtt.subscribe("tele/tasmota_A97004/#")
    mqtt_test(topic: string, payload: any) {
        console.log(topic, payload)
    }

    // Mark an async method as a resumable automation
    // (Hover over @resumable to see more info)
    @resumable
    async some_resumable(x) {
        let y = 5

        // Resumable methods can safely call other Resumable methods
        await this.some_other_resumable(2);

        // ...including from other applications
        await get_app("other_app_id").callMethod("method_in_other_app", [1, 2, 3]);

        // Sleep/wait for 5000ms/5s
        const mslate = await sleep(5000)
        console.log("SLEEP END", mslate / 1000, x, y)
    }

    @resumable
    async some_other_resumable(x) {
        console.log("SLEEP 2 START", x)
        const mslate = await sleep(5000)
        console.log("SLEEP 2 END", mslate / 1000, x)
    }

    // Perform logic when the application shutsdown
    shutdown() { }
    // or
    @lifecycle.on_shutdown
    more_shutdown_logic() { }

    // Advanced: Perform custom logic when the configuration changes instead of the automatically restarting the app
    configuration_updated() { }

    @lifecycle.on_started
    async handle_app_started_advanced() {
        // Advanced: Everything you can do via decorators should be doable imperatively.
        // This is useful for more advanced/dynamic use cases, or if you just don't like decorators.
        const btn1 = new ha.button("test", { name: "Some Button" });
        btn1.on_pressed = () => {
            console.log("Pressed");
        }
        ha.registerEntity(btn1);
    }
}

// Advanced: Multiple HA instances or non-default plugin configuration:
// Each plugin (HA, MQTT) has a default id in the config file. The plugin APIs exported from @td (eg ha, mqtt) use the default config.
// If you have multiple configs (or for some reason can't use the default naming), the default plugin API exports will not work. Instead,
// you'll need to use `get_plugin("plugin_id")`. (Wrapped in a function here because this config has no such plugins; `get_plugin` throws for unknown ids)
function multiple_instances_example() {
    const ha2 = get_plugin<typeof ha>("home_assistant2");
    const ha3 = get_plugin<typeof ha>(current.config['home_asistant_plugin_id']);
}
