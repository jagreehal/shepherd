# @jagreehal/shepherd

## 0.32.0

### Minor Changes

- 42a4916: - Swarm backs each HIGH or CRITICAL behaviour finding on your own pull requests and local changes with a failing test, run in a throwaway copy.
  - `shepherd pin --snapshot --commit <sha>` copies a commit's files to a temp directory, and `shepherd pin --seal <snapshot>` keeps the copy to its own files.
  - Swarm installs dependencies offline, from what your machine has cached.

### Patch Changes

- fc3aebd: - Shepherd ships with the latest model provider, AI SDK and telemetry libraries.
  - The `invoke_agent` telemetry span is named `invoke_agent` alone. The model name stays on the `chat` spans.

## 0.31.0

### Minor Changes

- d78a4c2: - The review reads CI's results on the pull request, with the log around the last error of a failed job.
  - `/fix` repairs failed CI jobs beside Shepherd's findings. On an issue, `/fix <what you want>` makes the change on a new branch and links you to open the pull request. It follows the house rules nearest each file.
  - Claude runs without a stored key, through Anthropic (`shepherd workflows --upgrade --anthropic-oidc`) or Google Vertex AI (a `vertex/` model and `--vertex-oidc`).
  - The reviewer reads descriptions and comments as GitHub shows them, and `ignore_comments_from` names logins to leave out.
  - Shepherd redacts more kinds of credential from what it posts: AWS, Slack, Google and Stripe keys, private keys and JSON web tokens.
  - `shepherd pin` follows paths that go through links.
- 527181b: - `shepherd pin` checks that a fix's test fails without the fix, for the reason its assertion names, and passes with it. Triage, ci-repair and the shepherd loop run it before a fix's thread resolves or its commit pushes.
  - `shepherd local review` can use a model Ollama serves: set `SHEPHERD_MODEL=ollama/<model>`, with no key.
  - `shepherd eval score` prints a 95% interval beside recall and precision, lists false positives on clean cases apart, and names a configuration only once the held-out cases hold at least 10 bugs and one clean case.
  - Shepherd's git reads ignore replace refs and grafts, and refuse a repository with a graft file.
  - The skills name the PR's host and repository in every `gh` command, and push through one documented procedure.

### Patch Changes

- f78178c: Fix commits rely on Shepherd's own checks and pins, and skip any `verify` or `simplify` skill your Claude Code session asks for before a commit.

## 0.30.0

### Minor Changes

- 9257088: - Each blocking finding now ends with a brief for whoever fixes it: where else the mistake occurs, what must be true once it's fixed, what to keep working, and the test to add. Local reviews, CI reviews, `/fix` and triage all use it.

## 0.29.0

### Minor Changes

- 94104ee: - Shepherd keeps its approval, with no model call, when a push leaves your pull request's diff and the review rules unchanged, such as a merge of `main`. Run `shepherd workflows --upgrade` to turn it on.

## 0.28.0

### Minor Changes

- 544dccc: - `shepherd gate replay` shows what your review policy does with pull requests you already merged: which go to the review, which need a person, and which you reverted later. It calls no model.
  - `shepherd garden` scores reviews in GitHub Actions: how each finding ended, rounds per pull request, and the cost per fixed finding.
  - Each review counts the pull request's finding threads: open, fixed and closed by hand.
  - A finding that returns after a fix links to its earlier thread and holds the approval.
  - A finding your `REVIEW.md` lets through quotes the rule, checked against the file.
  - An approval and `/fix` both need every house rule read first.
  - `shepherd init` stores the model key where only the default branch can use it. To store it on the repository instead, pass `--allow-repository-secrets`.

## 0.27.1

### Patch Changes

- e59e0cf: - Name tags such as `<pre>` in a `REVIEW.md` sentence, and save the file with any line endings: Shepherd reads its includes and links the same way.
  - A suggestion that matches its cited lines stays on them, and one that changes nesting alone is ready to commit.
  - Worked examples keep values such as `f(result=1)` whole. You can write the parts as a list, in brackets or with labels such as `Actual result:`.
  - A title taken from a finding's text keeps its whole first sentence.

