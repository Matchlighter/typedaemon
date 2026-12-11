# TypeDaemon Application Exception

Additional permission under section 7 of the GNU Affero General Public License, version 3 ("AGPLv3"), granted by the copyright holder, Matchlighter.

TypeDaemon is licensed under the AGPLv3 (see [LICENSE.md](LICENSE.md)). In addition, the following additional permission applies to it.

## 1. Definitions

- "TypeDaemon" means the program distributed under this license, including its runtime, its build/transpile tooling (including the `@resumable` transformer and runtime), its bundled dashboard, and any modification of any of these.
- "Public API" means the interfaces TypeDaemon exposes for users to build on: the modules importable as `@td` (and its documented sub-paths); the app and config file loading mechanism (the `typedaemon_config.*` file format, its imports, and the app entry points it references); and the network interfaces TypeDaemon provides or consumes (its HTTP server, MQTT, and Home Assistant connections).
- "Application" means a work, such as an app, config file, or helper module, that is written to run on TypeDaemon and that interacts with TypeDaemon only through the Public API.

## 2. Additional permission

You may create, convey, and run an Application, and license it under terms of your choice (including proprietary terms), without those terms being subject to the AGPLv3, provided that the Application does not itself contain or copy TypeDaemon code other than what the Public API requires (for example, type declarations, and the code that `@td` imports resolve to at run time).

Running an Application on TypeDaemon, or processing it with TypeDaemon's transpile and `@resumable` tooling, does not by itself make the Application a work based on TypeDaemon.

## 3. What this permission does not cover

This permission does not apply to TypeDaemon itself. Any modification of TypeDaemon (including its `@resumable` transformer and runtime), and any work that contains or is derived from TypeDaemon code beyond the Public API, remains subject to the AGPLv3 in full, including its source-offer requirements for network use under section 13.

## 4. Removal

As permitted by section 7 of the AGPLv3, if you convey a modified version of TypeDaemon, you may remove this additional permission from your version. If you do so, you must also remove it from any part of the work you license under it. This permission continues to apply to Applications that interact with the unmodified TypeDaemon.

This is a statement of license terms, not legal advice.
