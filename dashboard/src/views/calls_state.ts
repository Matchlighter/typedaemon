import type { CrossCallCaptureParams, CrossCallLogRow } from '@protocol';
import { makeAutoObservable, observable, reaction } from 'mobx';
import { browserKeyValue, type KeyValueHost } from '../stores/browser_storage';
import type { ConnectionStore, TopicSubscription } from '../stores/connection_store';
import type { OutcomeFilter } from './calls_model';

/** Muted apps and `target.method`s, saved in this browser */
export class CallMutes {
    list: readonly string[] = [];

    constructor(private host: KeyValueHost = browserKeyValue('td-call-mutes')) {
        try {
            const saved = JSON.parse(host.get() ?? '[]');
            if (Array.isArray(saved)) this.list = saved.filter((m): m is string => typeof m === 'string');
        } catch { /* corrupt -> none */ }
        makeAutoObservable<CallMutes, 'host'>(this, { host: false }, { autoBind: true });
    }

    add(key: string) {
        if (this.list.includes(key)) return;
        this.list = [...this.list, key];
        this.host.set(JSON.stringify(this.list));
    }

    remove(key: string) {
        this.list = this.list.filter(m => m !== key);
        this.host.set(JSON.stringify(this.list));
    }
}

/**
 * Capture: streams finished calls matching `params` from the server (`crossCallCapture`) into `rows`. Rows stay when the
 * stream restarts with other params and after `stop`; nothing is kept on the server
 */
export class CallCapture {
    /** Oldest first */
    rows: CrossCallLogRow[] = [];
    private stream: { sub: TopicSubscription<'crossCallCapture'>; params: string; stopFold: () => void } | undefined = undefined;

    constructor(private conn: Pick<ConnectionStore, 'subscribe'>) {
        makeAutoObservable<CallCapture, 'conn' | 'stream'>(this, { conn: false, stream: observable.ref, rows: observable.shallow }, { autoBind: true });
    }

    get capturing() { return !!this.stream; }

    start(params: CrossCallCaptureParams) {
        this.stop();
        const sub = this.conn.subscribe('crossCallCapture', params);
        // Each delta is the next batch (the topic's data is replaced, never merged)
        const stopFold = reaction(() => sub.data, batch => { if (batch?.calls.length) this.rows.push(...batch.calls) });
        this.stream = { sub, params: JSON.stringify(params), stopFold };
    }

    /** Restart the stream with `params` when capturing with other ones */
    follow(params: CrossCallCaptureParams) {
        if (this.stream && this.stream.params !== JSON.stringify(params)) this.start(params);
    }

    stop() {
        if (!this.stream) return;
        this.stream.stopFold();
        this.stream.sub.dispose();
        this.stream = undefined;
    }
}

/** The Cross-app calls tab's own state, kept while this browser tab is open (capturing goes on while other pages show) */
export class CallsViewState {
    readonly mutes: CallMutes;
    readonly capture: CallCapture;
    outcome: OutcomeFilter = 'all';
    /** `uuid` of the call in the detail pane */
    selected: string | undefined = undefined;
    /** Calls hidden by Clear */
    private cleared = observable.set<string>();

    constructor(conn: Pick<ConnectionStore, 'subscribe'>, mutesHost?: KeyValueHost) {
        this.mutes = new CallMutes(mutesHost);
        this.capture = new CallCapture(conn);
        makeAutoObservable<CallsViewState, 'cleared'>(this, { mutes: false, capture: false, cleared: false }, { autoBind: true });
    }

    setOutcome(o: OutcomeFilter) { this.outcome = o; }
    select(uuid: string | undefined) { this.selected = uuid; }

    /** Hide every call listed so far, in this browser only */
    clear(rows: readonly { uuid: string }[]) {
        for (const r of rows) this.cleared.add(r.uuid);
        if (this.selected && this.cleared.has(this.selected)) this.selected = undefined;
    }
    get hasCleared() { return this.cleared.size > 0; }
    isCleared(uuid: string) { return this.cleared.has(uuid); }
    showCleared() { this.cleared.clear(); }
}
