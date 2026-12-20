---
name: verify
description: Prove a change to shepherd works by packing the CLI and running it on the demo repository, as a user would. Use before committing a change to the CLI, the gate or a file the package ships.
---

# Verify

Users run the packed bundle. Pack it and drive the command you changed.
`bun run check` is the separate gate for lint, types and tests.

## Drive

From the repository root, after `bun install`, run this in one shell call, since the
variables last only that long. Swap the last block for the command you changed:

```bash
export TMPDIR="$(mktemp -d)"
npm pack --pack-destination "$TMPDIR" --silent
tar xzf "$TMPDIR"/*.tgz -C "$TMPDIR"
shepherd="$TMPDIR/package/dist/shepherd.js"
bun "$shepherd" local demo   # makes the demo repository and prints its path
cd "$TMPDIR"/shepherd-demo-*/app

bun "$shepherd" preview --working-tree        # "changed   4 file(s)"
bun "$shepherd" config validate               # "ok: ..."
bun "$shepherd" local review; echo "exit $?"  # exit 1 on the demo key in src/config.ts, before any model runs
bun "$shepherd" workflows                     # writes .github/workflows and .shepherd/config.yml
```

These need no model and no GitHub. Then try one input the change should refuse.

Stay in the demo repository. Run a command that posts, pushes or sets a status
(`review`, `gate --post`, `settle`, `init`), or a paid model call, only when the user asked
for it. When only such a command shows the change, report `not verified` and give the
command for the user to run.

`bun run check` covers the contracts in skill text, and `AGENTS.md` says when a skill edit
needs `shepherd eval`.

## Report

Name each command, its exit code and the output line that proves the change. Delete the
temp directory, and check `git status` here shows only your own changes.