## 0.27.0

### Minor Changes

- 6e85022: - Reviews run from the default branch, and `shepherd init` keeps the model key in a GitHub environment for that branch. To upgrade, run `shepherd workflows --upgrade`, then `shepherd init`, and set model and telemetry endpoints in `.shepherd/config.yml`.
  - `REVIEW.md` decides what blocks a merge, what is minor and when a person decides. The review shows each finding your rules let through.
  - Comment `/fix` and Shepherd fixes its open findings in one commit for a person to approve. Install it with `shepherd workflows --ci-fix`, or print the patch with `shepherd gate fix <pr>`.
  - Shepherd resolves a thread once new code fixes its finding.
  - `fixes.mode` defaults to `suggest`. Choose `local` or `push` to let Shepherd change code.
  - Set `review.author_can_accept: true` to accept an escalation on your own pull request with an `/approve` review.
  - `shepherd workflows --status-app` signs the `shepherd` status with your GitHub App.
  - A person approves a pull request that deletes a test file, or one whose rule packs need attention.
  - `review.house_rules_chars` sets how many characters of house rules a review reads: 48,000 by default.

## 0.26.0

### Minor Changes

- 0d46294: `shepherd local review` applies your team rule packs as committed at `HEAD`: `review.rules`, your lenses and pinned packs. You see each broken rule with its id before you open a pull request, and `note` rules print as not blocking.

## 0.25.0

### Minor Changes

- 2bb2840: `shepherd local review` reviews your local change with one model call, from the terminal or an editor hook. It applies the `REVIEW.md` files committed at `HEAD` and uses `SHEPHERD_MODEL` or your repository's configured model. Gitignored files and added credentials stay on your machine.

## 0.24.0

### Minor Changes

- 0c016e6: While a review runs, Shepherd posts a "shepherd is reviewing" comment that links to the run, and deletes it when the run ends. A later run deletes any comment a cancelled run left behind. Comment headers open with Shepherd's icon in place of 🤖. A comment counts as automated when it opens with the header, in either form; one that quotes the header further down counts as a person's.

## 0.23.1

### Patch Changes

- 3ed9c0e: Each standards entry names its rule's `source` beside the `finding`. A breach posts as a line comment when its finding opens with the changed file's `file:line` and its source is a `REVIEW.md` in a directory above that file, or a file or skill the root `REVIEW.md` includes. Other breaches, such as `CODING_STANDARDS.md` ones, go in notes. Shepherd labels each included file with its path, and the labels count toward no limit. The `shepherd gate --json` evidence file holds each standards entry as `{ source, finding }`.

## 0.23.0

### Minor Changes

- 2793adf: Shepherd reads `REVIEW.md` the way Claude Code Review reads it, so one file steers both. Its rules post as line comments, and the root file can include files beside it and skills from `.claude/skills/` or `.agents/skills/` with `@` lines. Its skip paths, caps and severities shape notes and standards, within Code Review's size and link limits, and the review lists any rule a limit left out. A PR that only adds a skip or a cap to `REVIEW.md` escalates to a person. To keep line comments, rename `CODING_STANDARDS.md` to `REVIEW.md`. To escalate those edits in an existing setup, copy `scrutiny.review_agents.instruction` from the default policy.

## 0.22.0

### Minor Changes

- 9e9908d: The review reads `CODING_STANDARDS.md` with the other house rules from the default branch, at the root and in every directory above a changed file. The nearer file wins. Markdown files those rules link to inside the repository are read too. A `CODING_STANDARDS.md` breach posts as a line comment on any verdict, including an approval, so triage can fix it. On a stacked PR the breach is listed in the review only: GitHub cannot anchor a line comment to the parent-relative diff.
  
  A `thermo-nuclear` lens pack adds a maintainability pass as notes: reframes that remove new branches, special cases in unrelated flows, growth past 1000 lines, one-call wrappers, casts and silent fallbacks, logic outside its owning layer, and half-applied updates. Rules a team wants fixed on every PR belong in `CODING_STANDARDS.md`.
  
  The PR comment is the quick view: earlier rounds listed open, folded sections name their reason, coding standards open on an approval, and a link to the run's full summary. The full summary opens every section, lists the house-rule files that applied, and opens the fix-with-an-agent prompt. Gate denials list earlier rounds too. House rules are read once per review in `gate/src/house-rules.ts`. An `@` that could start a mention in model text gets a zero-width space, so `@returns` notifies no one.

