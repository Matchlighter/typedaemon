# Contributing to TypeDaemon

Bug reports, fixes and docs improvements are welcome. For a larger change, open an issue first so we can agree on the approach.

Do not submit code that you as a human do not understand. I'm fine with LLM-assisted work, but be able to stand behind it.

## Setup

You need Node.js and Yarn 1 (classic). CI and local dev (asdf/mise) read the Node version from `.tool-versions` (26); the Dockerfile's `node:` image must be kept in step.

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

The `docker-build` job in `ci.yml` builds the Dockerfile (amd64, no push) on every PR, so Dockerfile changes are checked there; locally that needs Docker.

The e2e tests in `e2e.yml` run on master pushes and releases, not PRs, and need Docker and network: fresh install (`yarn test:e2e:fresh-install`), then plugin packages (`yarn test:e2e:plugin-packages`, ESM and CJS packages in the built image) on the same image.

If you touch `docs/`, check the site builds:

```sh
cd docs && yarn install --frozen-lockfile && yarn build
```

## Layout

- `src/`: the daemon, plugins, `@td` API and CLI. JSDoc here is the source for the API reference.
- `dashboard/`: the admin dashboard (Vite + React). See [`dashboard/README.md`](dashboard/README.md).
- `custom_components/`: the Home Assistant integration.
- `docs/`: the VitePress docs site, published at <https://matchlighter.github.io/typedaemon/>.
- `hassio/`: the Home Assistant add-on store, rendered by `script/hassio.ts` into the `hassio` branch in CI.
- `skel/`: the starter config and example apps copied into new installs.
- `test/`: vitest tests.

## Branches and release notes

Name branches `feat/...`, `fix/...` or `docs/...`, and merge through an MR/PR (merge or squash commit, not fast-forward): the merge commit carries the MR/PR title and description, which is where release notes come from.

Describe user-facing changes under a `## Release notes` heading in the MR/PR description (the templates include it). The section ends at the next heading of the same level. Start an item with `(breaking)`, `(deprecated)`, `(feat)` or `(fix)` to file it under "Breaking Changes", "Deprecations", "Features" or "Fixes"; the rest goes under "Changes". Items marked `(internal)` are left out. Prefixes are case-insensitive and have aliases (`(new)`, `(bug)`, `(removed)`, `(chore)` and more): see `CATEGORIES` in `script/release_notes.ts`. Edit the description before merging: after the merge it's fixed in history.

To release, run `yarn release-notes collect <version>`. It drafts `docs/releases/<version>.md` from the commits since the previous tag: each MR/PR's release notes under "Breaking Changes", "Features", "Fixes" (by prefix) and "Changes", then MRs/PRs without notes (by title) and commits made directly on master (by subject) under "Other Commits". If a merge without release notes is of a branch that MRs/PRs were merged into, those are listed too: next to its title if it is an MR/PR itself, else (a long-lived branch merged by hand) in its place, along with the branch's direct commits. Edit it (title, highlights, pruning; see `.claude/skills/release-notes/SKILL.md`), then commit it together with the `package.json` version bump.

That file is the release's notes: CI publishes it verbatim as the GitHub release body and on the docs site. Majors and minors must have one, and CI fails if a change landed after it was committed (`yarn release-notes collect <version> --force` re-drafts it). A patch without one gets the generated notes on GitHub and no page on the docs site.

A master push releases `package.json`'s version when that version has no tag yet. If the release fails (missing or stale notes), fix it and push again; the version doesn't need bumping a second time. A version like `0.9.0b1` is a beta: it ships to the beta image tag and add-on, while every master push also ships edge.

### Patching an older line

To ship `0.8.x` while master is on 0.9, use a `release/0.8` branch, created once from the line's last tag (`git switch -c release/0.8 0.8.1`). A push there releases `package.json`'s version the same way, but only `0.8.*` versions; bump the version on that branch. Get changes onto both lines either way:

- **Merge forward**: MR the change into `release/0.8`, then merge `release/0.8` into master (through an MR whose `## Release notes` is `- (internal) Merge release/0.8`, so it stays out of 0.9's notes). The change's notes stay with 0.8.x, and any `docs/releases/0.8.x.md` reaches master with it. Resolve the `package.json` conflict to master's version. If you merge forward after committing master's next notes file, CI calls it stale, so merge first or re-run `collect --force`.
- **Cherry-pick back**: land the change on master, then `git cherry-pick -x` it into an MR to `release/0.8`, with its release notes copied into that MR's description. Cherry-pick any `docs/releases/0.8.x.md` to master so the docs site keeps it. Suits changes that don't apply cleanly to 0.8, or that 0.8 doesn't otherwise need.

A release only takes the shared targets it's newest in (`releaseTargets` in `script/version.ts`): `beta` (newest beta or release), `latest`/`stable`, the stable add-on, GitHub's latest release and the docs (newest release), and the `<major>.<minor>` image tag (newest of its line). So `0.8.2` after `0.9.0b1` goes to stable but leaves beta alone, and after `0.9.0` it only gets `0.8`.

## License

TypeDaemon is licensed under the [AGPLv3](LICENSE.md) with an [Application Exception](LICENSE-EXCEPTION.md). By submitting a contribution you agree to license it under those same terms.

To report a security problem, see [SECURITY.md](SECURITY.md) instead of opening a public issue.
