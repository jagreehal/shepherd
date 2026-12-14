---
title: "Review before opening a pull request"
description: "Run Shepherd's review on your local change, see what it covers and edits, check that the review finished, and try it on planted bugs."
---

`/shepherd --local` reviews and fixes your change before it reaches GitHub. You run it from your coding agent, in the repository you're working in. It uses the same lenses, verification and fix rules as the [pull request loop](/shepherd/concepts/review-loop/).

Local mode never pushes, comments, commits or sets a status. Shepherd leaves its fixes in your working tree, and you commit them.

:::note
To review a pull request that's already open, run `/shepherd <pr>`, or see [Read and respond to a review](/shepherd/guides/pull-requests/) for the review in GitHub Actions.
:::

## Run a local review

**1. Run /shepherd --local**

Run the command in your coding agent:

```text
/shepherd --local
```

To measure the change from a different ref, add `--base <ref>`. To review without fixing anything, run `/swarm --local` instead.

**2. Let the rounds run**

Each round reviews the change, fixes findings in the working tree, then simplifies. The loop repeats until a round comes back clean, a decision needs you, or it reaches the round cap:

```mermaid
flowchart TD
    C[shepherd local change unpushed commits, staged, unstaged, untracked] --> S[swarm --local checks, router, lenses, verify]
    S --> F{shepherd local finish}
    F -- incomplete --> I[Review incomplete: what was not reviewed]
    F -- complete --> T[triage, local: fix in the working tree]
    T --> SI[simplify]
    SI --> Q{Clean round?}
    Q -- no --> C
    Q -- "a decision is yours" --> Y[Needs you: each option listed]
    Q -- yes --> P[Local checks passed]
    P --> PR[Open the pull request, then /shepherd &lt;pr&gt;]
```

**3. Read the result and commit**

