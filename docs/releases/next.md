# Next release

## Changes

- `light` entities accept `color_temp_kelvin`, `min_kelvin` and `max_kelvin`. With `color_temp_kelvin: true`, `color_temp` is in Kelvin in commands and state.
- A `light`'s published brightness is clamped to `0..brightness_scale` (default 255).
