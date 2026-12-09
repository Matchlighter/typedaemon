import { entityStateKey } from "./storage_keys";

import { action, computed, observable } from "mobx";

import { ClassAccessorDecorator, ClassGetterDecorator, ClassMethodDecorator } from "@matchlighter/common_library/decorators/20223fills";
import { optional_config_decorator } from "@matchlighter/common_library/decorators/utils";

import { funcOrNew } from "../../common/alternative_calls";
import { chainedDecorators, dec_once } from "../../common/decorators";
import { current } from "../../hypervisor/current";
import { logPluginClientMessage } from "../../hypervisor/logging";
import { persistence } from "../../runtime/persistence";
import { Annotable, assert_application_context, client_call_safe, getOrCreateLocalData, notePluginAnnotation } from "../base";
import { appmobx } from "../mobx";
import { ButtonOptions, HassBoolean, InputButton, InputEntity, InputOptions, InputSelect, NumberInputOptions, TDEntity } from "./entity_api";
import { trackAutocleanEntity } from "./entity_api/auto_cleaning";
import { domain_entities } from "./entity_api/domains";
import { EntityClass, EntityClassConstructor, EntityClassOptions, EntityClassType } from "./entity_api/domains/base";
import { EntityStore } from "./entity_api/store";
import { HomeAssistantPlugin } from "./plugin";

import type { TDBinarySensor } from "./entity_api/domains/binary_sensor";
import type { TDButton } from "./entity_api/domains/button";
import type { TDCamera } from "./entity_api/domains/camera";
import type { TDDeviceTracker } from "./entity_api/domains/device_tracker";
import type { TDImage } from "./entity_api/domains/image";
import type { TDNumber } from "./entity_api/domains/number";
import type { TDScene } from "./entity_api/domains/scene";
import type { TDSelect } from "./entity_api/domains/select";
import type { TDSensor } from "./entity_api/domains/sensor";
import type { TDStreamCamera } from "./entity_api/domains/stream_camera";
import type { TDSwitch } from "./entity_api/domains/switch";
import type { TDText } from "./entity_api/domains/text";

/** Options of `ha.registerEntity`, also accepted by the entity decorators */
export interface EntityRegistrationOptions {
    /** If `true`, entity will be added to the auto-clean registry - if it's not registered again on the next app start up, it will be removed from HA */
    auto_clean?: boolean,

    /** TD Helper; If `true`, the entity's state will be persisted across app restarts using the persistence API */
    persist_state?: boolean,
}

function separateRegistrationOptions<O extends {}>(opts: O & EntityRegistrationOptions) {
    const entity_options = opts;
    const registration_options = {};
    for (let k of ['auto_clean', 'persist_state'] satisfies (keyof EntityRegistrationOptions)[]) {
        if (k in entity_options) {
            registration_options[k] = entity_options[k];
            delete entity_options[k];
        }
    }
    return {
        registration_options: registration_options as EntityRegistrationOptions,
        entity_options: entity_options as O,
    }
}

