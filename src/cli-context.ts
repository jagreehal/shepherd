// What every command shares: the parsed arguments, the repository, the time budget, and the bundle's own paths.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { type Outcome } from "./install.ts";
import { git } from "./local.ts";
import { withBudget } from "../gate/src/github.ts";
import { PROVIDER_KEY_ENVS } from "./lens.ts";

export const BUNDLE_ROOT = path.resolve(import.meta.dir, "..");

/** What runs shepherd again: the bundle when installed, src/bin.ts in a clone. */
export const ENTRY = import.meta.path.endsWith(".ts") ? path.join(BUNDLE_ROOT, "src", "bin.ts") : import.meta.path;

/** This CLI's version: workflows and the policy's schema line pin to it. */
export const bundleVersion = () => z.object({ version: z.string() }).parse(JSON.parse(readFileSync(path.join(BUNDLE_ROOT, "package.json"), "utf8"))).version;

export const HELP = `usage: shepherd <command>

commands:
  init        set up this repository: config, workflows, secrets on GitHub
  doctor      check the setup can run, and say what to fix
  review      start a review of a PR in GitHub Actions and print the run's URL
  status      where a PR is (reviewing, fixing, waiting for CI, needs you, ready) and what to do next
  gate        the approval gate's verdict on a PR, here or posted to it
  config      inspect the settings and where each comes from (explain, validate)
  models      show or set the model for each tier
  lens        list or add review lenses
  workflows   write or upgrade the workflow files
  local       whether a local review covered your branch

  shepherd help --all lists every command, including those the workflows call.`;

export const USAGE = `usage: shepherd install   [--project | --target <dir>] [--link] [--force]
       shepherd uninstall [--project | --target <dir>]
       shepherd lens new <name> [--from <template>] [--applies <glob>]... [--description <text>]
       shepherd lens add <skill> [--name <name>] [--applies <glob>]... [--description <text>] [--global]
       shepherd lens list
       shepherd models [tier <name> <model> | ladder <model-or-tier>... | pin <runner-lens-or-group> <model-or-tier>] [--global]
       shepherd opencode-agents [--file <lenses.yml>]
       shepherd garden <owner/repo>... [--since YYYY-MM-DD] [--min-prs <n>] [--traces <otlp.json>]... [--tempo-url <url>] [--trace-retries <n>] [--trace-wait-ms <ms>] [--trace-cost-usd <usd>]
       shepherd local change [--base <ref>]
       shepherd local finish <record.json> [--base <ref>]
       shepherd local status [--base <ref>]
       shepherd local review [--base <ref>] [--json] [--timeout <seconds>]
       shepherd local demo [<dir>]
       shepherd init [--preset review-only|local-fix|push] [--from <pack>] [--stacks] [--model <id>] [--yes] [--allow-repository-secrets]
       shepherd review <pr>
       shepherd status <pr>
       shepherd gate <pr> [--post] (shepherd gate --help for its options)
       shepherd config validate
       shepherd config schema
       shepherd config explain [--json] [--working-tree]
       shepherd inline <round.json>
       shepherd summary <round.json> [--previous <comment.md>] [--body] [--fanout <fanout.json>]
       shepherd branding [--working-tree]
       shepherd fanout [--base <ref>] [--working-tree]
       shepherd preview [--recipe <name>] [--base <ref>] [--working-tree]
       shepherd doctor [--json]
       shepherd acceptance <suggest|local> [--pr <n>] -- <agent command>...
       shepherd pin --snapshot [--commit <sha>] | --seal <snapshot> | --drop <snapshot>
       shepherd pin [--commit <sha> [--revert <fix>]] [--before <tree>] --expect <text> [--timeout <seconds>] -- <test command>...
       shepherd trace event <stage> <start|end> --pr <n> [--round <n>] [--outcome ok|failed|skipped] [--retries <n>] [--head <sha>]
       shepherd trace flush --pr <n> --repo <owner/repo> --head <sha> --outcome <how it ended> [--base <sha>] [--ci-run <id> --ci-attempt <n>] [--related <traceparent>]...
       shepherd stack <pr>
       shepherd interdiff <since> <base> [--head <sha>] [--since-base <sha>]
       shepherd impact <diff>
       shepherd number <diff>
       shepherd ci-log <log>
       shepherd reviewed <summary.md>
       shepherd coverage <round.json> --diff <path>
       shepherd eval run <cases-dir> --config <label> [--repeat <n>] [--out <dir>] -- <agent command>...
       shepherd eval score <runs-dir> [--cases <dir>] [--json]
       shepherd eval export <case-id> <dir>
       shepherd eval import <case-id> <comments.json> --config <label> --login <reviewer> [--cost <usd>] [--duration-ms <n>]
       shepherd model-id <provider:model | provider/model>
       shepherd workflows [--upgrade] [--model <id>] [--environment <name>] [--aws-region <region>] [--anthropic-oidc] [--vertex-oidc] [--status-app] [--ci-fix]
       shepherd working --pr <n> --repo <owner/repo> [--head <sha>]
       shepherd notify --pr <n> --repo <owner/repo> --head <sha> --state success|failure|pending|error --file <description.txt>`;

