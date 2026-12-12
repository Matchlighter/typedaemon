# Contributing to TypeDaemon

Bug reports, fixes and docs improvements are welcome. For a larger change, open an issue first so we can agree on the approach.

## Setup

You need Node.js and Yarn 1 (classic). CI runs on Node 22; `.tool-versions` and the Dockerfile use Node 25. Either works for development.

```sh
yarn install --frozen-lockfile        # also applies patches/ via patch-package
yarn --cwd dashboard install --frozen-lockfile
yarn dev                              # runs src/cli.ts with ts-node
```

## Checks

CI runs these, so run them before opening a PR:

```sh
yarn tsc --noEmit                     # typecheck
yarn test:types                       # typecheck tests, incl. the public API type tests
yarn test                             # vitest
yarn --cwd dashboard typecheck
yarn --cwd dashboard test             # vitest
(cd test/companion && pip install -r requirements.txt && pytest)   # `companion` job: custom_components tests
```

The fresh-install e2e (`yarn test:e2e:fresh-install`, `e2e.yml`) runs on master pushes and releases, not PRs. It needs Docker and network.

If you touch `docs/`, check the site builds:

```sh
cd docs && yarn install --frozen-lockfile && yarn build
```

## Layout

- `src/`: the daemon, plugins, `@td` API and CLI. JSDoc here is the source for the API reference.
- `dashboard/`: the admin dashboard (Vite + React). See [`dashboard/README.md`](dashboard/README.md).
- `custom_components/`: the Home Assistant integration.
- `docs/`: the VitePress docs site, published at <https://matchlighter.github.io/typedaemon/>.
- `skel/`: the starter config and example apps copied into new installs.
- `test/`: vitest tests.

## Branches and release notes

Name branches `feat/...`, `fix/...` or `docs/...`. Changes are merged with a merge commit, and `script/release_notes.ts` groups the release notes by the branch prefix: `feat/` under Features, `fix/` under Fixes, `docs/` under Documentation, anything else under Other.

Describe user-facing changes under a `## Release notes` heading in the MR/PR description (the templates include it). The section ends at the next heading of the same level. The merge commit carries the description (GitLab's merge commit template includes it; GitHub uses the PR title and description), and `script/release_notes.ts` collects these sections under "Changes", above the generated list. Edit the description before merging: after the merge it's fixed in history. Notes that belong to no MR go in `docs/releases/next.md`, listed first; it is cleared by hand once each release is tagged.

Major and minor releases can also have hand-written notes in `docs/releases/<version>.md`, printed above everything else; see `.claude/skills/release-notes/SKILL.md` for the format.

## License

TypeDaemon is licensed under the [AGPLv3](LICENSE.md) with an [Application Exception](LICENSE-EXCEPTION.md). By submitting a contribution you agree to license it under those same terms.

To report a security problem, see [SECURITY.md](SECURITY.md) instead of opening a public issue.
