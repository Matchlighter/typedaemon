---
name: release-notes
description: Draft hand-written release notes (docs/releases/<version>.md) for a typedaemon release. Use when a major/minor release needs notes, or CI says a major is missing them.
---

# Release notes

Output: `docs/releases/<version>.md`. Plain markdown, first line `# <version>: <headline>` (docs site renders it later). It is prepended by `script/release_notes.ts --version` above the "Changes" (manual notes from `docs/releases/next.md`, then those collected from MR descriptions' `## Release notes` sections) and the generated change list, so never repeat either.

Majors (X.0.0) require the file; minors get one when users see something new; patches never.

## Steps

1. **Range.** `LAST=$(git describe --tags --abbrev=0)`. Done when `$LAST` is the previous released tag.
2. **Generated list.** `yarn -s ts-node --transpile-only script/release_notes.ts --from $LAST`: the collected "Changes", then commit subjects. Done when you have read every entry.
3. **Closed beads.** `bd list --status closed --closed-after $(git log -1 --format=%cs $LAST)`. Done when each closed bead is classified user-visible or internal; internal ones are dropped.
4. **Public types diff.** Emit declarations for the tag and for HEAD, then diff:
   ```
   T=$(mktemp -d)
   yarn -s tsc --emitDeclarationOnly --declaration --noEmit false --outDir $T/new
   mkdir $T/src && git archive $LAST | tar -x -C $T/src && ln -s "$PWD/node_modules" $T/src/node_modules
   (cd $T/src && yarn -s tsc --emitDeclarationOnly --declaration --noEmit false --outDir $T/old)
   diff -ru $T/old $T/new
   ```
   Done when every added, removed, or changed export reachable from `index.d.ts` is accounted for. Removals and signature changes are breaking: each gets a migration line.
5. **Draft.** Group by what the user does: Highlights, Breaking changes (with migration), Upgrade notes. Lead with the biggest user-visible change. Each claim traces to a generated entry, bead, or types diff line; show a short snippet for new API. Drop what none of the three sources supports.
6. **Humanize.** Run the `humanizer:humanizer` skill on the draft. Done when it returns clean prose and the facts are unchanged.
7. **Verify.** `yarn -s ts-node --transpile-only script/release_notes.ts --version <version> --check` exits 0 and the rendered output starts with your file.

After the release is tagged, clear the released entries from `docs/releases/next.md` (keep its title and comment). Not before: CI reads it at the release commit.
