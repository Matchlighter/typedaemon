# Changelog

## Unreleased

### Added
- Entity type generation now uses `ha-typegen`, and also generates HA's areas, floors, labels and services (see [Entity & Service Types](README.md#entity--service-types)).
- `ha.callService` is typed: service names suggest known services; data and target are typed from each service's fields.
- `entity_types.services` (default `true`) and `entity_types.service_domains` options.
- Area/floor/label ref types (`HassAreaRef`, `HassLabelRefLike`, ...). `entity_types.labels` and `ha.searchEntities` (`area`, `labels`) take refs: ID, name or alias, with optional `id:` / `name:` prefix.
- `HassEntitySearch` type for `ha.searchEntities` criteria.

### Changed
- TypeScript ~5.9, home-assistant-js-websocket ^9.5, Node 26 Docker image.

### Migration
- Generated entity types now augment `ha-typegen` instead of `@td`. If you augment the registries yourself (eg `declare module "@td" { interface HassEntityIdRegistry { ... } }`), switch to `declare module "ha-typegen"`. Importing the types from `@td` is unchanged.
- `ha.callService`'s service name must be `domain.service`-shaped: a plain `string` variable no longer compiles. Type it as `` `${string}.${string}` `` or `HassServiceName`. (Current behavior; may change.)
- If two HA plugins generate different fields for the same service, TypeScript reports a conflicting declaration (TS2717); limit one with `entity_types.service_domains` or `services: false`.
