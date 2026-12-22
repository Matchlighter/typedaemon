import { entityStateKey } from "./storage_keys";

import { action, computed, observable } from "mobx";

import { ClassAccessorDecorator, ClassGetterDecorator, ClassMethodDecorator } from "@matchlighter/common_library/decorators/20223fills";

import { funcOrNew } from "../../common/alternative_calls";
import { chainedDecorators, dec_once } from "../../common/decorators";
import { current } from "../../hypervisor/current";
import { logPluginClientMessage } from "../../hypervisor/logging";
import { persistence } from "../../runtime/persistence";
import { Annotable, assert_application_context, client_call_safe, getOrCreateLocalData, notePluginAnnotation } from "../base";
import { appmobx } from "../mobx";
import { ButtonOptions, HassBoolean, InputButton, InputEntity, InputOptions, InputSelect, NumberInputOptions, TDEntity } from "./entity_api";
import { domain_entities } from "./entity_api/domains";
import { DecoratedValue, EntityClass, EntityClassConstructor, EntityClassOptions, EntityClassServices, EntityClassType } from "./entity_api/domains/base";
import { EntityStore } from "./entity_api/store";
import { HomeAssistantPlugin } from "./plugin";


/** Options of `ha.registerEntity`, also accepted by the entity decorators */
export interface EntityRegistrationOptions {
    /** If `true`, entity will be added to the auto-clean registry - if it's not registered again on the next app start up, it will be removed from HA. Registering it again without `auto_clean` takes it off the registry */
    auto_clean?: boolean,

    /** TD Helper; If `true`, the entity's state will be persisted across app restarts using the persistence API */
    persist_state?: boolean,
}

/** Decorates a getter or an accessor whose value is a `V` */
type StateDecorator<V> = {
    <T extends V>(value: (this: any) => T, context: ClassGetterDecoratorContext): any;
    <T extends V>(value: ClassAccessorDecoratorTarget<any, T>, context: ClassAccessorDecoratorContext): any;
}

