## What and why

<!-- What does this change, and why? Link the issue if there is one. -->

## Release notes

<!--
What users of TypeDaemon will notice, as markdown bullets. Start a bullet with (breaking), (deprecated), (feat)
or (fix) to file it under that heading, or (internal) to leave it out; the rest go under "Changes". Collected from
the merge commit into the release notes by script/release_notes.ts. Leave it empty if nothing is user-facing; this comment is ignored.
Keep this section before the next "##" heading: it ends there.
-->

## Checks

- [ ] `yarn tsc --noEmit`, `yarn test:types` and `yarn test` pass
- [ ] Dashboard changes: `yarn --cwd dashboard typecheck` and `yarn --cwd dashboard test` pass
- [ ] Docs changed or not needed (`cd docs && yarn build` if edited)
- [ ] Branch is named `feat/`, `fix/` or `docs/`
