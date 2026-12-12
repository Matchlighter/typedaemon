# Next release

## Changes

- `wait(expr, { for })` inside a `@resumable` now keeps its progress across a restart: if the condition is still true when resumed, the time it already held counts. Before, the hold started over.
