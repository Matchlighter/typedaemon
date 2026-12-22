import type { HashHost } from './stores/route_store';

/** Whether the dashboard runs in HA's app panel: an Ingress iframe, on HA's own origin */
export const inIngress = (pathname = location.pathname) => pathname.startsWith('/api/hassio_ingress/');

/** Open HA's own entity popup (more-info). Undefined when the dashboard isn't shown inside HA */
export function haMoreInfo(entityId: string, frame: Element | null = window.frameElement, pathname = location.pathname): (() => void) | undefined {
    if (!frame || !inIngress(pathname)) return undefined;
    // `<home-assistant>` listens for this; from the iframe element it bubbles there through the panel's shadow roots
    return () => { frame.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId } })) };
}

/**
 * `#/calls?src=a` -> `/calls/%3Fsrc%3Da`. HA only reports its URL's pathname to the panel, so the query travels as an
 * escaped last segment.
 */
export function hashToPanelPath(hash: string): string {
    const [path, query] = hash.replace(/^#/, '').split(/\?(.*)/s, 2);
    return path.replace(/\/$/, '') + (query ? `/${encodeURIComponent(`?${query}`)}` : '');
}

/** Inverse of `hashToPanelPath`; the panel's bare path is an empty hash */
export function panelPathToHash(path: string): string {
    const at = path.search(/\/%3F[^/]*$/i);
    const hash = at < 0 ? path : path.slice(0, at) + decodeURIComponent(path.slice(at + 1));
    return hash.replace(/^\/?$/, '') && `#${hash}`;
}

/** The parts of `window` the panel host uses */
export type FrameWindow = Pick<Window, 'location' | 'history' | 'parent' | 'addEventListener' | 'removeEventListener' | 'document'>;

/**
 * Keeps the route in HA's URL (`/app/<slug>/apps/lights`) while the dashboard is in HA's app panel, so browser history,
 * reloads and links work across HA and the dashboard. An iframe's own history entries go away with the iframe.
 *
 * Speaks HA's panel messages: `subscribe-properties` makes HA send its route now and whenever it changes, `navigate`
 * changes it. Until HA answers (versions without them never do) the route stays in the iframe's own hash, as in `base`.
 */
export function haPanelHashHost(base: HashHost, win: FrameWindow = window): HashHost {
    /** Where the panel is in HA (`/app/<slug>`), once HA told */
    let prefix: string | undefined;
    /** Paths sent to HA that it hasn't reported back yet, oldest first */
    let sent: string[] = [];
    /** The panel path HA last reported */
    let reported: string | undefined;
    const listeners = new Set<() => void>();

    const post = (message: object) => win.parent.postMessage(message, win.location.origin);
    const show = (hash: string) => win.history.replaceState(win.history.state, '', hash || win.location.pathname + win.location.search);

    const go = (hash: string, replace: boolean) => {
        if (prefix === undefined) return replace ? base.replace(hash) : void (base.hash = hash);
        const path = hashToPanelPath(hash);
        if (path === (sent.at(-1) ?? reported)) return;
        show(hash);
        sent.push(path);
        post({ type: 'home-assistant/navigate', path: prefix + path, options: { replace } });
    };

    const onMessage = (ev: MessageEvent) => {
        if (ev.source !== win.parent || ev.origin !== win.location.origin || ev.data?.type !== 'home-assistant/properties') return;
        const route = ev.data.route as { prefix: string; path: string } | undefined;
        if (typeof route?.prefix !== 'string' || typeof route.path !== 'string') return;
        prefix = route.prefix;
        const path = route.path.replace(/\/$/, '');
        // Also sent on resizes, with the route as it was: not a navigation
        if (path === reported) return;
        reported = path;
        // Our own navigation coming back: the dashboard is there already, or further (HA may skip steps)
        const own = sent.indexOf(path);
        sent = own < 0 ? [] : sent.slice(own + 1);
        if (own >= 0) return;
        show(panelPathToHash(path));
        listeners.forEach(l => l());
    };

    /** Following a `#/…` link would add an entry to the iframe's history: navigate HA instead */
    const onClick = (ev: MouseEvent) => {
        if (prefix === undefined || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        const link = (ev.target as Element | null)?.closest?.('a[href^="#/"]');
        if (!link || (link.getAttribute('target') ?? '_self') !== '_self') return;
        ev.preventDefault();
        go(link.getAttribute('href')!, false);
        listeners.forEach(l => l());
    };

    return {
        get hash() { return base.hash },
        set hash(v: string) { go(v, false) },
        replace: v => go(v, true),
        onChange(cb) {
            listeners.add(cb);
            const offBase = base.onChange(cb);
            if (listeners.size === 1) {
                win.addEventListener('message', onMessage);
                win.document.addEventListener('click', onClick);
                post({ type: 'home-assistant/subscribe-properties' });
            }
            return () => {
                offBase();
                listeners.delete(cb);
                if (listeners.size) return;
                win.removeEventListener('message', onMessage);
                win.document.removeEventListener('click', onClick);
                post({ type: 'home-assistant/unsubscribe-properties' });
            };
        },
    };
}
