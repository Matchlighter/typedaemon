/** Anything with Node-style `on`/`off` */
export interface SharedListenable {
    on(event: any, listener: (...args: any[]) => void): unknown;
    off(event: any, listener: (...args: any[]) => void): unknown;
}

interface Hub {
    /** One entry per subscription (the same cb may subscribe twice, like with `on`) */
    subs: Set<{ cb: (...args: any[]) => void }>;
    /** The one listener on the emitter */
    dispatch: (...args: any[]) => void;
}

const hubs = new WeakMap<object, Map<string | symbol, Hub>>();

/**
 * Like `emitter.on(event, cb)`, but every `sharedListener` subscriber of the same emitter and event shares ONE listener
 * on the emitter (attached while anybody is subscribed). For per-subscriber observers (eg one per dashboard client and
 * app) of long-lived emitters: their count grows with clients × apps, tripping Node's MaxListenersExceededWarning without
 * being a leak. Returns the unsubscribe (idempotent).
 */
export function sharedListener<A extends any[]>(emitter: SharedListenable, event: string | symbol, cb: (...args: A) => void): () => void {
    let events = hubs.get(emitter);
    if (!events) hubs.set(emitter, events = new Map());
    let hub = events.get(event);
    if (!hub) {
        const subs: Hub['subs'] = new Set();
        // Snapshot, as EventEmitter does: everyone subscribed when the event fired is called
        hub = { subs, dispatch: (...args) => { for (const s of [...subs]) s.cb(...args) } };
        events.set(event, hub);
        emitter.on(event, hub.dispatch);
    }
    const entry = { cb };
    const own = hub, ownEvents = events;
    own.subs.add(entry);
    return () => {
        if (!own.subs.delete(entry) || own.subs.size) return;
        emitter.off(event, own.dispatch);
        ownEvents.delete(event);
        if (!ownEvents.size) hubs.delete(emitter);
    };
}
