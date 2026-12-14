// The commands a review calls while it runs: tracing, diffs, summaries, inline comments and the PR's status.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { branding, ciSettings, defaultBranchReader, ghFetch, loadPolicy, preview } from "../config.ts";
import { commentableLines, type OpenThread, renderReview, renderSummary, reviewedTips, roundCoverage, swarmThreads } from "../summary.ts";
import { fileLedger, LEDGER_CONTEXT, notify, notifyOn, STATES, statusLedger } from "../notify.ts";
import { captureChange, changedRanges } from "../local.ts";
import { analyzeLog } from "../cilog.ts";
import { numberDiff } from "../diff.ts";
import { formatLeads, leadsAt } from "../leads.ts";
import { prInterdiff, prStack } from "../stack.ts";
import { flush, recordEvent, traceFile } from "../trace.ts";
import { issueComments, latestVerdict, listReviews, reviewThreads as prThreads } from "../../gate/src/github.ts";
import { type PrFacts, prStatus } from "../status.ts";
import { DEFAULT_LOOK, showWorkingNote, WORKING_IMAGE } from "../working.ts";
import { opencodeModel } from "../lens.ts";
import { opts, positionals, repoRoot, orExit } from "../cli-context.ts";
import { policy, lensDir } from "./shared.ts";

