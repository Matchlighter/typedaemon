
import * as express from 'express';
import * as path from 'path';
import { Socket } from 'net';

import { HttpPlugin } from "./plugin";
import type { HttpRouteDefinition } from "./routes";
import { ApplicationInstance } from '../../hypervisor/application_instance';
import { current } from "../../hypervisor/current";
import { callbackName, isThenable } from '../../common/util';
import { int_callback_or_decorator } from '../util';
import { assert_application_context, bind_callback_env, getOrCreateLocalData, handle_client_error, makeApiExport } from "../base";

/** An Express request handler */
export type RequestHandler = express.RequestHandler;

/** @internal */
export class AppHttpStore {
    constructor(readonly plugin: HttpPlugin, readonly app: ApplicationInstance) {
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
        for (let sock of this.openSockets) {
            sock.destroy();
        }
    }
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
