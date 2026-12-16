
import express from 'express';
import * as path from 'path';
import { STATUS_CODES, ServerResponse, type IncomingMessage } from 'http';
import { Socket } from 'net';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';

import { HttpPlugin } from "./plugin";
import type { HttpRouteDefinition } from "./routes";
import { ApplicationInstance } from '../../hypervisor/application_instance';
import { current } from "../../hypervisor/current";
import { callbackName, isThenable } from '../../common/util';
import { int_callback_or_decorator } from '../util';
import { assert_application_context, bind_callback_env, getOrCreateLocalData, handle_client_error, makeApiExport } from "../base";

/** An Express request handler */
export type RequestHandler = express.RequestHandler;

/** The upgrade request a websocket handler receives: an Express request, as HTTP handlers get (`params`, `query`, `path`, `get()`...) */
export type WebSocketRequest = express.Request;

/** Handles a websocket an app accepted. Its listeners (`socket.on('message', ...)`) run as the app */
export type WebSocketHandler = (socket: WebSocket, req: WebSocketRequest) => void | Promise<void>;

/** Set on an upgrade request while `wsApp` runs: a matching ws route calls it with its handler */
const ACCEPT_WS = Symbol("accept_ws");

/** @internal */
export class AppHttpStore {
    constructor(readonly plugin: HttpPlugin, readonly app: ApplicationInstance) {
        this.wss = new WebSocketServer({ noServer: true, WebSocket: appWebSocketClass(app) });
        app.cleanups.append(() => this.cleanup());
        plugin.registerAppStore(this);
    }

    readonly router = express.Router({ });

    private routeRemovals: (() => void)[] = [];

    /** Record what the app serves (shown in the dashboard); forgotten when the app cleans up */
    recordRoute(def: Omit<HttpRouteDefinition, 'appUuid'>) {
        this.routeRemovals.push(this.plugin.routes.add({ appUuid: this.app.uuid, ...def }));
    }

    handle_request: RequestHandler = (req, resp, next) => {
        console.debug(`[HTTP] ${req.method.toUpperCase()}: ${req.originalUrl}`);
        this.trackSocket(req.socket);
        this.app.invoke(() => {
            try {
                // A handler's error (sync, or a rejected promise via `next(err)`) goes to the app's log, then on to Express' 500
                this.router(req, resp, (err?: any) => {
                    if (err && err !== 'route' && err !== 'router') handle_client_error(err);
                    next(err);
                });
            } catch (ex) {
                handle_client_error(ex);
                throw ex;
            }
        })
    }

    /**
     * Matches upgrade requests to the app's ws routes; never sees regular requests. An Express app (not a bare
     * Router) so the request gets Express' prototype and query parsing, like HTTP requests. Its response is a
     * stand-in that is never written: a refused upgrade is answered by `rejectUpgrade`.
     */
    readonly wsApp = express().disable('x-powered-by');
    private readonly wss: WebSocketServer;

    /** `req.url` is relative to the app's root (`req.baseUrl`). Accepts the upgrade on a matching ws route, else answers 404 */
    handle_upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
        console.debug(`[HTTP] WS: ${(req as any).originalUrl ?? req.url}`);
        let matched = false;
        const res = new ServerResponse(req);
        (req as any)[ACCEPT_WS] = (handler: WebSocketHandler) => {
            matched = true;
            this.wss.handleUpgrade(req, socket, head, ws => this.accept(ws, req as WebSocketRequest, handler));
        };
        // With a callback, Express hands errors and unmatched requests to it rather than writing to `res`
        this.wsApp(req as any, res as any, (err?: any) => {
            if (err && err !== 'route' && err !== 'router') this.app.invoke(() => handle_client_error(err));
            if (!matched) rejectUpgrade(socket, err ? 500 : 404);
        });
    }

    private accept(ws: WebSocket, req: WebSocketRequest, handler: WebSocketHandler) {
        const app = this.app;
        // The app may not listen for 'error'; the socket closes after one regardless
        ws.on('error', (err) => { if (ws.listenerCount('error') === 1) handle_client_error(err) });

        const fail = (ex: any) => {
            handle_client_error(ex);
            ws.close(1011);
        }
        app.invoke(() => {
            try {
                const ret = handler(ws, req);
                if (isThenable(ret)) Promise.resolve(ret).catch(ex => app.invoke(() => fail(ex)));
            } catch (ex) {
                fail(ex);
            }
        });
    }

    /**
     * Close every open websocket of the app with 1001 (app teardown, server re-listen or shutdown), resolving once
     * each has finished the close handshake. A socket whose client has not answered within the plugin's
     * `wsCloseTimeoutMs` is terminated, so a dead client cannot hold teardown up.
     */
    async closeWebSockets() {
        const timeoutMs = this.plugin.wsCloseTimeoutMs;
        await Promise.all([...this.wss.clients].map(ws => closeWebSocket(ws, 1001, timeoutMs)));
    }

    private openSockets = new Set<Socket>();

    protected trackSocket(sock: Socket) {
        this.openSockets.add(sock);
        sock.once("close", () => {
            this.openSockets.delete(sock);
        })
    }

    private async cleanup() {
        this.plugin.unregisterAppStore(this);
        this.routeRemovals.forEach(remove => remove());
        this.routeRemovals = [];
        await this.closeWebSockets();
        this.wss.close();
        for (let sock of this.openSockets) {
            sock.destroy();
        }
    }
}

