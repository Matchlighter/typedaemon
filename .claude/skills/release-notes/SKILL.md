---
name: release-notes
description: Release notes for a typedaemon release (docs/releases/<version>.md). Use when cutting a release, or when CI says a release's notes are missing or stale.
---

# Release notes

`docs/releases/<version>.md` is the whole of a release's notes: CI publishes it verbatim as the GitHub release body, and the docs site renders it. Majors and minors require it; a patch gets one only when it has something to say beyond the generated list.

`yarn release-notes collect` drafts it from the mainline commits since the previous tag: a `# <version>` title, an editing comment, "Breaking Changes", "Deprecations", "Features" and "Fixes" (items in MR/PR `Release notes` sections prefixed `(breaking)`, `(deprecated)`, `(feat)` or `(fix)`, or an alias from `CATEGORIES` in `script/release_notes.ts`), "Changes" (the rest of those sections, minus `(internal)` items), then "Other Commits" (MRs/PRs without notes by title, direct commits by subject). When a merge without notes is of a branch that itself had MRs/PRs merged into it, those are collected too: next to its title if it is an MR/PR, else in its place, along with the branch's direct commits. You turn that draft into the notes; it is committed with the `package.json` version bump.

## Steps

1. **Draft.** `yarn -s release-notes collect <version>` (`--force` to re-draft an existing file, which discards its edits). Done when the file exists and the "from" it reports is the previous released tag; set `LAST` to it.
2. **Read the draft.** Done when you have read every entry in every section.
3. **Closed beads.** `bd list --status closed --closed-after $(git log -1 --format=%cs $LAST)`. A bead whose work is not on HEAD (an unmerged branch) is out. Done when each remaining bead is classified user-visible or internal; internal ones are dropped.
4. **Public types diff.** Emit declarations for the tag and for HEAD, then diff:
   ```
   T=$(mktemp -d)
   yarn -s tsc --emitDeclarationOnly --declaration --noEmit false --outDir $T/new
   mkdir $T/src && git archive $LAST | tar -x -C $T/src && ln -s "$PWD/node_modules" $T/src/node_modules
   (cd $T/src && yarn -s tsc --emitDeclarationOnly --declaration --noEmit false --outDir $T/old)
   diff -ru $T/old $T/new
   ```
   Done when every added, removed, or changed export reachable from `index.d.ts` is accounted for. Removals and signature changes are breaking: each gets a migration line.
5. **Edit.**
   - Title: `# <version>: <headline>`, naming the biggest user-visible change.
   - Above the generated sections: Highlights and Upgrade notes. Each item under "Breaking Changes" (and any breaking change elsewhere, or found in step 4) needs its migration. Show a short snippet for new API. Explain each breaking change once.
   - Prune the generated sections: MR template leftovers, tool footers, "None" placeholders, and anything a later entry contradicts or supersedes.
   - Delete the editing comment.

   Done when each claim traces to a draft entry, bead, or types diff line, and nothing the three sources support is missing.
6. **Humanize.** Run the `humanizer:humanizer` skill on the file. Done when it returns clean prose and the facts are unchanged.
7. **Verify.** `yarn -s release-notes body <version>` exits 0 and prints the file. After it is committed, `check <version>` must stay green: a change merged later makes it stale, and needs adding by hand.
