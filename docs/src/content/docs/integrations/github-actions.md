---
title: "Set up the review in GitHub Actions"
description: "Install the Shepherd workflow, store the model key, require the shepherd status, verify the first review, and see what the review reads, posts and can access."
---

Shepherd reviews each pull request in your repository with GitHub Actions. The review runs on your own runners with the job's `github.token` and a model key you store as a secret, so you don't need a GitHub App or a personal access token. An optional GitHub App can [sign the status](#sign-the-status-with-a-github-app).

After setup, Shepherd reviews each push and sets the `shepherd` status. To read and respond to those reviews, send your developers [Read and respond to a review](/shepherd/guides/pull-requests/).

## What you need

Make sure you have this access, or someone who does:

| Access | Needed for |
| --- | --- |
| Admin on the repository | Creating the environment that holds the model key, and setting the branch rule |
| Bun and an authenticated GitHub CLI (`gh`) | Running `shepherd init` from a clone of the repository |
| A model key: `OPENCODE_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, or Bedrock credentials | The review itself. [Environment and credentials](/shepherd/reference/environment/) lists each provider |

## Set up the review

**1. Write the workflow and policy**

From a clone of the repository, with the model key in your environment, run:

```bash
bunx @jagreehal/shepherd init
```

`init` picks the model from your key, writes `shepherd.yml` and `shepherd-trigger.yml` in `.github/workflows/`, and `.shepherd/config.yml`. It then creates a GitHub environment named `shepherd` that only the default branch can use, and stores the key there. To choose the model yourself, add `--model provider/model`.

On a private repository, GitHub needs a paid plan to limit an environment to a branch. Without one, `init` doesn't store the key, because any branch's workflow could read it. If you trust everyone who can push, run `shepherd init --allow-repository-secrets` to store it as a repository secret.

For an environment of another name, or a model on Bedrock, use `workflows` instead, and add the key as a secret yourself under the provider's own name:

```bash
bunx @jagreehal/shepherd workflows --model bedrock:minimax.minimax-m2.5 --aws-region eu-west-1 --environment ai-review
```

`workflows` takes these options:

- **`--model`**: writes the model to `.shepherd/config.yml` as `models.loop`, so you review and version it with the rest of the policy, and Shepherd reads it from the default branch. The `SHEPHERD_MODEL` variable overrides it, and `model:` under `review:` overrides `models.loop`. To try a model without a pull request, set the variable.
- **`--environment <name>`**: runs the review job in that GitHub environment instead of `shepherd`. Under **Deployment branches and tags**, choose **Selected branches and tags** and add only the default branch: **Protected branches only** lets every protected branch in. Store the model keys there, not as repository secrets.
- **`--anthropic-oidc`**: runs Claude [without a stored key](#run-claude-without-a-stored-key).
- **`--vertex-oidc`**: runs [Claude on Google Vertex AI](#run-claude-on-google-vertex-ai), without a stored key.
- **`--status-app`**: has a GitHub App [sign the status](#sign-the-status-with-a-github-app).
- **`--ci-fix`**: adds the workflow that [fixes findings from a comment](#fix-findings-from-a-comment).
- **`--aws-region`**: sets the Bedrock region.

Both commands keep files that already exist. To regenerate the workflow, run `shepherd workflows --upgrade`: it rewrites both workflow files from the current templates, keeps the environment, OIDC, region and GitHub App choices, and pins `SHEPHERD_VERSION` to the CLI's version.

**2. Merge the files**

Commit the two workflow files and `.shepherd/config.yml`, and merge them into the default branch. The review and its policy run from there, never from a pull request, so this setup pull request gets a warning instead of a review.

**3. Guard the setup**

Protect the files Shepherd trusts:

- **CODEOWNERS**: add entries for `/.github/` and `/.shepherd/`, and turn on **Require review from Code Owners**. `shepherd init` suggests the entries.
- **Required status**: add `shepherd` to the default branch's required status checks. A pull request then can't merge while its review is running, refused, waiting on a person, or behind a push Shepherd hasn't reviewed.
- **Approval setting**: keep **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** turned off, so the job's token can't approve.

**4. Check the setup**

Run:

```bash
shepherd doctor
```

Fix each line marked `fail`. `doctor` checks that the review runs from the default branch, that only that branch can use the key's environment, that the key isn't also a repository secret, and that CODEOWNERS covers both directories.

**5. Verify with a test pull request**

Open a pull request that isn't a draft, or comment `/review` on an open one. Within a few minutes, the `shepherd` workflow run posts one review and sets the `shepherd` status on the pull request's head. The run's `gate-evidence-<pr>` artifact holds the review's evidence as JSON.

If no review appears, see [A review didn't run](/shepherd/operations/troubleshooting/#a-review-didnt-run).

### Run Claude without a stored key

With an `anthropic/` model, the review can exchange its GitHub identity for a short-lived Anthropic token, through [workload identity federation](https://platform.claude.com/docs/en/manage-claude/wif-providers/github-actions), so you store no API key:

1. In the Claude Console, open [Workload identity](https://platform.claude.com/keys/workload-identity) and connect GitHub Actions. Match the subject `repo:<owner>/<repo>:environment:shepherd`, with your own environment's name if you chose one, and the audience `https://api.anthropic.com`.
2. Set the `ANTHROPIC_FEDERATION_RULE_ID` and `ANTHROPIC_ORGANIZATION_ID` variables on the `shepherd` environment. If the rule covers more than one workspace, set `ANTHROPIC_WORKSPACE_ID` too.
3. Run `shepherd workflows --upgrade --anthropic-oidc`, and merge the change.
4. Delete the `ANTHROPIC_API_KEY` secret. While it's set, the review uses it instead.

### Run Claude on Google Vertex AI

With a `vertex/` model, the review signs in to Google Cloud with its GitHub identity, so you store no key:

1. Enable the Claude model in your Google Cloud project, and [connect GitHub Actions through workload identity federation](https://github.com/google-github-actions/auth#setup). Limit the provider to the subject `repo:<owner>/<repo>:environment:shepherd`, with your own environment's name if you chose one, and grant its identity the **Vertex AI User** role.
2. On the `shepherd` environment, set the `GCP_WORKLOAD_IDENTITY_PROVIDER` variable to the provider's full name. If the provider acts as a service account, set `GCP_SERVICE_ACCOUNT` too.
3. Name the model and the project in `.shepherd/config.yml`. `vertex_region` is `global` unless you set it:

   ```yaml
   review:
     model: vertex/claude-opus-5@default
     provider:
       vertex_project: my-project
       vertex_region: europe-west1
   ```

4. Run `shepherd workflows --upgrade --vertex-oidc`, and merge the change.

Shepherd runs only Claude models on Vertex AI. On your machine, `gcloud auth application-default login` signs you in, and `ANTHROPIC_VERTEX_PROJECT_ID` and `CLOUD_ML_REGION` override the project and region.

## What runs

```mermaid
flowchart TD
    E[Push or base retarget] --> T[shepherd-trigger: no keys]
    T --> R[review job on the default branch: model keys, contents read]
    Q["/review comment"] --> R
    R --> M[Model reads the checkout: read, grep, glob]
    M --> W[Shepherd posts one review]
    W --> S[settle job: no keys, contents write]
    S --> C[Shepherd resolves settled threads and sets the shepherd status]
```

GitHub starts the workflow on these events:

- **A pull request event**: opened, pushed, reopened, marked ready for review, and an edit that retargets the base branch. `shepherd-trigger.yml` runs on these and starts `shepherd.yml`.
- **A `/review` or `/gate` comment**: from someone who can push. Shepherd asks GitHub's permission API, so access through a team counts, and it ignores anyone else's comment.

A newer run on the same pull request cancels the one in flight.

Shepherd skips drafts and, if `review.label` is set, pull requests without that label, and resets the `shepherd` status to say why. Shepherd reads its policy from the default branch, so a pull request can't change the rules Shepherd reviews it against.

GitHub runs `shepherd-trigger.yml` as the pull request has it, so that file holds no key and only starts `shepherd.yml` with the pull request's number. `shepherd.yml` always runs from the default branch. A pull request that edits either file can't change how Shepherd reviews it.

## What the model can do

The model reads the checkout through read, grep and glob tools. It runs no shell, never executes the pull request's code, and holds no token. Shepherd's own process makes each GitHub write after the model returns.

Shepherd splits the work across two jobs, so the job that holds the model keys can't change code:

| Job | Permissions | What it does |
| --- | --- | --- |
| `review` | `contents: read`, `pull-requests: write`, `statuses: write`, and reads of `issues`, `actions` and `checks` | Holds the model keys. Posts the review and sets the status to `pending` |
| `settle` | `contents: write`, `pull-requests: write`, `statuses: write` | Holds no keys and no checkout, and installs nothing: it uses only the `gh` on the runner. Reads each thread again, resolves the threads the review settled, then sets the final status |

GitHub requires `contents: write` to resolve a review thread, so Shepherd gives that permission to `settle` alone. The `review` job checks out the default branch, and Shepherd fetches the pull request's code into a separate directory to read it, so no configuration file in the pull request runs. The checkout persists no credentials, and the workflow pins `oven-sh/setup-bun` to a commit.

The `review` job can still set the `shepherd` status, so you trust the package it runs. Shepherd publishes as one bundled file with no dependencies: `bunx` fetches Shepherd and nothing else, at the version `SHEPHERD_VERSION` pins.

### Where the model key is safe

Anyone who can push can add a workflow to a branch, or set a repository variable. These keep the model key from both:

- **Environment**: only the default branch can use the environment that holds the key, so a workflow on another branch gets nothing.
- **Endpoints**: Shepherd reads the addresses it sends keys to from `.shepherd/config.yml` on the default branch: `provider.base_url`, `provider.anthropic_base_url`, `provider.vertex_project`, `provider.vertex_region` and `telemetry.endpoint`, under `review:`. The workflow ignores variables for them.

## What it reads

Beside the code, the review reads the pull request as a person sees it on GitHub:

- **CI results**: each check on the head, and the log around the last error for up to three failed Actions jobs. A failure is a lead: the review raises it only when it traces it to the change. It doesn't wait for a check that is still running.
- **Descriptions and comments**: without the text GitHub doesn't show, which could carry instructions nobody sees: HTML comments, invisible characters, image alt text, link titles and HTML attributes. A comment someone hid on GitHub shows only that it was hidden, and why.
- **Comments you leave out**: list noisy logins in `ignore_comments_from` under `review:`, such as `renovate[bot]`, or `*[bot]` for every bot. The review doesn't read what they say. A review that requests changes, and any open thread, still counts.

The review reads the pull request's diff, the checkout, and your house rules from the default branch: `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `CONTRIBUTING.md` and `CODING_STANDARDS.md`.

Shepherd picks the files for each changed file this way:

- **Nearest wins**: each changed file brings the house rules at the root and in each directory above it. `ui/REVIEW.md` adds rules for `ui/` and wins where it disagrees with the root.
- **Linked files**: Shepherd also reads a Markdown file inside the repository that one of them links to.
- **Edited rules**: Shepherd reviews a pull request that edits a house rule against the old version.
- **Pointers**: Shepherd reads a file that only points at another, such as `CLAUDE.md` as a symlink to `AGENTS.md`, once.

Shepherd handles a breach by the file it comes from:

- **`REVIEW.md` breach**: a breach of a rule from a `REVIEW.md` above the changed file, or from a file or skill the root one includes, gets a line comment quoting the rule, on an approval too, so triage can fix it. Until someone fixes it, the open thread holds the `shepherd` check. On a stacked pull request, Shepherd reviews the change over the pull request it's stacked on, which GitHub can't anchor a line comment to, so Shepherd lists those breaches in the review only.
- **Other house rules**: a breach gets a note.

### Change what blocks with `REVIEW.md`

Where `REVIEW.md` and Shepherd's own guidance disagree on a matter of judgement, `REVIEW.md` wins. It can say what blocks a merge, what is minor, what to leave out, and when a person decides:

```markdown
# Review rules

- `scripts/` holds one-off tools. Don't block on empty input or a missing file there.
- A new API route without an integration test blocks the merge.
- A person decides every change to `legal/`.
- Report at most five notes.
```

- **In CI and on your machine**: the review in GitHub Actions, `shepherd local review` and `/swarm` all follow these rules.
- **Shown in the review**: a finding your rule stops from blocking appears under **Not blocking, by `REVIEW.md`**, with the rule quoted. Shepherd checks that the quote is in your file and that the file applies there. If not, the finding blocks and a person decides.
- **Read narrowly**: a rule covers only the findings and paths it names. "Don't nitpick tests" doesn't excuse a test that can't fail, and a cap on notes never hides a blocking issue.
- **Set in `.shepherd/config.yml` instead**: size limits, denied paths, lenses, budget, and who can accept an escalation.
- **Always on**: the checks for committed credentials and newly skipped tests.
- **Loosening it**: a pull request that relaxes `REVIEW.md` goes to a person. Shepherd reads the file from the default branch, so a pull request never changes its own review.

The other house rules never change the verdict: a breach of `AGENTS.md` gets a note. For a rule that must always be checked, write a lens under `.shepherd/`, where its `gate` decides whether a breach refuses or escalates.

### `REVIEW.md`, as Claude Code Review reads it

Shepherd reads `REVIEW.md` the way [Claude Code Review](https://code.claude.com/docs/en/code-review-customize) does, so one file steers both. `AGENTS.md` and `.agents/skills/` work too, for teams whose agents aren't Claude.

- **Includes**: a line in the root `REVIEW.md` holding only `@review-security.md` puts that file, saved beside `REVIEW.md`, in place of the line. `@.claude/skills/<folder>/SKILL.md` or `@.agents/skills/<folder>/SKILL.md` puts in a skill's body, without its frontmatter. A line that would inject a command's output (`` !`cmd` ``) says Shepherd didn't run it.
- **One level, from the root**: includes go one level deep and only from the root file.
- **Lines that stay as text**: an `@` line in a fenced or indented code block, an HTML comment, or a `<pre>`, `<script>`, `<style>` or `<textarea>` block stays as text. So does a line with a space or a subdirectory path, or one naming no file. A tag opens a block at the start of a line, so you can name `<pre>` in a sentence. A fence closes only on a bare run of its own character at least as long as the opening one.
- **Counts**: at most eight included files and eight skill lines. A repeated line counts again.
- **Skill files**: at most 30,000 bytes each, committed as a regular file, not a symlink.
- **Size**: `REVIEW.md` and its includes stay under 150,000 bytes together. Shepherd skips an include that would reach the limit whole, and skips a root `REVIEW.md` that reaches it alone entirely. Subdirectory `REVIEW.md` files share their own 150,000 bytes.
- **Links**: at most 64 Markdown links across `REVIEW.md` and its includes, past which Shepherd skips the whole root `REVIEW.md`. Links to `http`, `https`, `mailto` and `#` don't count, and neither do links in code, comments, `<pre>` blocks or skills.
- **Skipped subdirectories**: a `REVIEW.md` in or below a directory named `test`, `tests`, `__tests__`, `testdata`, `fixtures`, `__fixtures__`, `golden`, `corpus`, `snapshots`, `__snapshots__`, `example`, `examples`, `sample`, `samples`, `demo`, `demos`, `generated`, `vendor`, `third_party`, `third-party`, `thirdparty`, `node_modules`, `bower_components`, `external`, `extern`, `deps`, `godeps`, `pods`, `carthage`, `site-packages` or `contrib` doesn't apply. The name matches as a whole, in any case.
- **What a skill may change**: an included skill adds rules. Its text never skips a path, caps findings or lowers a severity.
- **What Shepherd lists**: the review lists anything a limit left out under **House rules not fully applied**, along with any house rule other than `REVIEW.md` that doesn't fit the 48,000 characters those files share. Shepherd leaves such a file out whole. To raise the limit, set `house_rules_chars` under `review:`, or move rules into a `REVIEW.md` in the same directory, which has its own limit. The limits above alone bound `REVIEW.md` files.
- **Where Shepherd reads it from**: always the default branch, whatever the pull request's base and its branch protection. Shepherd reviews a pull request that edits `REVIEW.md`, a file it includes, or the file it's a symlink to against the old version, and flags it. Unlike Code Review, Shepherd also reads the Markdown files a house rule links to.

### Merge risk

Merge risk says what merging the head as it stands could break: high for data loss, a security hole, a wrong charge or broken callers, medium for a contained bug or a risk the review couldn't verify. A refusal or an escalation reads at least medium.

## What it posts

Shepherd posts one review per push, always as a COMMENT. A person approves the pull request on GitHub.

- **The heading**: carries the verdict, `✅ shepherd: APPROVED`, `❌ shepherd: REFUSED` or `🙋 shepherd: ESCALATE`, then what changed.
- **Inline comments**: one per finding, opening with `❌ **Blocks approval** · **<short title>**` or `🙋 **Needs a person**`. The comment sits on its line, so it doesn't repeat the file and line. It ends with [a brief](/shepherd/guides/pull-requests/#inline-comments) for whoever fixes it.

Shepherd reviews each head from scratch, and keeps threads steady across pushes:

- **Fixed findings**: the review reads each open Shepherd finding again and resolves its thread when the code shows every concern in it is gone. With a second reviewer, both must agree.
- **Findings still open**: the thread stays if any part of the concern remains, or if the review can't tell. Moving or reformatting the code doesn't resolve it. Shepherd posts nothing new for the same finding.
- **The same commit reviewed again**: a `/review` with no new push never resolves a thread raised on that commit.
- **Threads with a person in them**: Shepherd leaves them open. Open Shepherd threads hold an approval back.

## The `shepherd` status

A branch rule can require the status. Shepherd sets one of these states:

| State | What it means |
| --- | --- |
| `pending` | The review is running, or `not reviewed: …` for a draft or a pull request without the trigger label |
| `success` | `approved; no open thread`, or `approved by <person>` after an escalation |
| `failure` | `changes needed: …`, `a person decides: …`, or `approved; N open thread(s) to resolve` |
| `error` | The review didn't finish. Comment `/review` to run it again |

The job fails only if the review didn't finish. A refusal or an escalation is a `failure` status on a green job.

A person settles an escalation (`a person decides: …`). Once someone who can push approves the head the review read, the `settle` job sets the status to `success`, `approved by <person>`. `settle` runs after each review and on each person's review, and reads the pull request as it is now:

- **Approval during the review**: an approval given while the review was still running counts.
- **Latest decision**: each person's latest review counts, so a dismissal takes the approval back.
- **Open threads**: a thread of Shepherd's or a person's still open keeps the status `failure` until someone resolves it and approves again.
- **Forks**: GitHub gives the review event on a fork pull request a read-only token, so an approval can't set the status by itself. After approving, run `gh workflow run shepherd.yml -f pr=<number> -f event=pull_request_review`.

An approval can't settle a refusal. The author changes the code.

If you're the only person who can push, set `review.author_can_accept: true` so you can [settle your own escalations](/shepherd/guides/pull-requests/#when-you-work-alone) with `/approve`.

## Sign the status with a GitHub App

Any workflow in the repository can set a commit status, so someone who can push could set `shepherd` to `success` themselves. To rule that out, have a GitHub App set it, and accept it from that App only:

1. [Create a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) with one repository permission, **Commit statuses: Read and write**, and no webhook. Install it on the repository.
2. Set its client ID as the `SHEPHERD_APP_CLIENT_ID` variable and its private key as the `SHEPHERD_APP_PRIVATE_KEY` secret, both in the `shepherd` environment.
3. Run `shepherd workflows --upgrade --status-app`, and merge the change.
4. Comment `/review` on an open pull request, so the App sets its first status.
5. In the default branch's rule, choose your App as the expected source of the `shepherd` check.

`shepherd doctor` warns if the branch rule still accepts the status from any source. Later upgrades keep the App.

## Fix findings from a comment

With the fix workflow installed, someone who can push comments `/fix` on a pull request, and Shepherd fixes its own open findings there, and the CI jobs that failed, in one commit. On an issue, `/fix` [makes the change the issue asks for](#make-the-change-an-issue-asks-for). It never starts by itself. [Follow a pull request from review to merge](/shepherd/guides/worked-example/) shows a real one.

To set it up:

1. Use the GitHub App from [Sign the status](#sign-the-status-with-a-github-app), or create one the same way, and give it **Contents: Read and write**. Accept the new permission on the installation. Commits the App makes start your CI; commits made with the job's own token don't.
2. Set `fixes.mode: push` in `.shepherd/config.yml`.
3. Run `shepherd workflows --ci-fix`, and merge the change.

Each `/fix` runs two jobs:

| Job | Holds | What it does |
| --- | --- | --- |
| `fix` | The model keys, and read access | The model edits a throwaway checkout through Shepherd's own tools. It runs no shell, no tests and no pull request code. The result is a patch |
| `push` | The App's token | Runs no model. Checks the patch, commits it, and comments with what was fixed and what was left |

Your CI then tests the commit, and Shepherd reviews it. Nothing has run on the fix before that point.

**A person reads every fix.** Shepherd never approves code it wrote: a pull request with a `/fix` commit escalates until someone who can push approves a head that includes it. If you work alone, `review.author_can_accept` lets you [accept it yourself](/shepherd/guides/pull-requests/#when-you-work-alone).

Shepherd leaves these to you:

- **Threads a person wrote in**, and the files those threads are on. Shepherd reads the threads again before it commits, so a reply posted while the fix runs stops the push.
- **Files under `escalate.paths`.**
- **Risky changes**: files in a sensitive area, such as authentication, billing, migrations or a public API, and any other area under `scrutiny` or `deny` in your review policy. A second run then reads the finished patch. If it changes how something like data deletion or concurrency behaves, or the run can't tell, Shepherd pushes nothing and describes the fix in its comment. Where `backends` names a second model with an API key, that model does the check.
- **Files that decide what runs or how it's reviewed**: workflows, `.shepherd/`, CODEOWNERS, hooks, agent and editor settings, package manifests and lockfiles.
- **Forks**, and a branch someone pushed to while the fix ran. Comment `/fix` again for the new head.

### Failed CI jobs

`/fix` reads the log around the last error for up to three failed GitHub Actions jobs on the pull request's head. It changes code only when it traces the failure to the pull request, and never edits a test only to make a job pass. Before it changes any file, it reads the house rules nearest that file. A flaky job, a runner failure or a log that names no cause is left to you, with what the log shows. Wait for CI to finish first: `/fix` doesn't wait for a job that is still running.

### Make the change an issue asks for

Comment `/fix` on an issue, with anything you want to add after it:

```text
/fix keep the old flag working
```

Shepherd reads the issue's title and description and your comment, but not the other comments. It pushes one commit to a new `shepherd/issue-<number>-<run>` branch and replies with a link that opens the pull request. You open it, because the review refuses a pull request that a bot opened. Your CI and the review then run as on any other, and someone who can push has to approve it.

The limits above apply. Shepherd pushes nothing when the request is unclear or risky, or when it needs a file it can't change, and says why. It can't run your tests or install a package, so keep to small, well-described changes.

## Who owns Shepherd's setup

Shepherd always escalates an edit to `.shepherd/config.yml` under `gate_policy`, so a person decides it. You guard the workflows: `shepherd init` suggests CODEOWNERS entries for `/.shepherd/` and `/.github/`, and `shepherd doctor` reports a missing entry, or **Require review from Code Owners** turned off.

## Move from the older workflows

Run `shepherd workflows --upgrade`, or `shepherd gate init --upgrade`. It rewrites `shepherd.yml`, adds `shepherd-trigger.yml`, moves `.shepherd/gate.yml` under `review:` in `.shepherd/config.yml`, and deletes the old file once the new one reads back. It then prints which older workflow files to delete: `shepherd-gate.yml`, `shepherd-gate-edited.yml`, `shepherd-gate-actions.yml`, `shepherd-incident.yml` and `shepherd-audit.yml`. Delete them, and the `SHEPHERD_TOKEN` secret if you set one.

## Related resources

- [Read and respond to a review](/shepherd/guides/pull-requests/): what developers see on a pull request, and the comment commands
- [Customize Shepherd for your team](/shepherd/start/customize/): lenses, `deny` categories and `escalate.paths`
- [Review costs](/shepherd/operations/costs/): what drives the cost of a review, and the guard limits
- [Troubleshoot a review or repair](/shepherd/operations/troubleshooting/): a review that didn't start or didn't finish
