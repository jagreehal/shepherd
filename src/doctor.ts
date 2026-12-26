// `shepherd doctor`: is this machine and repository set up to run shepherd? Each check says what to do.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { defaultBranchReader, defaultBranchRef, fetchPackLenses, ghFetch, ghFetchDir, loadPolicy, TEAM_FILES, type Config } from "./config.ts";
import { bundledSkills } from "./install.ts";
import { environmentLock, type Gh } from "./setup.ts";
import { workflowChoices } from "../gate/src/workflows.ts";
import { lensProblems, pluginRoots, providerKeyEnv, skillDirs } from "./lens.ts";

export type Check = { check: string; status: "ok" | "warn" | "fail"; detail: string; fix?: string };

const run = (cmd: string, args: string[], cwd?: string) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });

const attempt = <T>(f: () => T): T | Error => {
  try {
    return f();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

// Where a harness looks for skills: the bare-name directories, plus OpenCode's.
const SKILL_DIRS = (home: string, repo: string) => [...skillDirs(home, repo), path.join(home, ".config/opencode/skills")];

const ReviewsOwn = z.object({ review: z.object({ author_can_accept: z.literal(true) }) });

const PR_EVENTS = ["pull_request", "pull_request_target"];

/** gh with its answer kept on a failure: the API prints the error's body on stdout. */
const ghIn = (repo: string): Gh => (args) => {
  const out = attempt(() => run("gh", args, repo));

  return out instanceof Error ? { ok: false, out: "stdout" in out ? String(out.stdout) : "" } : { ok: true, out };
};

/** True when a workflow starts `workflow` on pull requests, as shepherd-trigger.yml does. */
export function startsReview(text: string, workflow: string): boolean {
  const parsed = Workflow.safeParse(attempt(() => parse(text)));

  return parsed.success && parsed.data.on.some((t) => PR_EVENTS.includes(t)) && Object.values(parsed.data.jobs).some(({ steps }) => steps.some((st) => st.run?.includes(`gh workflow run ${workflow}`)));
}

/**
 * True when a workflow runs shepherd's review on pull requests, itself or when another workflow starts it: a step that runs `shepherd gate` from the package, or
 * from a checkout of shepherd's repository. The word "gate" alone is not enough.
 */
export function runsGate(text: string): boolean {
  const parsed = Workflow.safeParse(attempt(() => parse(text)));

  if (!parsed.success) return false;

  if (!parsed.data.on.some((t) => PR_EVENTS.includes(t) || t === "workflow_dispatch")) return false;

  const gateCall = /(@jagreehal\/shepherd\S*|\bshepherd|\/src\/bin\.ts)"?\s+gate\b/;

  return Object.values(parsed.data.jobs).some(({ steps }) => {
    const checkouts = steps.filter((st) => st.with?.repository === "jagreehal/shepherd").map((st) => st.with?.path ?? ".");

    return steps.some((st) => gateCall.test(st.run ?? "") && (st.run?.includes("@jagreehal/shepherd") || /\bshepherd\s+gate\b/.test(st.run ?? "") || checkouts.some((p) => p !== "." && st.run?.includes(`${p}/`))));
  });
}

const Workflow = z.object({
  on: z.union([z.string().transform((t) => [t]), z.array(z.string()), z.record(z.string(), z.unknown()).transform((o) => Object.keys(o))]),
  jobs: z.record(z.string(), z.object({ steps: z.array(z.object({ uses: z.string().optional(), run: z.string().optional(), with: z.object({ repository: z.string().optional(), path: z.string().optional() }).passthrough().optional() }).passthrough()).default([]) }).passthrough()),
});

/** GitHub Actions' own App id: a rule that names it accepts the check from every workflow. */
const ACTIONS_APP = 15368;

const CLAUDE_MODELS = /^(haiku|sonnet|opus|fable)$|^claude-/;

/**
 * The directories among `/.shepherd/` and `/.github/` that CODEOWNERS leaves without an owner. GitHub applies the last
 * line that matches, and a line with no owner removes ownership: `* @team` then an ownerless `/.github/workflows/`
 * leaves the workflows unowned.
 */
export function uncoveredByOwners(codeowners: string): string[] {
  const rules = codeowners.split("\n").flatMap((l) => {
    const [pattern, ...owners] = l.trim().split(/\s+/);

    return pattern && !pattern.startsWith("#") ? [{ path: pattern.replace(/^\//, "").replace(/\/?\*\*$/, "").replace(/\/$/, ""), owned: owners.length > 0 }] : [];
  });

  return [".shepherd", ".github"].flatMap((d) => {
    let covered = false;

    for (const r of rules) {
      if (r.path === "*" || r.path === "" || r.path === d) covered = r.owned;
      else if (r.path.startsWith(`${d}/`) && !r.owned) covered = false; // part of it left without an owner
    }

    return covered ? [] : [`/${d}/`];
  });
}

export function doctor(bundleRoot: string, home: string, repo: string, personal: Config | null): Check[] {
  const checks: Check[] = [];

  const add = (check: string, status: Check["status"], detail: string, fix?: string) => {
    const c: Check = { check, status, detail };

    if (fix) c.fix = fix;
    checks.push(c);
  };

  const auth = attempt(() => run("gh", ["auth", "status"]));

  if (auth instanceof Error) add("gh auth", "fail", "gh is missing or not signed in", "gh auth login (shepherd reads and writes GitHub through gh)");
  else add("gh auth", "ok", "signed in");

  // The skills call `shepherd` for local change capture and receipts, else `bunx @jagreehal/shepherd`.
  if (attempt(() => run("sh", ["-c", "command -v shepherd"])) instanceof Error) {
    add("shepherd cli", "warn", "not on PATH: the skills fall back to bunx @jagreehal/shepherd, which needs the package published on npm and network access on every call", "bun add -g @jagreehal/shepherd, or put a shepherd wrapper on PATH");
  } else add("shepherd cli", "ok", "on PATH");

  const read = attempt(() => defaultBranchReader(repo));

  if (read instanceof Error) add("default branch", "fail", read.message, "git fetch origin <default branch>: policy and lenses are read from it");
  else add("default branch", "ok", "fetched");

  const bundled = bundledSkills(path.join(bundleRoot, "skills"));
  const plugins = pluginRoots(home);
  const asPlugin = plugins.get("shepherd");
  const dirs = [...SKILL_DIRS(home, repo), ...(asPlugin ? [path.join(asPlugin, "skills")] : [])];
  const missing = bundled.filter((s) => !dirs.some((d) => existsSync(path.join(d, s, "SKILL.md"))));

  if (missing.length) add("skills", "fail", `not installed: ${missing.join(", ")}`, "bunx @jagreehal/shepherd install (or --project, or --target <your agent's skills dir>), or install the shepherd plugin");
  else add("skills", "ok", `every bundled skill is installed${asPlugin ? " (as a plugin)" : ""}`);

  // Another plugin's skill under one of shepherd's names (pstack ships a `swarm`): Cursor does not namespace
  // plugin skills, so `/swarm` there may load either. Shepherd's own loop loads its sub-skills by path.
  const shared = [...plugins].filter(([name]) => name !== "shepherd").flatMap(([name, root]) => bundled.filter((s) => existsSync(path.join(root, "skills", s, "SKILL.md"))).map((s) => `${name}:${s}`));

  if (shared.length) add("skill names", "warn", `other plugins ship skills under shepherd's names: ${shared.join(", ")}. /shepherd is unaffected; typed on its own, the name may load either`, "in Claude Code type the plugin prefix (/pstack:swarm); in Cursor, pick the skill from the / menu by its description");

  if (read instanceof Error) return checks;

  const policy = attempt(() => {
    const p = loadPolicy(read, ghFetch, personal);

    fetchPackLenses(p, home, ghFetchDir);

    return p;
  });

  if (policy instanceof Error) {
    const pack = /github:[\w.-]+\/[\w.-]+/.exec(policy.message)?.[0];

    add("policy", "fail", policy.message.split("\n")[0]!, pack ? `gh must read ${pack.slice(7)}: sign gh in as an account with access, or set GH_TOKEN to a token that can read it` : "fix the file on the default branch; shepherd config validate checks your edits");

    return checks;
  }

  add("policy", "ok", policy.teamFile ? `${policy.teamFile}, fixes.mode ${policy.fixes.value.mode}` : "no policy file: built-in defaults", policy.teamFile ? undefined : "bunx @jagreehal/shepherd init");

  for (const [name, l] of Object.entries(policy.lenses)) {
    const problems = lensProblems(l.value, home, repo);

    if (problems.length) add(`lens ${name}`, "fail", problems.join("; "), `from ${l.source}: add the skill to this repository or install it for the agent (see "Packs and lens files" in policy.md)`);
  }

  const models = [...new Set([...(policy.ladder?.value ?? []), ...Object.values(policy.models).map((m) => m.value)])];
  const opencode = models.some((m) => m.includes("/")) ? attempt(() => run("opencode", ["models"])) : null;

  for (const model of models) {
    if (CLAUDE_MODELS.test(model)) add(`model ${model}`, "ok", "a Claude Code model id");
    else if (!model.includes("/")) add(`model ${model}`, "warn", "not a known id; it passes to the agent tool as written", "check the harness accepts it");
    else if (opencode instanceof Error || opencode === null) add(`model ${model}`, "warn", "cannot list OpenCode models", "install opencode, or ignore if another harness runs it");
    else if (opencode.split("\n").includes(model)) add(`model ${model}`, "ok", "listed by opencode models");
    else add(`model ${model}`, "fail", "opencode models does not list it", "fix the id, or sign in to its provider (opencode auth login)");
  }

  if (!models.length) add("models", "ok", "no ladder set: the harness's own (shepherd models)");

  const workflows = attempt(() => run("git", ["-C", repo, "ls-tree", "--name-only", "-r", defaultBranchRef(repo), ".github/workflows/"]));
  const files = workflows instanceof Error ? [] : workflows.split("\n").filter(Boolean);
  const gate = files.find((f) => runsGate(read(f) ?? ""));

  if (!gate) {
    add("review workflow", "warn", "no default-branch workflow runs shepherd's review on pull requests, so nothing sets the shepherd check", "shepherd workflows, then add the model key");

    return checks;
  }

  const text = read(gate) ?? "";
  const { environment, statusApp, signIns } = workflowChoices(text);
  const gh = ghIn(repo);

  // A dispatched workflow runs from the default branch; one on `pull_request` runs as the pull request has it.
  if (!/^ {2}workflow_dispatch:/m.test(text)) add("review workflow", "warn", `${gate} runs as each pull request has it, so a pull request can edit its own review`, "shepherd workflows --upgrade");
  else if (files.some((f) => startsReview(read(f) ?? "", path.basename(gate)))) add("review workflow", "ok", `${gate} reviews pull requests from the default branch`);
  else add("review workflow", "warn", `nothing starts ${gate} on a pull request`, "shepherd workflows --upgrade writes shepherd-trigger.yml");

  // Shepherd's workflows are guarded by people: CODEOWNERS on both directories, and a branch rule that requires them.
  const owners = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"].map((f) => read(f)).find((t) => t !== null) ?? null;
  const uncovered = owners === null ? ["/.shepherd/", "/.github/"] : uncoveredByOwners(owners);

  // Where the author settles their own escalations there is no second person for either rule to name.
  const alone = ReviewsOwn.safeParse(attempt(() => parse(read(TEAM_FILES[0]!) ?? ""))).success;

  if (uncovered.length && !alone) add("code owners", "warn", `${owners === null ? "no CODEOWNERS file" : "CODEOWNERS does not cover"}: ${uncovered.join(" and ")} can change without a named person's review`, `add to .github/CODEOWNERS: ${uncovered.map((d) => `${d} @your-team`).join(", ")}`);
  else add("code owners", "ok", uncovered.length ? "not needed: review.author_can_accept lets the author decide" : "CODEOWNERS covers /.shepherd/ and /.github/");
  const branch = attempt(() => run("gh", ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], repo).trim());
  // A ruleset is readable with read access; classic protection needs admin, so either saying yes is enough.
  const required = branch instanceof Error ? null : [`repos/{owner}/{repo}/rules/branches/${branch}`, `repos/{owner}/{repo}/branches/${branch}/protection`].some((api) => /true/.test(String(attempt(() => run("gh", ["api", api, "--jq", '[.. | objects | (.require_code_owner_review?, .require_code_owner_reviews?) | select(. != null)] | any'], repo)))));

  if (alone) {
    if (required) add("code owner review", "warn", "the default branch requires a code owner's review, which GitHub never takes from a pull request's own author", "working alone, turn off Require review from Code Owners");
    else add("code owner review", "ok", "not needed: review.author_can_accept lets the author decide");
    const pushers = gh(["api", "repos/{owner}/{repo}/collaborators?permission=push", "--jq", "length"]);

    if (pushers.ok && Number(pushers.out) > 1) add("author can accept", "warn", `${pushers.out.trim()} people can push, and review.author_can_accept lets each settle an escalation of their own pull request`, "remove review.author_can_accept, so someone else approves");
  } else if (!required) add("code owner review", "warn", `"Require review from Code Owners" is off for the default branch${branch instanceof Error ? ", or gh cannot read it" : " (or gh cannot read it)"}: CODEOWNERS only suggests reviewers until it is on`, "turn on Require review from Code Owners in the default branch's rule or ruleset");
  else add("code owner review", "ok", "the default branch requires a code owner's review");
  const slug = attempt(() => run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], repo).trim());

  // The environment is what keeps the keys from a workflow someone pushes to another branch.
  if (!environment) add("key environment", "warn", `${gate} names no GitHub environment, so any branch's workflow can read the model key`, "shepherd workflows --upgrade, then shepherd init");
  else if (!(branch instanceof Error) && !(slug instanceof Error)) {
    const lock = environmentLock(gh, slug, environment, branch);

    if (lock === "locked") add("key environment", "ok", `only ${branch} can use "${environment}"`);
    else add("key environment", "warn", lock === "unreadable" ? `cannot read the "${environment}" environment` : lock === "missing" ? `there is no "${environment}" environment` : `"${environment}" is not limited to ${branch}, so another branch or tag may read its secrets`, `Settings > Environments > ${environment} > Deployment branches and tags: choose Selected branches and tags, and add only ${branch}${lock === "missing" || lock === "open" ? ", or run shepherd init" : ""}`);
  }

  // The first review fails on a missing key, so check for it before anyone opens a PR.
  const listed = (...scope: string[]) => {
    const r = gh(["secret", "list", "--json", "name", "--jq", ".[].name", ...scope]);

    return r.ok ? r.out.split("\n") : null;
  };

  const loop = policy.models.loop?.value ?? "";
  const key = loop ? providerKeyEnv(loop) : null;
  const onRepo = key ? listed() : null;
  const inEnvironment = key && environment ? listed("--env", environment) : null;
  const set = key && (environment ? `gh secret set ${key} --env ${environment}` : `gh secret set ${key}`);

  if (key && set && onRepo) {
    const exposed = onRepo.includes(key);

    if (inEnvironment?.includes(key)) {
      if (exposed) add("model key", "warn", `${key} is in "${environment}" and also a repository secret, which any branch's workflow can read`, `gh secret delete ${key}`);
      else add("model key", "ok", `${key} is set in "${environment}" for ${loop}`);
    } else if (exposed && environment) add("model key", "warn", `${key} is a repository secret, which any branch's workflow can read`, `${set}, then gh secret delete ${key}`);
    else if (exposed) add("model key", "ok", `${key} is set for ${loop}`);
    else if (key === "ANTHROPIC_API_KEY" && signIns.includes("anthropic")) add("model key", "ok", `no key: ${loop} runs through Anthropic workload identity`);
    else add("model key", "warn", `${key} is not set, so ${loop} cannot run`, set);
  }

  // With the App, the branch rule must name it: a rule that takes the check from anyone makes the signature worth nothing.
  if (statusApp && !(branch instanceof Error)) {
    const sources = [`repos/{owner}/{repo}/rules/branches/${branch}`, `repos/{owner}/{repo}/branches/${branch}/protection`].flatMap((api) => gh(["api", api, "--jq", '.. | objects | select(.context? == "shepherd") | (.integration_id // .app_id // "any")']).out.split("\n").filter((l) => /^(any|-?\d+)$/.test(l)));

    if (sources.some((s) => Number(s) > 0 && Number(s) !== ACTIONS_APP)) add("check source", "ok", "the branch rule takes the shepherd check only from your GitHub App");
    else add("check source", "warn", `${sources.length ? "the branch rule takes the shepherd check from any source" : "no readable branch rule requires the shepherd check"}, so another workflow could set it`, "require the shepherd check in the default branch's rule, with your GitHub App as its expected source");
  }

  const last = attempt(() => run("gh", ["run", "list", "--workflow", path.basename(gate), "--limit", "30", "--json", "conclusion,status,url", "--jq", "[.[] | select(.conclusion != \"skipped\")][0] // empty | [.status, .conclusion, .url] | @tsv"], repo).trim());

  if (last instanceof Error) add("review runs", "warn", "cannot read its runs through gh", "check gh can read this repository's Actions");
  else if (!last) add("review runs", "warn", "configured, but no recent run did anything (all skipped, or none)", "open a PR, or comment /review on one, and check the run");
  else {
    const [status, conclusion, url] = last.split("\t");

    // A refusal or an escalation is a verdict on the shepherd check; the run fails only when the review did not finish.
    if (conclusion === "success") add("review runs", "ok", `its latest run finished: ${url}`);
    else if (conclusion === "action_required") add("review runs", "warn", `its latest run is waiting for a maintainer to approve it: ${url}`, "approve the run in the Actions tab (GitHub holds runs from first-time contributors and bots), or open a PR from a branch of this repository");
    else add("review runs", "warn", `its latest run is ${conclusion || status}: ${url}`, "read the run log; a missing model key or a wrong SHEPHERD_MODEL is the usual cause");
  }

  return checks;
}