/** `shepherd trace`, `model-id`, `stack`, `coverage`, `reviewed`, `impact`, `number`, `ci-log`, `interdiff`, `notify`, `working`, `status`, `review`, `branding`, `summary`, `inline`, `fanout`: false for any other command. */
export async function runReview(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, sub, skillRef, ...rest] = positionals;

  if (command === "trace" && (sub === "event" || sub === "flush")) {
    const pr = Number(opts.pr);

    const count = (flag: string, v: string | undefined) =>
      v === undefined
        ? undefined
        : orExit(() => {
            if (!/^\d+$/.test(v)) throw new Error(`trace needs --${flag} as a whole number`);

            return Number(v);
          });

    if (!Number.isInteger(pr) || pr <= 0) orExit(() => {
      throw new Error("trace needs --pr <number>");
    });

    if (sub === "event") {
      orExit(() => recordEvent(traceFile(repoRoot, pr), { stage: skillRef ?? "", phase: rest[0] ?? "", round: count("round", opts.round), outcome: opts.outcome, retries: count("retries", opts.retries), head_sha: opts.head }));
    } else {
      if (!opts.repo || !opts.head || !opts.outcome) orExit(() => {
        throw new Error("trace flush needs --repo, --head and --outcome");
      });

      const result = await flush(traceFile(repoRoot, pr), { repo: opts.repo ?? "", pr, headSha: opts.head ?? "", baseSha: opts.base, outcome: opts.outcome ?? "", ciRun: count("ci-run", opts["ci-run"]), ciAttempt: count("ci-attempt", opts["ci-attempt"]), links: opts.related ?? [] });

      console.log(JSON.stringify(result, null, 2));
    }
  } else if (command === "model-id" && sub) {
    // A model id as OpenCode spells it, so gate's provider:model spelling works in a local OpenCode run too.
    console.log(opencodeModel(sub));
  } else if (command === "stack" && sub) {
    // Which diff to review: the delta over an open stacked parent, or nothing at all when the base is wrong.
    console.log(JSON.stringify(orExit(() => prStack(Number(sub), repoRoot)), null, 2));
  } else if (command === "coverage" && sub && opts.diff) {
    // Before a round posts: did every changed range of the PR's diff reach a lens that finished? Non-zero when not.
    const result = orExit(() => roundCoverage(JSON.parse(readFileSync(sub, "utf8")), readFileSync(opts.diff!, "utf8")));

    console.log(JSON.stringify(result, null, 2));

    if (!result.complete) process.exitCode = 1;
  } else if (command === "reviewed" && sub) {
    // The head and base tip the previous round reviewed, from its summary comment: the next round's since_sha and --since-base.
    console.log(JSON.stringify(reviewedTips(readFileSync(sub, "utf8"))));
  } else if (command === "impact" && sub) {
    // Where the change may reach beyond its diff: changed exports, the files naming them, each changed source's tests.
    const patch = readFileSync(sub, "utf8");
    const changed = [...new Set(changedRanges(patch).map((r) => r.file))];
    const leads = leadsAt(repoRoot, patch, changed) ?? { symbols: [], sources: [], references: [] };

    console.log(JSON.stringify({ ...leads, lines: formatLeads(leads, (n) => n.replace(/[\n\r\t]+/g, " ")) }, null, 2));
  } else if (command === "number" && sub) {
    console.log(numberDiff(readFileSync(sub, "utf8")));
  } else if (command === "ci-log" && sub) {
    console.log(JSON.stringify(analyzeLog(readFileSync(sub, "utf8")), null, 2));
  } else if (command === "interdiff" && sub && skillRef) {
    // A later round's focus: the PR's own change since the head swarm last reviewed, without the base's commits.
    console.log(JSON.stringify(orExit(() => prInterdiff(sub, opts.head ?? "HEAD", skillRef, repoRoot, opts["since-base"])), null, 2));
  } else if (command === "notify") {
    const pr = Number(opts.pr);
    const state = STATES.find((s) => s === opts.state);

    if (!Number.isInteger(pr) || pr <= 0 || !opts.repo || !opts.head || !state || !opts.file) orExit(() => {
      throw new Error("notify needs --pr, --repo, --head, --state success|failure|pending|error and --file");
    });

    // The description comes from a file: it can quote PR-authored text, which must never reach a shell.
    const description = orExit(() => readFileSync(opts.file ?? "", "utf8")).trim().slice(0, 300);
    const url = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${opts.repo}/pull/${pr}`;
    const event = { event: "shepherd.state" as const, repo: opts.repo ?? "", pr, url, head_sha: opts.head ?? "", state: state ?? "pending", description };

    // The variable, then ci.notify_on from the default branch, then the default: the same resolver CI uses.
    const on = (() => {
      try {
        return ciSettings(loadPolicy(defaultBranchReader(repoRoot), ghFetch, null), process.env).notify_on.value;
      } catch {
        return process.env.SHEPHERD_NOTIFY_ON; // no default branch to read (a bare checkout): the variable alone
      }
    })();

    console.log(`notify: ${await notify(process.env.SHEPHERD_NOTIFY_WEBHOOK, event, notifyOn(on), [fileLedger(repoRoot, pr), statusLedger(opts.repo ?? "", opts.head ?? "", repoRoot)])}`);
  } else if (command === "working" && opts.pr && opts.repo) {
    // This run's "shepherd is reviewing" note, posted or refreshed; the caller deletes it when the run ends.
    // The default branch's branding, as every other comment uses; the defaults when it cannot be read.
    const look = (() => {
      try {
        const b = branding(loadPolicy(defaultBranchReader(repoRoot), ghFetch, null));

        return b.name === "Shepherd" && !b.avatarUrl ? DEFAULT_LOOK : { name: b.name, header: b.headers.swarm, image: b.avatarUrl || WORKING_IMAGE };
      } catch {
        return DEFAULT_LOOK;
      }
    })();

    const id = process.env.GITHUB_RUN_ID ?? "";
    const run = { id, url: `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${opts.repo}/actions/runs/${id}` };

    try {
      console.log(showWorkingNote(issueComments(opts.repo, Number(opts.pr), repoRoot), run, opts.head ?? "", look, "github-actions[bot]"));
    } catch (e) {
      console.error(`could not post the note: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    }
  } else if (command === "status" && sub) {
    const s = prStatus(orExit(() => prFacts(Number(sub))));

    for (const line of s.lines) console.log(line);
    console.log(`\nstage     ${s.stage}\nnext      ${s.next}`);
  } else if (command === "review" && sub) {
    // The review runs in GitHub Actions, not here: a `/review` comment starts it, as one typed on the PR would.
    if (process.env.GITHUB_ACTIONS === "true") orExit(() => { throw new Error("shepherd review starts a review from a terminal; inside GitHub Actions the workflow already runs it"); });

    const since = new Date(Date.now() - 5_000).toISOString();
    const posted = spawnSync("gh", ["pr", "comment", sub, "--body", "/review"], { cwd: repoRoot, encoding: "utf8" });

    if (posted.status !== 0) orExit(() => { throw new Error(`could not comment on PR ${sub}: ${posted.stderr.trim()}`); });
    console.error(`commented /review on PR #${sub}; the review runs in GitHub Actions. Follow it with: shepherd status ${sub}`);
    // The comment starts the review's own run: the newest comment-started run since the comment is the one to follow.
    const Runs = z.array(z.object({ url: z.string(), createdAt: z.string(), event: z.string() }));
    let url = "";

    for (let i = 0; i < 20 && !url; i++) {
      Bun.sleepSync(3_000);
      const r = spawnSync("gh", ["run", "list", "--workflow", "shepherd.yml", "--event", "issue_comment", "--limit", "10", "--json", "url,createdAt,event"], { cwd: repoRoot, encoding: "utf8" });

      url = (r.status === 0 ? Runs.parse(JSON.parse(r.stdout)).find((x) => x.createdAt >= since)?.url : undefined) ?? "";
    }

    // Only the URL on stdout, so a script can open or pass it on.
    if (url) console.log(url);
    else console.error("no run for this PR yet: see the repository's Actions tab");
  } else if (command === "branding") {
    // From the default branch, like the rest of the policy: a PR cannot restyle how its own review is posted.
    console.log(JSON.stringify(branding(policy(opts["working-tree"])), null, 2));
  } else if (command === "summary" && sub) {
    // Swarm's summary comment, rendered from the round's JSON.
    const input = orExit(() => JSON.parse(readFileSync(sub, "utf8")));
    const b = branding(policy(opts["working-tree"]));
    const previous = opts.previous ? readFileSync(opts.previous, "utf8") : undefined;
    const fanoutFile = opts.fanout ?? process.env.SHEPHERD_FANOUT;

    if (opts.fanout && !existsSync(opts.fanout)) {
      console.error(`--fanout: no file at ${opts.fanout}`);
      process.exit(1);
    }

    const fanout = fanoutFile && existsSync(fanoutFile) ? orExit(() => JSON.parse(readFileSync(fanoutFile, "utf8"))) : undefined;

    // Read from the reviewed checkout, as inline does, so both place each suggestion on the same lines.
    const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null);

    process.stdout.write(orExit(() => renderSummary(input, b.emoji, opts.body ? null : b.headers.swarm, previous, fanout, reviewThreads(), read, openThreads())));
  } else if (command === "inline" && sub) {
    // Swarm's inline review, rendered from the same round JSON: the payload for POST /pulls/<n>/reviews.
    const input = orExit(() => JSON.parse(readFileSync(sub, "utf8")));
    const b = branding(policy(opts["working-tree"]));

    // The checkout is the reviewed head: suggestions are placed against its files, read from the working directory.
    const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : null);

    // With --diff, a finding off the diff's hunks stays out of the review, which GitHub would reject whole.
    const diff = opts.diff ? readFileSync(opts.diff, "utf8") : undefined;
    const [commentable, removable] = diff === undefined ? [] : [commentableLines(diff), commentableLines(diff, "LEFT")];

    console.log(JSON.stringify(orExit(() => renderReview(input, b.emoji, b.headers.swarm, read, reviewThreads(), commentable, removable, openThreads())), null, 2));
  } else if (command === "fanout") {
    // Swarm's first wave, dispatched in one message beside the router: correctness on the whole diff and every custom
    // lens whose applies_to matches a changed file, with its directory. The CLI lists them so no model skips one.
    const p = policy(opts["working-tree"]);
    const change = orExit(() => captureChange(repoRoot, opts.base));
    const custom = preview(p, change.files).lenses.flatMap((l) => (l.files.length ? [{ lens: l.name, scope: l.files, path: lensDir(p.lenses[l.name]!.value.skill), personal: l.scope === "personal" }] : []));

    const lenses = [{ lens: "correctness", scope: "full" as const, skill: "../review-correctness/SKILL.md" }, ...custom];

    const missing = custom.flatMap((l) => (!l.path && !l.personal ? [`lens ${l.lens}: not found${opts["working-tree"] ? "" : " on the default branch"}`] : []));

    console.log(JSON.stringify({ base_sha: change.base_sha, head_sha: change.head_sha, files: change.files, lenses }, null, 2));

    for (const m of missing) console.error(m);

    if (missing.length) process.exitCode = 1;
  } else return false;

  return true;
}