export const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    project: { type: "boolean", default: false },
    all: { type: "boolean", default: false }, // help: every command, not only the everyday ones
    help: { type: "boolean", short: "h", default: false },
    target: { type: "string" },
    link: { type: "boolean", default: false }, // symlink instead of copy: for a local clone you edit, never for bunx
    force: { type: "boolean", default: false },
    name: { type: "string" },
    applies: { type: "string", multiple: true },
    description: { type: "string" },
    global: { type: "boolean", default: false },
    model: { type: "string" }, // lens add: the lens's model; init, workflows: the session model, written to models.loop
    "anthropic-oidc": { type: "boolean", default: false }, // workflows: Claude through Anthropic's workload identity federation, with no key
    "vertex-oidc": { type: "boolean", default: false }, // workflows: Claude on Google Vertex AI, with no key
    "status-app": { type: "boolean", default: false }, // workflows: a GitHub App signs the shepherd check
    "ci-fix": { type: "boolean", default: false }, // workflows: add shepherd-fix.yml, which a `/fix` comment starts
    environment: { type: "string" }, // workflows: the GitHub environment whose secrets hold the model keys
    upgrade: { type: "boolean", default: false }, // workflows: rewrite existing workflows from the current templates
    since: { type: "string" },
    file: { type: "string" }, // opencode-agents: a lenses.yml to read instead of the default branch's
    "min-prs": { type: "string", default: "3" },
    traces: { type: "string", multiple: true }, // garden: OTLP JSON or collector JSON-lines files
    "tempo-url": { type: "string" }, // garden: read-only Tempo API, never the OTLP ingest endpoint
    "trace-retries": { type: "string" },
    "trace-wait-ms": { type: "string" },
    "trace-cost-usd": { type: "string" },
    timeout: { type: "string", default: "840" }, // local review: seconds for the whole run, under the documented hook's 900
    base: { type: "string" }, // local: the ref the change is measured from
    from: { type: "string" }, // lens new: a starter lens in lenses/; init: the pack to extend
    json: { type: "boolean", default: false },
    previous: { type: "string" }, // summary: the summary comment already on the PR, whose rounds carry forward
    body: { type: "boolean", default: false }, // summary: no marker or header, for the handoff findings.md
    fanout: { type: "string" }, // summary: `shepherd fanout`'s output, default $SHEPHERD_FANOUT; lenses it lists but the round lacks show as could_not_run
    "working-tree": { type: "boolean", default: false }, // explain, preview: your edits instead of the default branch
    recipe: { type: "string" },
    preset: { type: "string" }, // init: how far fixes go
    audit: { type: "boolean", default: false }, // workflows: also the scheduled OWASP playbook audit
    outputs: { type: "boolean", default: false }, // ci-settings: key=value lines for $GITHUB_OUTPUT
    "aws-region": { type: "string" }, // workflows: the reviewer's Bedrock region
    stacks: { type: "boolean", default: false }, // init: add a lens for each stack the repository uses
    "allow-repository-secrets": { type: "boolean", default: false }, // init: store the key even where any branch's workflow can read it
    yes: { type: "boolean", short: "y", default: false }, // init: set the secrets and the approval setting without asking
    commit: { type: "string" }, // pin: the fix commit to check; without it, the working tree's change
    before: { type: "string" }, // pin: the baseline: a commit, a tree, or a --snapshot path; without it, the commit's parent or HEAD
    snapshot: { type: "boolean" }, // pin: copy the working tree, or --commit's files, to a temp directory and print its path
    drop: { type: "string" }, // pin: delete a snapshot directory
    seal: { type: "string" }, // pin: delete a snapshot's links that lead outside it
    revert: { type: "string" }, // pin: with --commit, check this one fix on that later head, red taking out only its diff
    expect: { type: "string" }, // pin: the assertion's own failure message, which the red run must print
    pr: { type: "string" }, // acceptance: the PR whose threads must stay as they were; trace: the PR; summary, inline: the PR whose review threads a link may name
    round: { type: "string" }, // trace: the quality-loop round
    outcome: { type: "string" }, // trace: how a step or iteration ended
    retries: { type: "string" },
    head: { type: "string" }, // trace, notify, interdiff: the head SHA
    diff: { type: "string" }, // inline, coverage: the reviewed diff
    "since-base": { type: "string" }, // interdiff: the base tip the earlier head was reviewed against
    cost: { type: "string" }, // eval import: what the outside reviewer's run cost, in USD
    login: { type: "string" }, // eval import: the reviewer's GitHub login, whose top-level comments are the findings
    "duration-ms": { type: "string" }, // eval import: how long it took
    state: { type: "string" }, // notify: the commit status state just set
    repo: { type: "string" }, // trace flush: owner/repo
    "ci-run": { type: "string" },
    "ci-attempt": { type: "string" },
    related: { type: "string", multiple: true }, // trace flush: traceparent of a related trace, such as gate's review
    config: { type: "string" }, // eval run: the label runs are grouped and compared under
    repeat: { type: "string", default: "1" }, // eval run: reviews per case; one run says little about a model
    out: { type: "string" }, // eval run: where run files go, default evals/runs
    cases: { type: "string" }, // eval score: the cases the runs reviewed, default evals/cases
  },
});

