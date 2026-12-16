import * as fs from 'fs';
import * as path from 'path';

import { useRealHypervisor } from '../../../test/helpers/real_hypervisor';
import type { ApplicationInstance } from '../../hypervisor/application_instance';
import type { HttpPlugin } from './plugin';
import { WebSocket } from 'ws';
import { current } from '../../hypervisor/current';

/** The HTTP plugin serving real requests on an ephemeral port, with apps registering routes */
describe('HTTP plugin server', () => {
    const t = useRealHypervisor();
    let plugin: HttpPlugin;
    let app: ApplicationInstance;

    const asApp = <R>(fn: () => R) => app.invoke(fn);
    const url = (p: string) => `http://127.0.0.1:${((plugin as any).server.address() as any).port}${p}`;
    const appUrl = (p: string) => url(`/app/${app.uuid}${p}`);

    beforeEach(async () => {
        t.writeApp('web', `export default class Web { }`);
        t.writeConfig({ web: { source: 'web.ts' } });
        await t.hv.start();
        app = await t.inState('web', 'started');
        plugin = t.hv.getPlugin('http')!.instance as any as HttpPlugin;
        await new Promise<void>(resolve => (plugin as any).server.listening ? resolve() : (plugin as any).server.once('listening', resolve));
        vi.spyOn(console, 'debug').mockImplementation(() => { });
        vi.spyOn(console, 'error').mockImplementation(() => { }); // Express logs 500s
    });

    it('re-listens on a new port when the config changes, keeping app routes', async () => {
        asApp(() => plugin.api.handle.get('/hello')((req, resp) => { resp.send('hi') }));
        const port = await new Promise<number>(resolve => {
            const probe = require('net').createServer().listen(0, () => { const p = probe.address().port; probe.close(() => resolve(p)) });
        });
        await plugin.configuration_updated({ type: 'http', port }, { type: 'http', port: 0 });
        await vi.waitFor(() => expect((plugin as any).server.address()?.port).toBe(port));
        expect(await (await fetch(appUrl('/hello'))).text()).toBe('hi');
    });

    it('reports status and version', async () => {
        const body = await (await fetch(url('/status'))).json();
        expect(body).toMatchObject({ status: 'up' });
        expect(body.version).toEqual(expect.any(String));
    });

    it('serves an app\'s routes under /app/<uuid>/', async () => {
        asApp(() => plugin.api.handle.get('/hello')((req, resp) => { resp.send('hi') }));
        const resp = await fetch(appUrl('/hello'));
        expect(resp.status).toBe(200);
        expect(await resp.text()).toBe('hi');
    });

    it('parses JSON request bodies and dispatches by method', async () => {
        asApp(() => {
            plugin.api.handle.post('/echo')((req, resp) => { resp.json({ got: req.body }) });
            plugin.api.handle.get('/echo')((req, resp) => { resp.send('get') });
        });
        const resp = await fetch(appUrl('/echo'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
        expect(await resp.json()).toEqual({ got: { a: 1 } });
        expect(await (await fetch(appUrl('/echo'))).text()).toBe('get');
    });

    it('runs handlers as the app, and keeps a throwing handler from taking the server down', async () => {
        const log = vi.spyOn(app, 'logClientMessage');
        asApp(() => {
            plugin.api.handle.get('/boom')(() => { throw new Error('handler failed') });
            plugin.api.handle.get('/reject')(async () => { throw new Error('async failed') });
            plugin.api.handle.get('/ok')((req, resp) => { resp.send('still up') });
        });
        expect((await fetch(appUrl('/boom'))).status).toBe(500);
        expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'handler failed' }));
        expect((await fetch(appUrl('/reject'))).status).toBe(500);
        expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'async failed' }));
        expect(await (await fetch(appUrl('/ok'))).text()).toBe('still up');
    });

    it('answers 404 for unknown apps and unknown routes', async () => {
        asApp(() => plugin.api.handle.get('/known')((req, resp) => { resp.send('x') }));
        expect((await fetch(url('/app/nobody/known'))).status).toBe(404);
        expect((await fetch(appUrl('/unknown'))).status).toBe(404);
    });

    it('serves static files relative to the app source directory', async () => {
        fs.mkdirSync(path.join(t.wd, 'www'));
        fs.writeFileSync(path.join(t.wd, 'www', 'index.txt'), 'static content');
        asApp(() => plugin.api.serve_static('/files', 'www'));
        expect(await (await fetch(appUrl('/files/index.txt'))).text()).toBe('static content');
        expect((await fetch(appUrl('/files/missing.txt'))).status).toBe(404);
    });

    it('summarizes routes for the dashboard and reports the listening state', async () => {
        expect(plugin.connectionState).toBe('listening');
        expect(plugin.statusSummary).toEqual([{ label: 'Routes', value: '0 routes' }]);
        asApp(() => {
            plugin.api.handle.get('/a')(() => { });
            plugin.api.handle.get('/b')(() => { });
            plugin.api.serve_static('/s', '.');
        });
        expect(plugin.statusSummary).toEqual([{ label: 'Routes', value: '2 routes · 1 static mount' }]);
        asApp(() => plugin.api.ws('/live')(() => { }));
        expect(plugin.statusSummary).toEqual([{ label: 'Routes', value: '2 routes · 1 static mount · 1 websocket' }]);
    });

    it('stops serving, and forgets routes, when the app stops; a restarted app registers again', async () => {
        asApp(() => plugin.api.handle.get('/hello')((req, resp) => { resp.send('v1') }));
        const uuid = app.uuid;
        await t.hv.restartApplication('web');
        const fresh = await t.inState('web', 'started');
        expect(plugin.routes.list(uuid)).toEqual([]);
        expect((await fetch(appUrl('/hello'))).status).toBe(404);

        fresh.invoke(() => plugin.api.handle.get('/hello')((req, resp) => { resp.send('v2') }));
        expect(await (await fetch(appUrl('/hello'))).text()).toBe('v2');
    });

    describe('websockets', () => {
        const wsUrl = (p: string) => appUrl(p).replace(/^http/, 'ws');
        // Buffers messages from the start: the server may send in the same chunk as the handshake
        const inbox = new WeakMap<WebSocket, { queue: string[]; waiting?: (m: string) => void }>();
        const closeCodes = new WeakMap<WebSocket, Promise<number>>();
        const open = (u: string) => new Promise<WebSocket>((resolve, reject) => {
            const ws = new WebSocket(u);
            const box: { queue: string[]; waiting?: (m: string) => void } = { queue: [] };
            inbox.set(ws, box);
            closeCodes.set(ws, new Promise(r => ws.once('close', code => r(code))));
            ws.on('message', d => {
                const w = box.waiting;
                if (w) { box.waiting = undefined; w(d.toString()) } else box.queue.push(d.toString());
            });
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });
        const nextMessage = (ws: WebSocket) => new Promise<string>(resolve => {
            const box = inbox.get(ws)!;
            box.queue.length ? resolve(box.queue.shift()!) : box.waiting = resolve;
        });
        const closed = (ws: WebSocket) => closeCodes.get(ws)!;

        it('accepts connections on an app\'s ws route, with Express path params', async () => {
            asApp(() => plugin.api.ws('/rooms/:room')((socket, req) => {
                socket.send(`joined ${req.params.room}`);
                socket.on('message', d => socket.send(`echo ${d}`));
            }));
            const ws = await open(wsUrl('/rooms/office'));
            expect(await nextMessage(ws)).toBe('joined office');
            ws.send('hi');
            expect(await nextMessage(ws)).toBe('echo hi');
            ws.close();
        });

        it('gives the handler an Express request, as HTTP handlers get', async () => {
            asApp(() => plugin.api.ws('/rooms/:room')((socket, req) => {
                socket.send(JSON.stringify({
                    params: req.params, query: req.query, path: req.path, baseUrl: req.baseUrl,
                    originalUrl: req.originalUrl, header: req.get('x-test'),
                }));
            }));
            const ws = new WebSocket(wsUrl('/rooms/office?a=1&b=two'), { headers: { 'x-test': 'yes' } });
            const msg = await new Promise<string>((resolve, reject) => { ws.once('message', d => resolve(d.toString())); ws.once('error', reject) });
            expect(JSON.parse(msg)).toEqual({
                params: { room: 'office' }, query: { a: '1', b: 'two' }, path: '/rooms/office', baseUrl: `/app/${app.uuid}`,
                originalUrl: `/app/${app.uuid}/rooms/office?a=1&b=two`, header: 'yes',
            });
            ws.close();
        });

        it('calls a handler that is an app method with the app as `this` (as decorators register it)', async () => {
            t.writeApp('web', `export default class Web { greeting = "hello from the app"; greet(socket) { socket.send(this.greeting) } }`);
            await t.hv.restartApplication('web');
            app = await t.inState('web', 'started');
            asApp(() => plugin.api.ws('/greet')((app.instance as any).greet));
            const ws = await open(wsUrl('/greet'));
            expect(await nextMessage(ws)).toBe('hello from the app');
            ws.close();
        });

        it('runs socket listeners as the app', async () => {
            asApp(() => plugin.api.ws('/who')((socket) => {
                socket.on('message', () => socket.send(current.application?.uuid ?? 'none'));
            }));
            const ws = await open(wsUrl('/who'));
            ws.send('?');
            expect(await nextMessage(ws)).toBe(app.uuid);
            ws.close();
        });

        it('refuses upgrades for unknown apps, unknown paths and plain HTTP routes', async () => {
            asApp(() => {
                plugin.api.ws('/live')(() => { });
                plugin.api.handle.get('/plain')((req, resp) => { resp.send('x') });
            });
            const status = (u: string) => new Promise<number>(resolve => {
                const ws = new WebSocket(u);
                ws.once('unexpected-response', (_req, res) => { resolve(res.statusCode!); ws.terminate() });
                ws.once('open', () => { resolve(101); ws.close() });
                ws.once('error', () => { });
            });
            expect(await status(url('/app/nobody/live').replace(/^http/, 'ws'))).toBe(404);
            expect(await status(wsUrl('/nope'))).toBe(404);
            expect(await status(wsUrl('/plain'))).toBe(404);
            expect(await status(url('/status').replace(/^http/, 'ws'))).toBe(404);
            expect(await status(wsUrl('/live'))).toBe(101);
        });

        it('logs a throwing or rejecting handler to the app and closes its socket with 1011', async () => {
            const log = vi.spyOn(app, 'logClientMessage');
            asApp(() => {
                plugin.api.ws('/boom')(() => { throw new Error('ws handler failed') });
                plugin.api.ws('/reject')(async () => { throw new Error('ws async failed') });
                plugin.api.ws('/listener')((socket) => {
                    socket.on('message', () => { throw new Error('listener failed') });
                    socket.on('message', () => socket.send('still here'));
                });
            });
            expect(await closed(await open(wsUrl('/boom')))).toBe(1011);
            expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'ws handler failed' }));
            expect(await closed(await open(wsUrl('/reject')))).toBe(1011);
            expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'ws async failed' }));

        });

        it('logs a throwing listener to the app and closes its socket with 1011, after the event\'s other listeners ran', async () => {
            const log = vi.spyOn(app, 'logClientMessage');
            asApp(() => plugin.api.ws('/listener')((socket) => {
                socket.on('message', () => { throw new Error('listener failed') });
                socket.on('message', () => socket.send('still here'));
            }));
            const ws = await open(wsUrl('/listener'));
            ws.send('x');
            expect(await nextMessage(ws)).toBe('still here');
            expect(await closed(ws)).toBe(1011);
            expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'listener failed' }));
        });

        it('only logs a throwing \'close\' listener', async () => {
            const log = vi.spyOn(app, 'logClientMessage');
            let serverCode: number | undefined;
            asApp(() => plugin.api.ws('/bye')((socket) => {
                socket.on('close', () => { throw new Error('close listener failed') });
                socket.on('close', (code) => { serverCode = code });
            }));
            const ws = await open(wsUrl('/bye'));
            ws.close(4000);
            expect(await closed(ws)).toBe(4000);
            await vi.waitFor(() => expect(log).toHaveBeenCalledWith('error', expect.objectContaining({ message: 'close listener failed' })));
            expect(serverCode).toBe(4000);
        });

        /** Registers `/live`, resolving with each server-side socket it accepts */
        const liveRoute = () => {
            const accepted: WebSocket[] = [];
            asApp(() => plugin.api.ws('/live')((socket) => { accepted.push(socket) }));
            return accepted;
        };

        it('closes the app\'s sockets with 1001, awaiting the handshake, and forgets its ws routes when the app stops', async () => {
            const accepted = liveRoute();
            const ws = await open(wsUrl('/live'));
            const uuid = app.uuid;
            await t.hv.restartApplication('web');
            expect(accepted[0].readyState).toBe(WebSocket.CLOSED);
            expect(await closed(ws)).toBe(1001);
            await t.inState('web', 'started');
            expect(plugin.routes.list(uuid)).toEqual([]);
        });

        it('drops a socket from the server\'s clients when it closes during app teardown (ws\'s own listeners still run)', async () => {
            const accepted = liveRoute();
            const ws = await open(wsUrl('/live'));
            const wss = (Object.values((plugin as any).app_stores)[0] as any).wss;
            expect(wss.clients.size).toBe(1);
            await t.hv.restartApplication('web');
            expect(await closed(ws)).toBe(1001);
            expect(accepted[0].readyState).toBe(WebSocket.CLOSED);
            expect(wss.clients.size).toBe(0);
        });

        it('closes open sockets with 1001 when the server re-listens on a new port', async () => {
            const accepted = liveRoute();
            const ws = await open(wsUrl('/live'));
            await plugin.configuration_updated({ type: 'http', port: 0 }, { type: 'http', port: 1 });
            expect(accepted[0].readyState).toBe(WebSocket.CLOSED);
            expect(await closed(ws)).toBe(1001);
        });

        it('closes open sockets with 1001 on shutdown', async () => {
            const accepted = liveRoute();
            const ws = await open(wsUrl('/live'));
            await plugin.shutdown();
            expect(accepted[0].readyState).toBe(WebSocket.CLOSED);
            expect(await closed(ws)).toBe(1001);
        });

        it('terminates a socket whose client never answers the close', async () => {
            (plugin as any).wsCloseTimeoutMs = 50;
            const accepted = liveRoute();
            const ws = await open(wsUrl('/live'));
            (ws as any)._socket.pause(); // the client stops reading, so never sees (or answers) the close frame
            const started = Date.now();
            await plugin.configuration_updated({ type: 'http', port: 0 }, { type: 'http', port: 1 });
            expect(Date.now() - started).toBeLessThan(1000);
            await vi.waitFor(() => expect(accepted[0].readyState).toBe(WebSocket.CLOSED));
            ws.terminate();
        });
    });

    it('refuses a second route store for the same app', () => {
        asApp(() => plugin.api.handle.get('/a')(() => { }));
        const store = (plugin as any).app_stores[app.uuid];
        expect(() => plugin.registerAppStore(store)).toThrow(/already registered/);
    });
});