## 0.21.1

### Patch Changes

- ac77aa4: Every line comment opens with a bold title. A spaced dash ends the title as a sentence break does, and a first clause too long to scan gives its opening words as the title, with the full text below.

## 0.21.0

### Minor Changes

- 3d01921: Shepherd reviews in CI as one reviewer, from one workflow: `.github/workflows/shepherd.yml` posts one review per push and sets the `shepherd` check.
  
  - The model reads the checkout and holds no token. The job with the model keys reads code; a second job with no keys resolves threads and sets the check.
  - Shepherd ships as one bundled file with no dependencies, so `bunx` fetches shepherd alone.
  - A finding raised again on untouched code stays in its thread. Change the code under a thread and the thread resolves.
  - The check goes green when the review approves and no thread of shepherd's or a person's stays open. When the review leaves a change to a person, their approval of the head settles it.
  - Line comments open with their grade and a short title. Merge risk says what merging the head could break.
  - The review reads your `AGENTS.md`, `CLAUDE.md`, `REVIEW.md` and `CONTRIBUTING.md` from the default branch and notes where a change departs from them. Lenses in `.shepherd/config.yml` apply in CI with their `gate`.
  - The reviewer's policy lives under `review:` in `.shepherd/config.yml`. `shepherd workflows --upgrade` moves `.shepherd/gate.yml` there and names the workflow files it replaces.
  - `shepherd doctor` checks that CODEOWNERS covers `/.shepherd/` and `/.github/` and that the default branch requires a code owner's review.
  
  Local skills and `shepherd local` work as before.

## 0.20.0

### Minor Changes

- 3cdc3ba: Each finding posts once. Under `fixes.mode: suggest` with no team lenses, the gate's review is the review: the loop runs no second model, posts nothing, and `shepherd ci-review` sets the `shepherd` status from the gate's verdict. Once the gate approves a head, publish resolves the threads that approval answers with the new `shepherd ci-retire`, then sets the status and notifies from the count it takes afterwards. A thread with a person in it stays open. In the agent loop, a finding with an inline thread is one linked line in the summary, and its text lives in the thread.

## 0.19.0

### Minor Changes

- b93f209: Under `fixes.mode: suggest` with no team lenses, the CI loop reviews with the gate's engine through the new `shepherd ci-review`: read, grep and glob over the checkout, no shell, and no OpenCode install. The round follows the gate's final verdict and sets the `shepherd` status: failure for the author on a refusal or escalation, success once the gate's posted approval covers the head, its checks pass and no thread is open. An iteration that ends with no review, status or commit sets the status to error.
  
  `shepherd workflows` fills the incident workflow's `branches:` filter with the default branch, so CI on PR branches starts no incident run. `--upgrade` keeps the filter your team set.

## 0.18.0

### Minor Changes

- 4641125: Workflow version pins now read `${{ vars.SHEPHERD_VERSION || '<version>' }}`. Set the `SHEPHERD_VERSION` repository variable to move every job to a new release without editing workflow files. `workflows --upgrade` and `gate init --upgrade` write pins in this form. `shepherd review` runs from a terminal and exits inside GitHub Actions, where the workflow already drives the loop.

## 0.17.0

### Minor Changes

- f7f513b: The gate prices each review from `pricing:` in `.shepherd/gate.yml`. Each price can record `as_of` and `source`, and `shepherd init` writes a dated list price from models.dev for the model you choose, so the dollar budget works from the first review. Traces carry the price date as `gen_ai.usage.cost.price_as_of` on every `chat` span. Eval runs record tokens and tool calls. Setup names the provider key for the model the gate will use, and shepherd moves to autotel 9.3, autotel-genai 0.17 and autotel-bedrock 4.

## 0.16.0

### Minor Changes