/**
 * A WebSocket class whose events are emitted as `app` (socket events come from the connection, outside the app's
 * context). A throwing listener goes to the app's log instead of taking the process down; the event's other listeners
 * still run, then the socket is closed with 1011 (unless it is already closing: a 'close' listener only logs).
 * One class per store: ws instantiates the class itself, so the app can't be passed per instance.
 */
function appWebSocketClass(app: ApplicationInstance) {
    return class AppWebSocket extends WebSocket {
        emit(event: string | symbol, ...args: any[]): boolean {
            const listeners = this.rawListeners(event);
            let threw = false;
            app.invoke(() => {
                for (const listener of listeners) {
                    try {
                        listener.apply(this, args);
                    } catch (ex) {
                        threw = true;
                        handle_client_error(ex);
                    }
                }
            });
            if (threw && event !== 'close') this.close(1011);
            return listeners.length > 0;
        }
    };
}

/** Close `ws` with `code`, resolving once it is closed; terminated if the handshake has not finished within `timeoutMs` */
function closeWebSocket(ws: WebSocket, code: number, timeoutMs: number) {
    return new Promise<void>(resolve => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        const timer = setTimeout(() => {
            ws.terminate();
            resolve();
        }, timeoutMs);
        ws.once('close', () => {
            clearTimeout(timer);
            resolve();
        });
        ws.close(code);
    });
}

/** Refuse an upgrade with a bare HTTP status, closing the socket */
export function rejectUpgrade(socket: Duplex, status: number) {
    if (socket.writable) socket.write(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
}

export function httpApi(plugin_instace: HttpPlugin) {
    const _plugin = () => plugin_instace;

    const _store = () => {
        assert_application_context();
        return getOrCreateLocalData(_plugin(), current.application, "http_store", (plg, app) => new AppHttpStore(plg, app));
    }

    const _request = (method: string, path: string) => {
        return int_callback_or_decorator((f: RequestHandler) => {
            const handler = callbackName(f);
            const bound = bind_callback_env(f);
            // Express 4 does not catch a rejected promise from a handler: route it to `next(err)`
            const handlerFn: RequestHandler = (req, resp, next) => {
                const ret = bound(req, resp, next);
                if (isThenable(ret)) Promise.resolve(ret).catch(next);
            };
            const store = _store();
            store.router[method.toLowerCase()](path, handlerFn);
            store.recordRoute({ kind: 'route', method: method.toUpperCase(), path, handler });
        })
    }

    const _method = (method: string) => {
        return (path: string) => _request(method, path);
    }

    /** Serve the files in `data_path` (relative to the app's source directory) under `prefix` */
    const serve_static = (prefix: string, data_path: string) => {
        data_path = path.resolve(current.application.source_directory, data_path);
        const store = _store();
        store.router.use(prefix, express.static(data_path, { }));
        store.recordRoute({ kind: 'static', path: prefix, directory: data_path });
    }

    /**
     * Accept websockets on `path` (an Express path relative to the app's base `/app/<app uuid>`):
     * `http.ws("/live")((socket, req) => ...)` or `@http.ws("/live")`. `socket` is a `ws` WebSocket; `req` is an
     * Express request (`params`, `query`, `get()`...). A handler that throws (or rejects), or a socket listener that
     * throws, is logged to the app and the socket closed with 1011 (a throwing 'close' listener is only logged).
     * When the app stops, the server re-listens or shuts down, the socket is closed with 1001; a client that does
     * not answer within ~2s is terminated.
     */
    const ws = (path: string) => {
        return int_callback_or_decorator((f: WebSocketHandler) => {
            const handler = callbackName(f);
            const bound = bind_callback_env(f);
            const store = _store();
            store.wsApp.get(path, (req, _resp, _next) => (req as any)[ACCEPT_WS](bound));
            store.recordRoute({ kind: 'ws', path, handler });
        })
    }

    const server_methods = {
        /** Handle `GET path` */
        get: _method('GET'),
        /** Handle `POST path` */
        post: _method('POST'),
        /** Handle `PUT path` */
        put: _method('PUT'),
        /** Handle `HEAD path` */
        head: _method('HEAD'),
        /** Handle `DELETE path` */
        delete: _method('DELETE'),
        /** Handle `OPTIONS path` */
        options: _method('OPTIONS'),

        /** Handle `path` for every method */
        all: _method('all'),
    }

    const request_api: ((method: Uppercase<keyof typeof server_methods>, path: string) => ReturnType<typeof _request>) & typeof server_methods = _request as any;
    Object.assign(request_api, server_methods);

    return {
        /** @internal */
        _getPlugin: _plugin,
        /** @internal */
        get _plugin() { return _plugin() },

        // As Client
        /** The standard `fetch` */
        fetch,
        // TODO Re-export axios?

        // As Server
        /**
         * Register a route handler: `http.handle.get("/path")(handler)`, `@http.handle.post("/path")`, or
         * `http.handle("GET", "/path")`. Paths are Express paths, relative to the app's base `/app/<app uuid>`.
         * JSON request bodies are parsed.
         */
        handle: request_api,
        serve_static,
        ws,
    }
}
httpApi.defaultPluginId = "http"

/** The type of `http`, and of `get_plugin()` for an `http` plugin */
export type HttpApi = ReturnType<typeof httpApi>;

/**
 * An HTTP server for apps, and `fetch`. Uses the plugin with id `http` (port 9000 by default).
 * Each app's routes are served under `/app/<app uuid>/`.
 */
export const api = makeApiExport(httpApi)
