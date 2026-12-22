// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { haMoreInfo, haPanelHashHost, hashToPanelPath, panelPathToHash } from './ha_frame';
import { RouteStore, type HashHost } from './stores/route_store';

const INGRESS = '/api/hassio_ingress/tok/';

describe('haMoreInfo', () => {
    it("bubbles hass-more-info from the iframe element through HA's shadow roots", () => {
        const ha = document.createElement('home-assistant');
        const frame = document.createElement('div');
        ha.attachShadow({ mode: 'open' }).append(frame);
        document.body.append(ha);
        const seen = vi.fn();
        ha.addEventListener('hass-more-info', e => seen((e as CustomEvent).detail));
        haMoreInfo('light.hall', frame, INGRESS)!();
        expect(seen).toHaveBeenCalledWith({ entityId: 'light.hall' });
        ha.remove();
    });

    it('is not offered outside HA', () => {
        expect(haMoreInfo('light.hall', null, INGRESS)).toBeUndefined();
        expect(haMoreInfo('light.hall', document.createElement('div'), '/')).toBeUndefined();
    });
});

describe('panel paths', () => {
    it.each([
        ['', ''],
        ['#/entities', '/entities'],
        ['#/entities/lights%2Fha%3Ax', '/entities/lights%2Fha%3Ax'],
        ['#/calls?src=a%20b&dst=c', '/calls/%3Fsrc%3Da%2520b%26dst%3Dc'],
        ['#/apps/lights/logs?focus=at%3A12', '/apps/lights/logs/%3Ffocus%3Dat%253A12'],
    ])('%s <-> %s', (hash, path) => {
        expect(hashToPanelPath(hash)).toBe(path);
        expect(panelPathToHash(path)).toBe(hash);
    });
});

describe('haPanelHashHost', () => {
    let hash: string, posted: any[], dispose: (() => void) | undefined, host: HashHost, win: any, parent: any;
    let baseSet: ReturnType<typeof vi.fn>;
    const fromHa = (path: string, over: object = {}) => window.dispatchEvent(Object.assign(new Event('message'), {
        source: parent, origin: 'http://ha', data: { type: 'home-assistant/properties', narrow: false, route: { prefix: '/app/td', path } }, ...over,
    }));
    const navigations = () => posted.filter(m => m.type === 'home-assistant/navigate');

    beforeEach(() => {
        hash = ''; posted = []; baseSet = vi.fn();
        parent = { postMessage: (m: any) => { posted.push(m); } };
        win = {
            parent, document, location: { origin: 'http://ha', pathname: INGRESS, search: '' },
            history: { state: null, replaceState: (_s: any, _t: string, url: string) => { hash = url.startsWith('#') ? url : ''; } },
            addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
        };
        host = haPanelHashHost({
            get hash() { return hash }, set hash(v) { baseSet(v); hash = v }, replace: v => { hash = v }, onChange: () => () => { },
        }, win);
        const on = host.onChange;
        host.onChange = cb => dispose = on(cb);
    });
    afterEach(() => { dispose?.(); dispose = undefined; });

    it("opens where HA's URL points", () => {
        const route = new RouteStore(host);
        expect(posted).toEqual([{ type: 'home-assistant/subscribe-properties' }]);
        fromHa('/apps/lights/logs');
        expect(route.path).toBe('/apps/lights/logs');
    });

    it("navigates HA, not the iframe's history", () => {
        const route = new RouteStore(host);
        fromHa('');
        route.navigate('/calls', { src: 'a' });
        route.navigate('/calls', { src: 'ab' }, { replace: true });
        expect(baseSet).not.toHaveBeenCalled();
        expect(route.query).toEqual({ src: 'ab' });
        expect(navigations()).toEqual([
            { type: 'home-assistant/navigate', path: '/app/td/calls/%3Fsrc%3Da', options: { replace: false } },
            { type: 'home-assistant/navigate', path: '/app/td/calls/%3Fsrc%3Dab', options: { replace: true } },
        ]);
    });

    it("follows HA's back and forward, but not echoes of its own navigations", () => {
        const route = new RouteStore(host);
        fromHa('');
        route.navigate('/apps');
        route.navigate('/logs');
        fromHa('/apps'); // late echo of the first
        expect(route.path).toBe('/logs');
        fromHa('/logs');
        fromHa('/logs'); // resize
        expect(route.path).toBe('/logs');
        fromHa('/apps'); // back
        expect(route.path).toBe('/apps');
        fromHa('');
        expect(route.section).toBe('overview');
        expect(navigations()).toHaveLength(2);
    });

    it('links navigate HA; modified clicks are left to the browser', () => {
        const route = new RouteStore(host);
        fromHa('');
        const a = document.createElement('a');
        a.setAttribute('href', '#/plugins/ha');
        document.body.append(a);
        const click = (init: MouseEventInit = {}) => {
            const ev = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
            // Runs after the host's listener: keeps happy-dom from following the link
            window.addEventListener('click', e => { prevented = e.defaultPrevented; e.preventDefault(); }, { once: true });
            let prevented = false;
            a.dispatchEvent(ev);
            return prevented;
        };
        expect(click({ ctrlKey: true })).toBe(false);
        expect(click()).toBe(true);
        expect(route.path).toBe('/plugins/ha');
        expect(navigations().map(m => m.path)).toEqual(['/app/td/plugins/ha']);
        a.remove();
    });

    it("keeps to the iframe's hash while HA doesn't answer, and ignores other senders", () => {
        const route = new RouteStore(host);
        fromHa('/logs', { source: window });
        fromHa('/logs', { origin: 'http://evil' });
        expect(route.section).toBe('overview');
        route.navigate('/apps');
        expect(baseSet).toHaveBeenCalledWith('#/apps');
        expect(navigations()).toEqual([]);
    });
});