- 3869936: The gate now ships inside shepherd: `shepherd gate <pr>` gives a verdict, and `.shepherd/gate.yml` holds its settings. One `SHEPHERD_MODEL=provider/model` drives the loop and the gate. Each provider reads its own key, and every other setting lives in config.
  
  `shepherd init` sets up a repository in one command: it picks the model from your key, writes the config and workflows, stores the key as an Actions secret, and lists what to commit. `shepherd review <pr>` starts a review and prints the run's URL. `shepherd status <pr>` names the stage and your next step. While a run works, the PR shows a "shepherd is reviewing" note.
  
  Inline findings link from the summary to their threads, and a finding swarm marks as a repeat joins its open thread. `ci-repair` checks out the PR's head and follows `fixes.mode` before it changes anything. The new `branch-review` skill reviews work in progress against the team's standards. The "Customize Shepherd for your team" guide takes one review rule from checklist to gate enforcement.

## 0.15.0

### Minor Changes

- b76034e: A PR body shepherd writes opens by saying an agent wrote it and the author has not reviewed it, and "Changes made during review" names the test behind each line. Swarm flags a whole class of mistake in one finding, and the maintainability lens reads `REVIEW.md`. At the round cap, shepherd asks the author to reconsider the approach. Garden reports rounds to pass and how each rule's threads ended, and proposes an eval case for each incident that got past review. `incident` keeps a security failure on a public repository private.

## 0.14.0

### Minor Changes

- 0591875: Reviewers read a line-numbered diff from `shepherd number`, and findings can anchor on removed lines. `shepherd impact` lists lines that still name a renamed or removed identifier, and `shepherd ci-log` indexes a failed job's log. `ci-repair` merges base conflicts it can settle, triage re-reads each thread before resolving it and counts stamp's inline threads with their issues, and the `shepherd` status waits on a person's requested changes. `interdiff` gives each later round a plain diff of what moved. Adds the `git-archaeology` skill.
- 0252e1f: Later rounds review what moved. `shepherd interdiff` squashes the PR at the last reviewed head and at the new head onto their merge bases and compares them with `git range-diff`, so base merges, rebases and force-pushes leave the focus alone. An `unchanged` result ends the round dry. Each summary records the base tip it reviewed, and `interdiff --since-base` uses it to keep a stacked parent's earlier change out.
  
  Swarm checks coverage before it posts: `shepherd coverage` lists changed ranges no finished lens reached, and the correctness lens takes them. `shepherd impact` hands the router and the correctness lens each changed export's callers and each changed file's tests.
  
  `shepherd inline --diff` posts only findings inside the diff's hunks, so GitHub accepts every review. The summary comment keeps the rest.
  
  Triage applies an all-automated finding the operator gave a 👍.
  
  `shepherd eval export` and `eval import` score another reviewer on the same cases as shepherd.

## 0.13.2

### Patch Changes

- 352adf9: Rounds read more of what models write. A worked example written as text keeps its input, expected and actual result in any order, with any separator, bold labels or synonyms such as `Given` and `Got`, and values keep their quotes and punctuation. A finding without a title takes its body's first sentence, and `line` with `line_end` reads as a range. The replay suite adds a 0.13.1 round and checks titles and worked examples.

## 0.13.1

### Patch Changes

- be44ad6: A one-click suggestion over code now carries code. When a model writes advice as the suggestion, such as "Use `toBe` for an exact match", with or without a full stop, `shepherd inline` keeps the comment and leaves the suggestion out. Text inside strings, template literals, docstrings and comments counts as code, including a string opened above the replaced lines, and suggestions on prose files such as Markdown docs still post.

## 0.13.0

### Minor Changes

- 3b0a531: Inline reviews and summaries now agree line for line, and every suggestion commits cleanly.
  
  - `shepherd summary` and `shepherd inline` place each suggestion once, on the lines it rewrites, at their indentation in spaces or tabs, keeping each line's relative indentation. A suggestion cited past the end of its file is placed by one clear match across the file.
  - Each place gets one inline comment, the most severe finding's, with the other findings on those lines named under it.
  - `evidence` written as one line (`Input: …, Expected: …, Actual: …`) is read as its three parts.
  - When nothing was pushed and no CI job was rerun, a model's `pending` becomes `failure` if the round leaves findings above NIT for the author.
  - A replay test renders real CI rounds the way the publish job does (`fixtures/rounds/`, `src/replay.test.ts`).
  
  Upgrade the workflow with `shepherd workflows --upgrade`.