The run ends with one of the results in [How results are reported](#how-results-are-reported). After **local checks passed**, review the edits Shepherd made, commit them, open the pull request, and run `/shepherd <pr>`.

## What the review covers

Shepherd captures the change with `shepherd local change`. The change includes:

- **Unpushed commits**: the commits your branch has that its upstream lacks, or that the remote's default branch lacks if the branch has no upstream.
- **Staged and unstaged edits**: everything you've changed in tracked files.
- **Untracked files**: any new file `.gitignore` doesn't exclude.

Shepherd reads untracked files through a copy of the index, so your own staging stays as you left it.

## What the review reads and edits

Check these before you run a review:

- **Edits**: with `fixes.mode` set to `local` or `push`, Shepherd fixes findings in your working tree. Under `suggest`, the default, it runs one round and reports. It doesn't commit, push, comment or set a status.
- **GitHub**: local mode makes no GitHub writes.
- **Fix rules**: the fixes follow the same rules as the pull request loop. See [Rules for reviews and fixes](/shepherd/concepts/fix-boundaries/).

## Check that the review finished

`shepherd local finish` checks each review against the change before anyone reads it as clean. It reports a review complete only if all of these hold:

- **Stages and lenses**: every stage ran, and every lens ended `ok`.
- **Coverage**: every changed line range reached at least one reviewer.
- **Finding lines**: each finding names a line its file has.
- **Check findings**: Shepherd raised each check finding, or dropped it with a reason.
- **Stable files**: the files didn't change while the review ran.

If any of these fails, the run reports **review incomplete** and lists what's missing. A complete review proves Shepherd put each line in front of a reviewer. That's less than proof the reviewer understood it.

## Check a change is still reviewed

A complete review writes a receipt keyed to a fingerprint of the exact content. To see whether the files on disk still match a reviewed change, run:

```bash
shepherd local status
```

Any edit since the review makes the status `changed`. To check before every push, wire `shepherd local status` into a pre-push hook.

## How results are reported

Local mode ends with one of these results:

- **Local checks passed**: a round came back clean.
- **Needs you**: a decision is yours, and Shepherd lists each option.
- **Review incomplete**: `shepherd local finish` found a gap, and the report names what Shepherd didn't review.
- **Round cap**: the loop stopped at its round limit.

Local mode never reports a change as merge-ready. Merge readiness belongs to the review on the pull request and its `shepherd` status.

## Review from an editor hook

`shepherd local review` runs one review of the change without a coding agent, so a hook can call it. It makes no edits, commits or GitHub writes, and writes no receipt, so `shepherd local status` still needs a `/shepherd --local` or `/swarm --local` review.

- **Change**: the same change `shepherd local change` captures. `--base HEAD` reviews only uncommitted work.
- **Rules**: the root `REVIEW.md`, each subdirectory `REVIEW.md` above a changed file, and the team rule packs the review in GitHub Actions applies to those files: `review.rules`, and your lenses through `rules_from`. Shepherd reads them as committed at `HEAD`, so commit a new rule to apply it.
- **Pinned packs**: Shepherd fetches a `github:owner/repo/path@<sha>` pack through `gh`, so log `gh` in to an account that can read it. If a pack doesn't load or has no rules, Shepherd names it and holds back the approval.
- **Findings**: each prints with the same [brief](/shepherd/guides/pull-requests/#inline-comments) a pull request comment carries, so you can hand it to your agent.
- **Severity**: a broken `refuse` or `escalate` rule prints as a finding with its rule id. A broken `note` rule prints marked `(not blocking)` and leaves the exit code alone.
- **Model**: `SHEPHERD_MODEL`, else the model in the default branch's `.shepherd/config.yml`, with that provider's key. The reviewer's other settings, such as `guard` and `pricing`, come from the same file.
- **On your own machine**: `SHEPHERD_MODEL=ollama/qwen3.8 shepherd local review` reviews with a model Ollama serves, with no key. With `OLLAMA_BASE_URL` unset or local, the change goes to no model provider; a remote `OLLAMA_BASE_URL` receives it (`OLLAMA_HOST` is not read), and telemetry, when you configure it, still exports. The model must call tools: in trials a 4B Qwen found a planted bug, and a 0.6B one could not run a review.
- **What the model sees**: the diff, the names of files that call or test the code you changed, and any file in the repository that `.gitignore` doesn't exclude. If the diff adds a credential, Shepherd reports it and calls no model.

| Exit code | Meaning |
| --- | --- |
| 0 | No findings, or no change to review. Shepherd still lists broken `note` rules, marked `(not blocking)` |
| 1 | Findings, one per line on stdout. A risk the model couldn't rule out, diff it didn't read, a rule pack that didn't load, or files that changed during the review count as findings |
| 2 | The review could not run or ran out of time; stderr gives the reason, and the fix when the provider caused it |

Claude Code hands a `Stop` hook's output back to the agent only when the hook exits 2 and writes to stderr, so wrap the command. Save this as `.claude/hooks/shepherd-review.sh` and make it executable:

```bash
#!/bin/bash
# One review per turn: let the agent stop the second time.
grep -q '"stop_hook_active": *true' && exit 0

cd "$CLAUDE_PROJECT_DIR" || exit 1
findings=$(SHEPHERD_MODEL=amazon-bedrock/zai.glm-5 AWS_REGION=eu-west-2 shepherd local review --base HEAD)

case $? in
  0) exit 0 ;;
  1) echo "$findings" >&2; exit 2 ;; # back to the agent
  *) exit 1 ;;                       # could not run: shown to you, not the agent
esac
```

Then add it to `.claude/settings.json`. The hook's timeout is in seconds. Keep it above the review's own limit, 840 seconds unless you pass `--timeout <seconds>`, so Shepherd has time to report:

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command", "command": "\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/shepherd-review.sh", "timeout": 900 }] }]
  }
}
```

## Try it on planted bugs

To see a local review find real bugs, create the demo repository:

```bash
bunx @jagreehal/shepherd local demo    # prints the repository path and the bugs to expect
```

The demo repository carries seven bugs across the five ways a change reaches the review: an unpushed commit, a staged edit, an unstaged edit, an untracked file and a deleted check. `examples/local-demo/expected.json` lists each bug with its lines.

## Related resources

- [Read and respond to a review](/shepherd/guides/pull-requests/): the review Shepherd posts once the pull request is open
- [Review, triage and CI repair](/shepherd/concepts/review-loop/): how a round runs, step by step
- [Rules for reviews and fixes](/shepherd/concepts/fix-boundaries/): what Shepherd will and won't change
- [Command reference](/shepherd/reference/commands/): every `shepherd local` command and its exit codes
