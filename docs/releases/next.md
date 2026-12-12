# Next release

## Changes

- `ApplicationReference.uuid` (from `get_app(id)`) is renamed to `id`. It always held the app's id, its key in `apps`, not the app's configured `uuid`.