## 0.12.2

### Patch Changes

- 6030c6a: A field written as `null` in `round.json` reads as absent and takes its default, so a round with `"suggestion": null` renders and posts.
  
  The iterate job checks `round.json` after the model finishes. If the round does not render, the job makes one short follow-up call with the exact errors. Run `shepherd workflows --upgrade` to pick up the new workflow.

## 0.12.1

### Patch Changes

- 928199c: The summary renderer accepts a round that borrows words from swarm's other JSON shapes. It maps `changes_needed`, `approve_with_nits` and `looks_good` onto the round's verdicts, maps lens statuses such as `completed` and `skipped` onto `ok` and `could_not_run`, keeps a lens's `reason` as its take, reads `verified: true` as unverified, and defaults a missing `why` to empty. Unknown values still fail.
  
  In handoff mode, swarm and the workflow prompt have the model check `round.json` with `shepherd summary <round.json> --body > /dev/null` and fix each error before it stops. Run `shepherd workflows --upgrade` to pick up the new prompt.

## 0.12.0

### Minor Changes

- 9428e0c: Swarm's verdict, lens table and inline review follow the findings more closely.
  
  - A confirmed HIGH reads CHANGES NEEDED. A MEDIUM alone still reads APPROVE WITH NITS.
  - A lens's take in the lens table is the worst severity among the findings that name it. When `shepherd fanout` listed a first wave for the head, the router is expected too, and a round without it shows it as `could_not_run`.
  - The inline review's marker carries a fingerprint of its comments, so a new round on the same head posts its own comments. Run `shepherd workflows --upgrade` to pick this up.
  - A thread link that is not a GitHub URL is dropped and the finding kept. The publish job warns and stops when it has nothing to render.

## 0.11.0

### Minor Changes

- 1c15dea: Measure review accuracy, and check more of each round in code.
  
  - `shepherd eval run` reviews frozen cases in fresh clones with any agent command and records each run with its version, skill hash, command, cost and duration. `shepherd eval score` reports recall, precision, false positives, near misses and duplicates per configuration, with development and held-out cases apart, and names the cheapest configuration within noise of the best.
  - Swarm verifies every finding above NIT with a worked example (input, expected, actual), carried in a new `evidence` field. It merges findings that share a root cause and fix, and the correctness lens starts from what the change promises.
  - `shepherd summary` and `shepherd inline` grade a HIGH or CRITICAL without `evidence` as MEDIUM, mark unverified findings, keep the verdict at least as strict as its findings, mark a round with an unfinished lens incomplete, and keep thread links only when they match a review comment's URL on the PR. One-click suggestions land on the lines they rewrite.

## 0.10.0

### Minor Changes

- e32d26a: In CI, swarm hands its round off as `round.json` and the publish job, which runs no model, posts it. Publish renders the inline review with `shepherd inline` and the summary with `shepherd summary`, including the fanout check, so a model can no longer post a hand-written review. Before this, a live run on PR 1 posted bare `HIGH: …` comments with no header, title or prompt, and left the old summary in place.
  
  Publish also checks that the summary on the PR came from this run before skipping its own post. A summary an earlier round left on the same head used to pass for the current one, so the new round was never posted. A check that cannot start (`Startup Error`, `Cannot find module`) is reported as unavailable, not as passing.
  
  **Workflow change:** regenerate `.github/workflows/shepherd.yml` with `shepherd workflows --upgrade`.

## 0.9.0

### Minor Changes