/** Decorates a method taking the arguments `Args` (or fewer) */
type HandlerMethodDecorator<Args extends any[]> = <F extends (...args: Args) => any>(value: F, context: ClassMethodDecoratorContext<any, F>) => F | void;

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
        await store.registerEntity(entity, { auto_clean: options?.auto_clean });

        if (options?.persist_state) {
            const ent = entity as EntityClass<any, any>;
            const pkey = entityStateKey(entity.uuid);

            if (persistence.has(pkey)) {
                const p = persistence.get(pkey) as any;
                ent.setState(p?.state, p?.attrs);
            }

            // Read deeply, as the backends do, so a state changed in place (a to-do list's `push()`) is saved too
            appmobx.reaction(() => ({ state: appmobx.toJS(ent.state), attrs: appmobx.toJS(ent.state_attrs) }), (x) => {
                persistence.set(pkey, x);
            }, { equals: appmobx.comparer.structural });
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


    /**
     * Keep the entity following the decorated getter/accessor: each value goes through `applyDecoratedValue`, so it is
     * checked and encoded like an assignment to `state` (a value the entity refuses is logged as the app's error)
     */
    function _followDecorated(ent: EntityClass<any, any>, read: () => unknown) {
        appmobx.reaction(read, (value) => client_call_safe(() => ent.applyDecoratedValue(value)), { fireImmediately: true });
    }

    // ========= Read-Only Entity Helpers ========= //

    function _stateOnlyDecorator<E extends EntityClass<any, any>>(ecls: EntityClassConstructor<E>, options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }) {
        return ((access, context: DecoratorContext) => {
            if (context.kind == 'getter') {
                const comptd = (computed as any)(access, context);

                _linkFieldEntityClass(ecls, options, context, (self, ent) => {
                    _followDecorated(ent, () => self[context.name]);
                })

                return comptd;
            }

            if (context.kind == 'accessor') {
                const obsvd = (observable as any)(access, context);

                _linkFieldEntityClass(ecls, options, context, (self, ent) => {
                    _followDecorated(ent, () => (obsvd.get as Function).call(self));
                })

                return obsvd;
            }
        }) as StateDecorator<DecoratedValue<E>>
    }

    /** API Factory for creating RO entities with either `new` or decorator syntax */
    function stateOnlyApi<C extends EntityClassConstructor<any>, E extends EntityClass<any, any> = InstanceType<C>>(entCls: C) {
        return funcOrNew(
            (options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }) => _stateOnlyDecorator<E>(entCls, options),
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
                _linkFieldEntityClass(ecls, options as any, context, (self, ent) => {
                    _followDecorated(ent, () => (access.get as Function).call(self));
                    const updateVal = (v) => (access.set as Function).call(self, v);
                    init_callback(self, ent, updateVal);
                })
            }),
        ]);
    }

    /** API Factory for creating R/W entities with either `new` or decorator syntax */
    function basicRWApi<C extends EntityClassConstructor<any>, E extends EntityClass<any, any> = InstanceType<C>>(entCls: C, autoinit_callback: RWInitCallback<E>) {
        return funcOrNew(
            (options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }) => _basicRWDecorator(entCls, options, autoinit_callback),
            entCls,
        )
    }


    /**
     * API Factory for R/W entities whose decorated accessor holds the state, set by `services`' optimistic updates
     * (e.g. a valve's `open` sets it to `"open"`). The other services keep their `on_<service>` handlers
     */
    function optimisticRWApi<C extends EntityClassConstructor<any>, E extends EntityClass<any, any> = InstanceType<C>>(entCls: C, services: (keyof EntityClassServices<E> & string)[]) {
        return basicRWApi<C, E>(entCls, (app, entity, set) => {
            for (const service of services) {
                (entity as any)[`on_${service}`] = (...args: any) => {
                    entity.applyOptimistic(service, args);
                    set(entity.state);
                };
            }
        });
    }

    // ========= Handler Method Helpers ========= //

    /**
     * API Factory for entities created with `new`, or by decorating a method that becomes the entity's
     * `on_<service>` handler (called on the decorated method's instance, with the service's arguments)
     */
    function handlerMethodApi<C extends EntityClassConstructor<any>, K extends keyof EntityClassServices<InstanceType<C>> & string>(entCls: C, service: K) {
        type E = InstanceType<C>;
        type Args = EntityClassServices<E>[K];
        return funcOrNew(
            (options: EntityClassOptions<E> & EntityRegistrationOptions & { id?: string }): HandlerMethodDecorator<Args> => {
                return (func, context) => {
                    _linkFieldEntityClass(entCls, options, context, (self, ent: E) => {
                        ent[`on_${service}`] = (...args: Args) => client_call_safe(() => self[context.name](...args));
                    })

                    // @action()
                    return action(func, context) as typeof func;
                }
            },
            entCls,
        )
    }


    // ========= Input Entity Helpers ========= //

    /** `entCls`: the domain's helper class, whose autocleaner removes the helper */
    function _inputDecorator<V, O extends {} = {}>(domain: string, options: InputOptions<any> & O, entCls: typeof InputEntity<any> = InputEntity) {
        return ((access, context) => {
            const { entity_options, registration_options } = separateRegistrationOptions(options);

            if (entity_options.existing) {
                if (registration_options.auto_clean) throw new Error("Cannot use auto_clean: true with existing: true");
                registration_options.auto_clean = false;
            }

            const initialValues = new WeakMap<any, any>();

            const { get_linked } = _linkFieldEntityBase(
                (self) => new entCls(entity_options.id || String(context.name), {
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
            (options: O & EntityRegistrationOptions) => _inputDecorator<V, O>(domain, options, TIEnt),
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
        sensor: stateOnlyApi(domain_entities.sensor),

        /** Create a `binary_sensor` entity and update it whenever the decorated getter/accessor is updated */
        binary_sensor: stateOnlyApi(domain_entities.binary_sensor),

        /**
         * Create a `weather` entity following the decorated getter/accessor (`{ condition, temperature, ... }`, see
         * `WeatherState`). Requires the TypeDaemon companion integration in HA
         */
        weather: stateOnlyApi(domain_entities.weather),

        /**
         * Create a `geo_location` entity following the decorated getter/accessor (`{ distance, latitude, longitude }`).
         * Requires the TypeDaemon companion integration in HA
         */
        geo_location: stateOnlyApi(domain_entities.geo_location),

        /** Create a `device_tracker` entity and update it whenever the decorated getter/accessor is updated */
        device_tracker: stateOnlyApi(domain_entities.device_tracker),

        /** Create a `image` entity and update it whenever the decorated getter/accessor is updated */
        image: stateOnlyApi(domain_entities.image),

        /**
         * Create a `camera` entity and update it whenever the decorated getter/accessor (image bytes) is updated. With the
         * integration entity backend it can also carry a live stream (`stream_source`) and `still_image_url`.
         */
        camera: stateOnlyApi(domain_entities.camera),

        /**
         * Create a streaming `camera` entity whose stream URL (RTSP/HLS/...) follows the decorated getter/accessor.
         * Requires the TypeDaemon companion integration in HA.
         * @deprecated Use `camera` with the `stream_source` option (a function for a URL that changes)
         */
        stream_camera: stateOnlyApi(domain_entities.stream_camera),

        // /** Create a `person` entity and update it whenever the decorated getter/accessor is updated */
        // person: stateOnlyDecorator<{}, string>("person"), // TODO Not supported by MQTT

        /** Create a `switch` entity and update it whenever the decorated getter/accessor is updated */
        switch: basicRWApi(domain_entities.switch, (app, entity, set) => {
            entity.on_turn_on = () => set(true);
            entity.on_turn_off = () => set(false);
        }),

        /** Create a `select` entity and update it whenever the decorated getter/accessor is updated */
        select: basicRWApi(domain_entities.select, (app, entity, set) => {
            entity.on_select_option = set;
        }),

        /** Create a `number` entity and update it whenever the decorated getter/accessor is updated */
        number: basicRWApi(domain_entities.number, (app, entity, set) => {
            entity.on_set_value = set;
        }),

        /** Create a `text` entity and update it whenever the decorated getter/accessor is updated */
        text: basicRWApi(domain_entities.text, (app, entity, set) => {
            entity.on_set_value = set;
        }),

        /** Create a `date` entity (`YYYY-MM-DD` text) and update it whenever the decorated getter/accessor is updated */
        date: basicRWApi(domain_entities.date, (app, entity, set) => {
            entity.on_set_value = set;
        }),

        /** Create a `datetime` entity (a `Date`) and update it whenever the decorated getter/accessor is updated */
        datetime: basicRWApi(domain_entities.datetime, (app, entity, set) => {
            entity.on_set_value = set;
        }),

        /** Create a `time` entity (`HH:MM:SS` text) and update it whenever the decorated getter/accessor is updated */
        time: basicRWApi(domain_entities.time, (app, entity, set) => {
            entity.on_set_value = set;
        }),

        /**
         * Create a `valve` entity whose state (`"open"`, `"closed"`, ...) is the decorated accessor; HA's open, close and
         * set_position set it. Set `on_stop` on the entity for HA to offer stop
         */
        valve: optimisticRWApi(domain_entities.valve, ["open", "close", "set_position"]),

        /** Create a `lawn_mower` entity whose activity is the decorated accessor; HA's start, pause and dock set it */
        lawn_mower: optimisticRWApi(domain_entities.lawn_mower, ["start_mowing", "pause", "dock"]),

        // TODO climate, light, cover
        //  Basically the same as the inputs, but state is kept in TD instead of HA
        //  Can be used as an accessor decorator, or as a constructor to register an X with custom service callbacks and state management

        /** Create a `button` entity and call the decorated method when it is pressed. Or `new ha.entity.button(id, options)` */
        button: handlerMethodApi(domain_entities.button, "pressed"),

        /** Create an `infrared` emitter whose decorated method transmits HA's commands (`on_send_command`) */
        infrared_emitter: handlerMethodApi(domain_entities.infrared_emitter, "send_command"),

        /** Create a `radio_frequency` transmitter whose decorated method transmits HA's commands (`on_send_command`). Integration backend only */
        radio_frequency_transmitter: handlerMethodApi(domain_entities.radio_frequency_transmitter, "send_command"),
        /** Create a `scene` entity and call the decorated method when it is activated. Or `new ha.entity.scene(id, options)` */
        scene: handlerMethodApi(domain_entities.scene, "pressed"),

        /**
         * Create a `notify` entity and call the decorated method (`(message, title?)`) for each notification sent to it.
         * Or `new ha.entity.notify(id, options)`
         */
        notify: handlerMethodApi(domain_entities.notify, "send_message"),

        /**
         * Create a `remote` entity and call the decorated method (`(command, options?)`) for each `send_command`; on/off
         * apply optimistically. Or `new ha.entity.remote(id, options)`
         */
        remote: handlerMethodApi(domain_entities.remote, "send_command"),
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
            <const T extends string>(options: T[], config?: InputOptions<T>) => _inputDecorator<T, InputOptions<T>>("input_select", { options, ...config }, InputSelect as typeof InputEntity<any>),
            InputSelect,
        ),

        /** Create an `input_button` helper and call the decorated method when it is pressed */
        button: funcOrNew(_inputButtonDecorator, InputButton),
    }

    return {
        entities,
        input,

        _entity_store,
        registerEntity,

        api_factories: {
            basicRWApi,
            optimisticRWApi,
            stateOnlyApi,
            handlerMethodApi,
            inputApi,
        }
    }
}
