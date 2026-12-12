# Next release

## Changes

- A `@resumable` holding a Home Assistant object from the plugin's store, such as `ha.states["light.kitchen"]` or a device, can now be saved: the object is stored as a reference and comes back as the live object after the restart. Before, holding one stopped the resumable from being saved.
- The Home Assistant store package was renamed from `@matchlighter/ha-mobx-store` to `ha-mobx-store`. If your app imports types from it, change the import to `ha-mobx-store`.