- cd00adc: Swarm renders its inline review and its summary from one round JSON.
  
  - `shepherd inline <round.json>` prints the inline review. Each comment carries the severity tag, a bold title, the input with the actual and expected result, a one-click `suggestion` when the fix replaces exactly its lines, `Verified:`, and a collapsed "Prompt for AI agents". It posts at most 10, most severe first, and anchors line ranges with `start_line`.
  - `shepherd summary` adds a confidence score out of 5 and numbered findings, each titled and linked to its thread. One "Fix with an agent" prompt holds every finding above NIT. A walkthrough holds bullets, a per-file table, the review effort out of 5 and an optional mermaid diagram.
  - `shepherd summary --fanout` (default `$SHEPHERD_FANOUT`) shows each first-wave lens the round never reported as `could_not_run`.
  - A wrong result on an ordinary input in new code grades HIGH. A runtime claim with no input grades MEDIUM at most, and `checks/*` findings keep their grade.
  - Rounds can carry pre-merge checks (title, description, linked issue, scope, tests), documentation links, the read-only commands that checked a finding, and `reintroduces`, a link to the resolved thread whose fix the change undoes.

## 0.8.0

### Minor Changes

- c95c9ff: `shepherd summary <round.json>` renders swarm's summary comment from the round's JSON. You see the verdict heading, then collapsed sections for findings, still open threads, checks, lenses and earlier rounds. The renderer escapes markers, mentions and images in model text. Swarm finds the summary under the CI bot or the account that posts it and carries the round number forward, including in the handoff copy. Triage and swarm read stamp's collapsed review layout.

## 0.7.0

### Minor Changes

- 61e7880: CI setup in one config file, model keys scoped to the model job, and lenses that start together.
  
  - `ci:` in `.shepherd/config.yml` holds every non-secret CI setting (`label`, `aws_region`, `notify_on`, `max_commits`, `push_deny`, `incident_paths`, `audit.plays`, `audit.public`). A repository variable overrides its key. `shepherd ci-settings` resolves them from the default branch in a job that runs no model, and `shepherd config explain` lists each with its source.
  - `.shepherd/config.yml` has a JSON Schema. `shepherd init` links it on the first line, so editors autocomplete and check the file; `shepherd config schema` prints it.
  - `shepherd workflows` takes `--model`, `--label`, `--aws-region` and `--environment`. `--environment` puts only the model job in that GitHub environment, in new workflows and kept ones. `--upgrade` rewrites kept workflows from the current templates and keeps their environment and `workflows:` list.
  - `shepherd init --model` pins `models.loop`. A migrated `lenses.yml` starts review-only.
  - Swarm starts the router, the correctness lens and every custom lens whose `applies_to` matches in one parallel wave. `shepherd fanout` lists that wave, and in CI the workflow writes it before the model starts.
  - `config explain --json` and `fanout` give each lens its directory from the default branch, siblings included, extracted fresh for every run.
  - A `/shepherd` comment or the handoff label starts a run through the gate, which checks the commenter's write access with the permission API and queues the run behind any run on the PR.
  - CI runs OpenCode's built-in agents and small model on the session model, with only the plan's providers enabled.
  - In CI handoff mode, swarm posts its findings. When it has not, `publish` writes the handed-off findings into the bot's swarm summary.
  - `branding:` sets the name, avatar and glyphs on posted comments. `shepherd branding` prints them resolved. Shepherd and triage find stamp's review by its hidden marker.
  - `/swarm --local` and `/shepherd --local` take `--base <ref>`, and the summary names each check that did not run.

## 0.6.0

### Minor Changes

- 1601a5e: - Install Shepherd as a Claude Code plugin with `/plugin install shepherd --marketplace jagreehal/shepherd`, or as a Cursor plugin from `.cursor-plugin/`.
  - Name any installed plugin's skill as a lens with `<plugin>:<skill>`. Lenses also resolve from Cursor's skills directories.
  - The `pstack` lens and pack turn pstack's engineering principles into review rules. `shepherd init` suggests the lens when pstack is installed, and `shepherd doctor` lists skill names that other plugins share with Shepherd.
  - The loop loads its sub-skills by path, so it runs Shepherd's own `swarm`, `triage` and `ci-repair`.
  - Swarm matches a base-merge head by `git patch-id`. ci-repair and triage test the premise behind two earlier fixes before a third, and triage reuses a bot's checked dismissals from the bot's third pass.
  - CI model jobs receive only the provider keys their models use.