export const base = opts.project ? path.join(process.cwd(), ".claude") : path.join(homedir(), ".claude");

export const skillsDest = opts.target ? path.resolve(opts.target) : path.join(base, "skills");

export const commandsDest = opts.target ? null : path.join(base, "commands");

export const timeoutMs = Number(opts.timeout) * 1000;

/** Why --timeout is unusable (not a number of seconds, or out of range), or null. NaN fails both comparisons. */
export const timeoutProblem = timeoutMs > 0 && timeoutMs <= 86_400_000 ? null : "--timeout takes a number of seconds, up to 86400";

/** What is left of --timeout, counted from process start, so finding the repository spends it too. */
export const timeLeft = () => Math.floor(timeoutMs - performance.now());

export const repoRoot = (() => {
  try {
    return withBudget(timeLeft(), () => git(process.cwd(), ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    return process.cwd();
  }
})();

export const report = (outcomes: Outcome[]) => {
  for (const o of outcomes) console.log(`${o.action.padEnd(9)} ${o.name.padEnd(24)} ${o.dest}`);

  return outcomes.some((o) => o.action === "skipped");
};

export const [command, sub, skillRef, ...rest] = positionals;

/** Print a lens error as one line and exit 1. */
export const orExit = <T>(run: () => T): T => {
  try {
    return run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

// Secrets config explain shows only as set or unset.
export const SECRETS = ["SHEPHERD_TOKEN", "SHEPHERD_NOTIFY_WEBHOOK", ...new Set(PROVIDER_KEY_ENVS)];

export const MERGE_NOTE = "shepherd reads .shepherd/ from the default branch: commit and merge it before it takes effect.";