/**
 * The URLs of the review comments on the PR as GitHub gives them (`--pr`, or `$PR` in CI, with `$GITHUB_REPOSITORY`), so
 * a rendered thread link can only name a thread that exists on this PR. Unknown (no PR, gh failing): undefined, and links are kept as the round gave them.
 */
/** The PR's open swarm threads (`swarmThreads`), so a finding swarm marked as a repeat joins its thread. */
function openThreads(): OpenThread[] {
  const pr = opts.pr ?? process.env.PR;
  const [owner, name] = (process.env.GITHUB_REPOSITORY ?? "").split("/");

  if (!pr || !/^\d+$/.test(pr) || !owner || !name) return [];
  const query = "query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved comments(first:1){nodes{url body author{login __typename}}}}}}}}";
  const Node = z.object({ isResolved: z.boolean(), comments: z.object({ nodes: z.array(z.object({ url: z.string(), body: z.string(), author: z.object({ login: z.string(), __typename: z.string() }).nullable() })) }) });
  const Out = z.object({ viewer: z.object({ login: z.string() }).nullable(), repository: z.object({ pullRequest: z.object({ reviewThreads: z.object({ nodes: z.array(Node) }) }) }) });

  try {
    const out = Out.parse(JSON.parse(execFileSync("gh", ["api", "graphql", "-f", `query=${query}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${pr}`, "--jq", ".data"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 })));

    return swarmThreads(out.repository.pullRequest.reviewThreads.nodes, out.viewer?.login ?? null);
  } catch {
    return [];
  }
}