export const _entitySubApi = (_plugin: () => HomeAssistantPlugin) => {
    const _entity_store = () => {
        assert_application_context();
        return EntityStore.forApplication(_plugin(), current.application);
    }

    // ========= Shared Entity Helpers ========= //
    /**
     * Register an entity created with `new` (eg `new ha.entity.switch(...)`) in HA. It is marked unavailable when the
     * app stops. Decorators register their entities themselves, with `auto_clean` on by default.
     */
    async function registerEntity<T extends EntityClass<any, any>>(entity: T, options?: EntityRegistrationOptions): Promise<T>
    async function registerEntity<T extends TDEntity<any>>(entity: T, options?: Omit<EntityRegistrationOptions, 'persist_state'>): Promise<T>
    async function registerEntity(entity: TDEntity<any>, options?: EntityRegistrationOptions) {
        const store = _entity_store();
        await store.registerEntity(entity);

        if (options?.auto_clean) {
            trackAutocleanEntity(store, entity);
        }

        if (options?.persist_state) {
            const ent = entity as EntityClass<any, any>;
            const pkey = entityStateKey(entity.uuid);

            if (persistence.has(pkey)) {
                const p = persistence.get(pkey) as any;
                ent.setState(p?.state, p?.attrs);
            }

            appmobx.reaction(() => ({ state: ent.state, attrs: ent.state_attrs }), (x) => {
                persistence.set(pkey, x);
            });
        }

        return entity;
    }

    /** Register the Entity and (if created via decorator) add it to the auto-remove registry */
    async function registerEntityFromDecorator(entity: TDEntity<any>, options?: EntityRegistrationOptions) {
        return await registerEntity(entity, {
            auto_clean: current.application.state == 'starting',
            ...options,
        })
    }

    function _linkFieldEntityBase<T extends TDEntity<any>>(
        construct: (self: any) => T,
        context: DecoratorContext,
        roptions: EntityRegistrationOptions,
        init_callback?: (self, ent: T) => void,
    ) {
        const ents = new WeakMap<any, T>();
        const get_linked = (self, init: boolean = false) => {
            if (init && !ents.has(self)) {
                init_linked(self).catch((reason) => {
                    logPluginClientMessage(_plugin(), "error", `Error asynchronously initializing entity ${String(context.name)}`, reason);
                });
                // TODO ^ this is a call to an async from a sync. Standup some way to track it within the app.
            }
            return ents.get(self);
        }

        const init_linked = async (self) => {
            if (get_linked(self, false)) return;

            const ent = construct(self);
            init_callback?.(self, ent);
            ents.set(self, ent);

            await registerEntityFromDecorator(ent, roptions);
        }

        notePluginAnnotation(context, init_linked);

        return {
            get_linked,
            init_linked,
        }
    }

    function _linkFieldEntityClass<E extends EntityClass<any, any>>(
        ecls: EntityClassConstructor<E>,
        options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string },
        context: DecoratorContext,
        init_callback: (self, ent: E) => void,
    ) {
        const { entity_options, registration_options } = separateRegistrationOptions(options);
        return _linkFieldEntityBase(
            () => {
                const { id, ...rest } = entity_options;
                return new ecls(id || String(context.name), rest as any);
            },
            context,
            registration_options,
            init_callback,
        )
    }


    // ========= Read-Only Entity Helpers ========= //

    function _stateOnlyDecorator<E extends EntityClass<any, any>>(ecls: EntityClassConstructor<E>, options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }) {
        return ((access, context: DecoratorContext) => {
            // TODO Allow values to be objects and interpret as state & attrs (probably implement in getState() and getExtraAttributes() overrides)

            if (context.kind == 'getter') {
                const comptd = (computed as any)(access, context);

                _linkFieldEntityClass(ecls, options, context, (self, ent) => {
                    ent.getState = () => self[context.name];
                })

                return comptd;
            }

            if (context.kind == 'accessor') {
                const obsvd = (observable as any)(access, context);

                _linkFieldEntityClass(ecls, options, context, (self, ent) => {
                    ent.getState = () => (obsvd.get as Function).call(self);
                })

                return obsvd;
            }
        }) as ClassAccessorDecorator<Annotable, any> & ClassGetterDecorator<Annotable, any>
    }

    /** API Factory for creating RO entities with either `new` or decorator syntax */
    function stateOnlyApi<E extends EntityClass<any, any>>(entCls: EntityClassConstructor<E>) {
        return funcOrNew(
            (options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }) => _stateOnlyDecorator(entCls, options),
            entCls,
        )
    }


    // ========= Read/Write Entity Helpers ========= //

    type RWInitCallback<E extends EntityClass<any, any, any>> = (self, entity: E, set: (v: EntityClassType<E>) => void) => void

    function _basicRWDecorator<E extends EntityClass<any, any>>(
        ecls: EntityClassConstructor<E>,
        _options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string },
        init_callback: RWInitCallback<E>,
    ) {
        const { ...options } = _options
        return chainedDecorators([
            dec_once(observable),
            dec_once({ loud: true, key: "@ha.entity" }, (access, context: DecoratorContext) => {
                // TODO Allow values to be objects and interpret as state & attrs (probably implement in getState() and getExtraAttributes() overrides)
                _linkFieldEntityClass(ecls, options as any, context, (self, ent) => {
                    ent.getState = () => (access.get as Function).call(self);
                    const updateVal = (v) => (access.set as Function).call(self, v);
                    init_callback(self, ent, updateVal);
                })
            }),
        ]);
    }

    /** API Factory for creating R/W entities with either `new` or decorator syntax */
    // function basicRWApi<E extends EntityClass<any, any>>(entCls: EntityClassConstructor<E>, autoinit_callback: RWInitCallback<E>) {
    function basicRWApi<E extends EntityClass<any, any>>(entCls: EntityClassConstructor<E>, autoinit_callback: RWInitCallback<E>) {
        return funcOrNew(
            (options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }) => _basicRWDecorator(entCls, options, autoinit_callback),
            entCls,
        )
    }


    // ========= Misc Entity Helpers ========= //

    /** Create a `button` entity and trigger the decorated method when pressed */
    const _buttonDecorator = (options: EntityClassOptions<TDButton> & EntityRegistrationOptions & { id?: string }): ClassMethodDecorator => {
        return (func, context) => {
            _linkFieldEntityClass(domain_entities.button, options, context, (self, btn: TDButton) => {
                // Listen to button press
                btn.on_pressed = () => client_call_safe(() => self[context.name]());
            })

            // @action()
            return action(func, context);
        }
    }

    /** Create a `scene` entity and trigger the decorated method when triggered */
    const _sceneDecorator = (options: EntityClassOptions<TDScene> & EntityRegistrationOptions & { id?: string }): ClassMethodDecorator => {
        return (func, context) => {
            _linkFieldEntityClass(domain_entities.scene, options, context, (self, scene: TDScene) => {
                // Listen to button press
                scene.on_pressed = () => client_call_safe(() => self[context.name]());
            })

            // @action()
            return action(func, context);
        }
    }


    // ========= Input Entity Helpers ========= //

    function _inputDecorator<V, O extends {} = {}>(domain: string, options: InputOptions<any> & O) {
        return ((access, context) => {
            const { entity_options, registration_options } = separateRegistrationOptions(options);

            if (entity_options.existing) {
                if (registration_options.auto_clean) throw new Error("Cannot use auto_clean: true with existing: true");
                registration_options.auto_clean = false;
            }

            const initialValues = new WeakMap<any, any>();

            const { get_linked } = _linkFieldEntityBase(
                (self) => new InputEntity(entity_options.id || String(context.name), {
                    domain,
                    initial: initialValues.get(self),
                    ...entity_options,
                }),
                context,
                registration_options,
            )

            return {
                init(v) {
                    initialValues.set(this, v);
                    return v;
                },
                get() {
                    return get_linked(this, true).state;
                },
                set(value) {
                    get_linked(this, true).state = value;
                },
            } as any
        }) as ClassAccessorDecorator<Annotable, V>
    }

    /** API Factory for creating input entities with either `new` or decorator syntax */
    function inputApi<V, O extends {} = {}>(domain: string) {
        class TIEnt extends InputEntity<V> {
            static domain = domain;
            static { this._defaultAutocleaner(); }
        }

        return funcOrNew(
            (options: O & EntityRegistrationOptions) => _inputDecorator<V, O>(domain, options),
            TIEnt as typeof InputEntity<V>,
        )
    }

    type Iso8601String = string;

    /** Create an `input_button` helper and trigger the decorated method when pressed */
    const _inputButtonDecorator = (options: ButtonOptions & EntityRegistrationOptions): ClassMethodDecorator<Annotable, () => any> => {
        const { entity_options, registration_options } = separateRegistrationOptions(options);

        return (func, context) => {
            notePluginAnnotation(context, async (self) => {
                const ent = new InputButton(entity_options.id || String(context.name), { ...entity_options });
                await registerEntityFromDecorator(ent, registration_options);

                // Listen to button press
                ent.on_pressed = () => client_call_safe(() => self[context.name]());
            })

            // @action()
            return action(func, context);
        }
    }


    // ========= Entity APIs ========= //
    const entities = {
        ...domain_entities,

        /** Create a `sensor` entity and update it whenever the decorated getter/accessor is updated */
        sensor: stateOnlyApi<TDSensor>(domain_entities.sensor),

        /** Create a `binary_sensor` entity and update it whenever the decorated getter/accessor is updated */
        binary_sensor: stateOnlyApi<TDBinarySensor>(domain_entities.binary_sensor),

        // /** Create a `weather` entity and update it whenever the decorated getter/accessor is updated */
        // weather: stateOnlyDecorator<{}, {}>("weather"), // TODO Not supported by MQTT

        /** Create a `device_tracker` entity and update it whenever the decorated getter/accessor is updated */
        device_tracker: stateOnlyApi<TDDeviceTracker>(domain_entities.device_tracker),

        /** Create a `image` entity and update it whenever the decorated getter/accessor is updated */
        image: stateOnlyApi<TDImage>(domain_entities.image),

        /** Create a `camera` entity and update it whenever the decorated getter/accessor (image bytes) is updated */
        camera: stateOnlyApi<TDCamera>(domain_entities.camera),

        /**
         * Create a streaming `camera` entity whose stream URL (RTSP/HLS/...) follows the decorated getter/accessor.
         * Requires the TypeDaemon companion integration in HA.
         */
        stream_camera: stateOnlyApi<TDStreamCamera>(domain_entities.stream_camera),

        // /** Create a `person` entity and update it whenever the decorated getter/accessor is updated */
        // person: stateOnlyDecorator<{}, string>("person"), // TODO Not supported by MQTT

        /** Create a `switch` entity and update it whenever the decorated getter/accessor is updated */
        switch: basicRWApi<TDSwitch>(domain_entities.switch, (app, entity, set) => {
            entity.handle_command = (v) => {
                set(v == "ON");
            }
        }),

        /** Create a `select` entity and update it whenever the decorated getter/accessor is updated */
        select: basicRWApi<TDSelect>(domain_entities.select, (app, entity, set) => {
            entity.handle_command = set;
        }),

        /** Create a `number` entity and update it whenever the decorated getter/accessor is updated */
        number: basicRWApi<TDNumber>(domain_entities.number, (app, entity, set) => {
            entity.handle_command = set;
        }),

        /** Create a `text` entity and update it whenever the decorated getter/accessor is updated */
        text: basicRWApi<TDText>(domain_entities.text, (app, entity, set) => {
            entity.handle_command = set;
        }),

        // TODO climate, light, cover
        //  Basically the same as the inputs, but state is kept in TD instead of HA
        //  Can be used as an accessor decorator, or as a constructor to register an X with custom service callbacks and state management

        /** Create a `button` entity and call the decorated method when it is pressed. Or `new ha.entity.button(id, options)` */
        button: funcOrNew(_buttonDecorator, domain_entities.button),
        /** Create a `scene` entity and call the decorated method when it is activated. Or `new ha.entity.scene(id, options)` */
        scene: funcOrNew(_sceneDecorator, domain_entities.scene),
    }

    const input = {
        /** Create an `input_number` helper and sync it with the decorated accessor */
        number: inputApi<number, NumberInputOptions>("input_number"),

        /** Create an `input_text` helper and sync it with the decorated accessor */
        text: inputApi<string, { min?: number, max?: number, pattern?: string | RegExp, mode?: 'text' | 'password' } & InputOptions<string>>("input_text"),

        /** Create an `input_boolean` helper and sync it with the decorated accessor */
        boolean: inputApi<HassBoolean, InputOptions<HassBoolean>>("input_boolean"),

        /** Create an `input_boolean` helper and sync it with the decorated accessor */
        bool: inputApi<HassBoolean, InputOptions<HassBoolean>>("input_boolean"),

        /** Create an `input_datetime` helper and sync it with the decorated accessor */
        datetime: inputApi<Date | number | Iso8601String, { has_date?: boolean, has_time?: boolean } & InputOptions<string>>("input_datetime"),

        /** Create an `input_select` helper and sync it with the decorated accessor */
        select: funcOrNew(
            <const T extends string>(options: T[], config?: InputOptions<T>) => _inputDecorator<T, InputOptions<T>>("input_select", { options, ...config }),
            InputSelect,
        ),

        /** Create an `input_button` helper and call the decorated method when it is pressed */
        button: funcOrNew(_inputButtonDecorator, InputButton),
    }

    const entity = optional_config_decorator([{}], (options: EntityRegistrationOptions) => (target, context: ClassFieldDecoratorContext) => {
        notePluginAnnotation(context, async (self) => {
            const ent = self[context.name];
            if (ent) await registerEntity(ent)
        })
    })

    return {
        entities,
        input,

        /** Field decorator to automatically register the Entity after `initialize` */
        entity,

        _entity_store,
        registerEntity,

        api_factories: {
            basicRWApi,
            stateOnlyApi,
            inputApi,
        }
    }
}
