# Changelog

## Unreleased

### Added
- Entity type generation now uses `ha-typegen`, and also generates HA's areas, floors, labels and services (see [Entity & Service Types](README.md#entity--service-types)).
- `ha.callService` is typed: service names suggest known services; data and target are typed from each service's fields. Other names (unknown services, plain `string`s) still take untyped data.
- `entity_types.services` (default `true`) and `entity_types.service_domains` options.
- Area/floor/label ref types (`HassAreaRef`, `HassLabelRefLike`, ...). `entity_types.labels` and `ha.searchEntities` (`area`, `labels`) take refs: ID, name or alias, with optional `id:` / `name:` prefix.
- `HassEntitySearch` type for `ha.searchEntities` criteria.

### Changed
- TypeScript ~5.9, home-assistant-js-websocket ^9.5, Node 26 Docker image.

### Migration
- Generated entity types now augment `ha-typegen` instead of `@td`. If you augment the registries yourself (eg `declare module "@td" { interface HassEntityIdRegistry { ... } }`), switch to `declare module "ha-typegen"`. Importing the types from `@td` is unchanged.
- Hand-augmented registries are now strict unless loose mode is on: once `HassEntityIdRegistry` (or the area/floor/label registries) has entries, unknown IDs are type errors (eg `HassEntityIdLike = "light.unknown"`, `states[someString]` on a `HassEntityRecord`). TD's generated file turns loose mode on; without it (eg `entity_types: false` plus your own augmentation), add `interface HassTypegenConfig { loose: true }` to your `declare module "ha-typegen"` to keep the old behavior.
- If two HA plugins generate different fields for the same service, TypeScript reports a conflicting declaration (TS2717); limit one with `entity_types.service_domains` or `services: false`.