## 0.5.0

### Minor Changes

- c2890db: - Lenses for React, Next.js, Node APIs, Go, Rust, Java, .NET, Python and Nx monorepos, plus OWASP ASVS and OWASP LLM lenses. `shepherd stack` detects your stack and `shepherd init --stacks` adds its lenses.
  - Policy files compose: packs and `extends` nest, and each lens takes `gate`, `only` and `disable`.
  - `tiers` name models once, and the `reviewers`, `fixers` and `validators` groups pin a tier to each role. `shepherd ci-models` hands CI the team's ladder, and `SHEPHERD_API_KEY` reaches whichever provider the session model uses.
  - `shepherd workflows --audit` installs a weekly security audit that runs OWASP Secure Agent Playbook plays.
  - The `lens-import` skill turns a skill, style guide or rule set into a lens that stamp can also read.

## 0.4.0

### Minor Changes

- 1deaaf6: - `shepherd workflows` installs the PR loop and incident workflows for GitHub Actions, pinned to your version.
  - The PR loop gives the model a token that reads and comments. A job with no model checks its commits, pushes them to the PR branch as a fast-forward, and refuses changes to protected paths.
  - Handoff mode lets an iteration commit and leave the push to that job.
  - `shepherd notify` tells Slack or any JSON endpoint when a PR needs you, is ready to merge, or the CI iteration stopped. It sends once per change.
  - A documentation site covers setup, configuration, CI and operations.
- b6ed516: The observability lens grows to thirteen rules that ask whether an on-call engineer could debug a change in production from its telemetry: spans on entry points and outbound calls, trace context across services and queues, errors with their cause, trace-linked structured logs, request identifiers and decisions, no sensitive data, counted drops, bounded names, alertable signals, feature signals, stable telemetry names, safe startup and shutdown, and sampling and redaction changes.
- f2239fd: - Swarm, triage, ci-repair and incident read executable-stories runs as evidence, and compare runs of the same scope.
  - `shepherd trace event` and `shepherd trace flush` export each iteration as a `shepherd.iteration` span with a span per stage.
  - `shepherd garden` adds trace measurements from OTLP files, Grafana Tempo or Datadog to its GitHub scores.
  - Triage reads Claude Code Review's severity markers, and the loop waits on its check run.
  - Updated autotel, zod and yaml.

## 0.3.0

### Minor Changes

- 771b7aa: `shepherd garden` lists `escapes`: incidents whose culprit PR stamp approved. The garden skill proposes, for each one, the smallest lint rule, stamp rule or lens rule that flags the culprit diff and passes the fix.

### Patch Changes

- bc47888: The `incident` skill names a culprit only from its probe, looks up stamp's review with one `gh api` call, and writes the `Regressed-by`, `Coverage gap` and `Merge skew` lines exactly as garden reads them. A failed duplicate search is retried before an issue opens.

## 0.2.0

### Minor Changes

- 6476b73: `shepherd lens new <name> --from observability` starts a team lens from a bundled observability pack: spans or logs on outbound calls, errors that keep their cause, structured logs, no secrets or personal data in telemetry, counted drops, bounded labels, and a signal for user-facing changes. The pack is the same file stamp reads as a rule pack.
- de0d139: Review and fix a change before a PR exists with `/shepherd --local` and `/swarm --local`. `shepherd local change` captures unpushed commits, staged and unstaged edits and untracked files; `shepherd local finish` checks a review covered every changed range and writes a receipt for that exact content; `shepherd local status` reports whether the files still match it. `shepherd local demo` builds a repository with planted bugs to try it on.
- 6bc8d55: Choose the models, see where the loop got to, and let shepherd improve itself.
  
  - `ladder:` and `models:` in `.shepherd/lenses.yml` pick the model for each rung, lens, and runner, from any provider your harness reaches. `shepherd models ladder`, `shepherd models pin`, and `lens add --model` write them; `shepherd models` prints what will run.
  - `shepherd opencode-agents` prints one OpenCode agent per rung and pin, so OpenCode 1.x runs each subagent on its own model.
  - Every iteration sets a `shepherd` commit status on the head: `pending` while work remains, `failure` naming what the author needs to do, `success` once stamp approves and nothing is open. The loop stops when only the author can move the PR.
  - Triage names each rule it fixes in a `Shepherd-Fixes` trailer.
  - `shepherd garden <owner/repo>...` scores recent runs from GitHub: reverted fixes, replies in shepherd threads, round caps, loops that stopped short or went quiet, and the lens rules triage fixed on 3+ PRs.
  - The `garden` skill turns those scores into PRs with skill edits and lint rules, and `.github/workflows/garden.yml` runs it weekly with the agent read-only and a separate job opening the PRs.
