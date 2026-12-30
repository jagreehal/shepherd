#!/usr/bin/env bun
// shepherd install   [--project | --target <dir>] [--link] [--force]
// shepherd uninstall [--project | --target <dir>]
// shepherd lens new <name> [--from <template>] [--applies <glob>]... [--description <text>]   (templates: lenses/)
// shepherd lens add <skill> [--name <name>] [--applies <glob>]... [--description <text>] [--global]
// shepherd lens list
// shepherd models [ladder <model>... | pin <lens-or-runner> <model>] [--global]
// shepherd opencode-agents [--file <lenses.yml>]   (agents for OpenCode 1.x, from the default branch's lenses.yml)
// shepherd garden <owner/repo>... [--since YYYY-MM-DD] [--min-prs <n>] [--traces <otlp.json>]... [--tempo-url <url>] [--trace-retries <n>] [--trace-wait-ms <ms>] [--trace-cost-usd <usd>]
// shepherd local change [--base <ref>]              (the change before a PR: unpushed commits, staged, unstaged, untracked)
// shepherd local finish <record.json> [--base <ref>]  (check a local review against that change; complete writes a receipt)
// shepherd local status [--base <ref>]              (is the change on disk the one a complete review covered?)
// shepherd local review [--base <ref>] [--json] [--timeout <seconds>]  (one model review of that change, no agent: exits 1 on findings, 2 when it could not run)
// shepherd local demo [<dir>]                       (a repository with planted bugs to try /shepherd --local on)
// shepherd init [--preset review-only|local-fix|push] [--from <pack>] [--stacks] [--model <id>] [--allow-repository-secrets]  (scaffold .shepherd/config.yml)
// shepherd config validate                          (the working tree's policy: exits 1 on a problem)
// shepherd config schema                            (the JSON Schema of .shepherd/config.yml, for editors)
// shepherd config explain [--json] [--working-tree] (effective policy and where each setting came from)
// shepherd inline <round.json>                     (JSON: swarm's inline review, for POST /pulls/<n>/reviews)
// shepherd summary <round.json> [--previous <comment.md>] [--body] [--fanout <fanout.json>]   (Markdown: swarm's summary comment)
// shepherd branding [--working-tree]                (JSON: the name, avatar, glyphs and headers posted comments use)
// shepherd fanout [--base <ref>] [--working-tree]   (JSON: the lenses swarm starts beside the router, each with its scope)
// shepherd preview [--recipe <name>] [--base <ref>] [--working-tree]  (what would run on your change)
// shepherd doctor [--json]                          (is this machine and repository set up? each problem says what to do)
// shepherd pin --seal <snapshot>  (deletes the links in a snapshot that lead outside it, and prints each)
// shepherd pin --snapshot [--commit <sha>]  (copies the working tree, or the commit's files, to a temp directory and prints its path: take one before each uncommitted fix, pass it as --before)
// shepherd pin --drop <snapshot>  (deletes that directory once the fix is pinned or given up)
// shepherd pin [--commit <sha> [--revert <fix>]] [--before <tree>] --expect <text> [--timeout <seconds>] -- <test command>...  (JSON: does the test fail without the fix's code, naming <text>, and pass with it? 0 pinned, 1 unpinned, 2 unchecked)
// shepherd acceptance <suggest|local> [--pr <n>] -- <agent command>...  (run it; check it kept to the mode)
// shepherd trace event <stage> <start|end> --pr <n> [--round <n>] [--outcome ok|failed|skipped] [--retries <n>] [--head <sha>]
// shepherd stack <pr>                              (JSON: a stacked parent and the range to review, or a wrong base)
// shepherd interdiff <since> <base> [--head <sha>] [--since-base <sha>]  (JSON: how the PR's own change moved since a reviewed head)
// shepherd coverage <round.json> --diff <path>     (JSON: changed ranges no finished lens reached; non-zero when any)
// shepherd reviewed <summary.md>                   (JSON: the head and base tip the previous round reviewed)
// shepherd eval export <case-id> <dir> | eval import <case-id> <comments.json> --config <label> --login <reviewer> [--cost <usd>]
// shepherd impact <diff>                            (JSON: changed exports, files naming them, each source's tests, stale references)
// shepherd number <diff>                            (the diff with each line's old and new numbers, under a contents list)
// shepherd ci-log <log>                             (JSON: a failed job log's error lines, and a window on the last error)
// shepherd eval run <cases-dir> --config <label> [--repeat <n>] [--out <dir>] -- <agent command>...  (review each case, keep each run)
// shepherd eval score <runs-dir> [--cases <dir>] [--json]  (precision and recall per configuration, dev and held-out apart)
// shepherd workflows [--upgrade] [--model <id>] [--environment <name>] [--aws-region <region>] [--anthropic-oidc] [--vertex-oidc] [--status-app] [--ci-fix]  (write shepherd.yml, shepherd-trigger.yml and the reviewer's policy)
// shepherd notify --pr <n> --repo <owner/repo> --head <sha> --state success|failure|pending|error --file <description.txt>
// shepherd trace flush --pr <n> --repo <owner/repo> --head <sha> --outcome <how it ended> [--base <sha>] [--ci-run <id> --ci-attempt <n>] [--related <traceparent>]...
//
// Default: skills to ~/.claude/skills, the /shepherd command to ~/.claude/commands.
// --project installs into ./.claude of the current repository instead.
// --target <dir> installs skills only, into any agent's skills directory (e.g. ~/.codex/skills, ./.agents/skills).
// A lens wraps any skill as a swarm reviewer: .shepherd/lenses.yml for the repository, --global for a
// personal preview that prints locally and never posts. Model ids pass straight to the harness's agent
// tool (`haiku` on Claude Code, `provider/model` on OpenCode); --model on a lens pins it to one.
import { HELP, USAGE, opts, command } from "./cli-context.ts";
import { runSetup } from "./commands/setup.ts";
import { runLens } from "./commands/lens.ts";
import { runLocal } from "./commands/local.ts";
import { runReview } from "./commands/review.ts";
import { runConfig } from "./commands/config.ts";
import { runEval } from "./commands/eval.ts";
import { runPin } from "./commands/pin.ts";

// Before any command runs: `shepherd init --help` must not set anything up.
if (opts.help) {
  const forms = USAGE.split("\n").filter((l) => command && l.trim().startsWith(`shepherd ${command} `));

  console.log(forms.length ? `usage:\n${forms.join("\n")}` : HELP);
  process.exit(0);
}

/** Run the command in the first group that knows it. */
async function handled(): Promise<boolean> {
  for (const run of [runSetup, runLens, runLocal, runReview, runConfig, runEval, runPin]) if (await run()) return true;

  return false;
}

if (await handled()) {
  // done: a command group ran it
} else if (command === "help" || !command) {
  console.log(opts.all ? USAGE : HELP);
} else {
  const known = USAGE.split("\n").filter((l) => l.trim().startsWith(`shepherd ${command} `) || l.trim() === `shepherd ${command}`);

  console.error(known.length ? `usage:\n${known.join("\n")}` : `unknown command: ${command}\n\n${HELP}`);
  process.exit(2);
}