function reviewThreads(): Set<string> | undefined {
  const pr = opts.pr ?? process.env.PR;

  if (!pr || !/^\d+$/.test(pr)) return undefined;

  try {
    const out = execFileSync("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY ?? "{owner}/{repo}"}/pulls/${pr}/comments`, "--paginate", "--jq", ".[].html_url"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });

    return new Set(out.split("\n").filter(Boolean));
  } catch {
    return undefined;
  }
}

/** What `shepherd status` folds into a stage: the PR, the gate's latest verdict, the `shepherd` status and CI on the head. */
function prFacts(pr: number): PrFacts {
  const run = (args: string[]) => {
    const r = spawnSync("gh", args, { cwd: repoRoot, encoding: "utf8" });

    if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.stderr.trim()}`);

    return JSON.parse(r.stdout || "null");
  };

  const view = z.object({ state: z.string(), headRefOid: z.string(), baseRefName: z.string(), url: z.string() }).parse(run(["pr", "view", String(pr), "--json", "state,headRefOid,baseRefName,url"]));
  const head = view.headRefOid;
  const repo = z.string().parse(run(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner | tojson"]));
  const reviews = listReviews(repo, pr, repoRoot);
  // A person's latest approving or blocking review stands until they review again; a comment changes nothing.
  const latestByPerson = new Map(reviews.filter((r) => !r.user.login.endsWith("[bot]") && /^(APPROVED|CHANGES_REQUESTED|DISMISSED)$/.test(r.state)).map((r) => [r.user.login, r.state]));

  // Commit statuses, latest per context: shepherd's own, and CI that reports outside Actions.
  const statuses = z.array(z.object({ context: z.string(), state: z.string(), description: z.string().nullable(), target_url: z.string().nullable() })).parse(run(["api", `repos/${repo}/commits/${head}/status`, "--jq", ".statuses"]));
  const own = statuses.find((s) => s.context === "shepherd");
  const external = statuses.flatMap((s) => (s.context === "shepherd" || s.context === LEDGER_CONTEXT ? [] : [{ name: s.context, status: s.state === "pending" ? "in_progress" : "completed", conclusion: s.state === "error" ? "failure" : s.state, url: s.target_url ?? "" }]));

  // Actions by workflow, newest run each; other apps' check runs (Actions' own are its jobs, already counted).
  const runs = z.array(z.object({ workflowName: z.string(), status: z.string(), conclusion: z.string(), url: z.string() })).parse(run(["run", "list", "--commit", head, "--json", "workflowName,status,conclusion,url"]));
  const workflows = runs.filter((r, i) => runs.findIndex((o) => o.workflowName === r.workflowName) === i);
  const checks = z.array(z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable(), html_url: z.string().nullable(), app: z.object({ slug: z.string() }).nullable() })).parse(run(["api", `repos/${repo}/commits/${head}/check-runs?per_page=100`, "--jq", ".check_runs"]));
  const otherApps = checks.flatMap((c) => (c.app?.slug === "github-actions" ? [] : [{ name: c.name, status: c.status, conclusion: c.conclusion ?? "", url: c.html_url ?? "" }]));

  const verdict = latestVerdict(reviews);
  // An approval the gate carried to this head over an unchanged diff: the check says so, and the review is of an older one.
  const kept = verdict?.verdict === "APPROVED" && !head.startsWith(verdict.head) && !!own?.description?.startsWith("approved;");

  const threads = prThreads(repo, pr, repoRoot);

  return {
    pr,
    state: view.state,
    head,
    url: view.url,
    gate: verdict && { verdict: verdict.verdict, head: verdict.head, kept },
    shepherd: own && { state: own.state, description: own.description ?? "" },
    changesRequested: [...latestByPerson].flatMap(([login, state]) => (state === "CHANGES_REQUESTED" ? [login] : [])),
    openThreads: threads.filter((t) => !t.isResolved).length,
    runs: [...workflows.map((r) => ({ name: r.workflowName, status: r.status, conclusion: r.conclusion, url: r.url })), ...otherApps, ...external],
  };
}