- a026a64: Swarm runs installed scanners (`gitleaks`, `semgrep`, `osv-scanner`, `actionlint`, `shellcheck`, `hadolint`) on the files they read, keeps findings on changed lines and the lines beside a deletion, and lists suppression comments the PR adds.
- 4e8a2a5: Teams can write their own review lenses and have shepherd fix what they find.
  
  - `shepherd lens new <name> --applies '<glob>'` scaffolds `.shepherd/lenses/<name>/SKILL.md` with `## Review` rules and an optional `## Fix` section (Prefer, Never touch, Escalate), and registers it.
  - `shepherd lens add` and `shepherd lens list` validate each lens: a description, a `## Review` section, unique rule ids. `lens list` exits non-zero on a problem, so CI can run it.
  - Triage fixes a lens's findings by its `## Fix` guidance, defers anything under Escalate, and adds a `Shepherd-Lens: <name>` trailer. A lens can make shepherd stricter, never looser.
  - `/swarm --preview` runs lenses from your working tree, reports which files each one matched, and posts nothing.
  - Personal lenses (`--global`) print locally and never post.
  - Fixers follow `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, and `docs/adr/` from the default branch.
  - A thread left for the author fences its code, so fixes stay clear of the decisions it holds.
  - Each lens reports `ok`, `failed`, or `could_not_run`, with the blob of the `SKILL.md` it ran.
  - The router receives PR text inside a fence and leaves a matched custom lens its concern.
- 29b97f1: Add team policy in `.shepherd/config.yml`. A team sets how far fixes go (`suggest`, `local` or `push`), extends packs pinned to a commit, names its checks and the paths a person decides, and composes recipes. `shepherd init --preset`, `config validate`, `config explain` and `preview` show each setting and its source before you merge.
  
  Add `shepherd doctor` to check a machine and repository, `shepherd acceptance` to confirm an agent kept to its fix mode, the `incident` skill that takes a production error to a fix PR with a reproducing test, and `docs/onboarding.md`.
- de0d139: Ship Matt Pocock's `code-review`, `diagnosing-bugs`, `pr`, `retro` and `writing-for-agents` skills unchanged, with a new `review-spec` lens that checks a change against its linked issue or spec. The simplicity lens adds code-review's smell baseline, ci-repair diagnoses unclear failures with diagnosing-bugs, shepherd writes PR bodies with pr, and garden sorts causes with retro.

### Patch Changes

- 20d05d7: `/shepherd --local` follows the fix mode: under `suggest` it runs one swarm round and reports `reviewed`. An accepted change from the validator goes to a new foreground runner.
- dc5d63f: Triage and swarm weigh everything open on a PR.
  
  - Triage names a custom lens's threads when it classifies them, and judges a finding from the code, the threads and the default branch's rules, never from the PR title, body or repository description.
  - A thread left for the author holds back only the fixes that would carry out its decision; local fixes inside the same code go ahead.
  - Triage resolves a thread only when everything it names is fixed, adds a test that pins any behaviour it changes, and keeps each behaviour change the PR already disclosed.
  - Swarm grades its verdict on its findings plus every open thread from any reviewer, and a current gate refusal.
  - A diff over ~400 lines always gets a `correctness` delegation.
  - A finding whose fix would keep a problem an open thread names says so and names the thread.
  - Resolved Shepherd threads show `✅ Resolved at <sha>`, "still open" entries link to their threads, and HIGH and CRITICAL comments carry the verifier's evidence.
  - The "Changes made during review" section drops or corrects any line a later commit undid.
