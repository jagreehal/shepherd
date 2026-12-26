// Install, uninstall, init, workflows, doctor: putting shepherd into a repository and checking it.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parse as parseYaml, parseDocument, stringify } from "yaml";
import { type Config, ConfigSchema, ghFetch, loadPolicy, PRESETS, TEAM_FILES, schemaLine } from "../config.ts";
import { doctor } from "../doctor.ts";
import { install, uninstall } from "../install.ts";
import { workflowChoices } from "../../gate/src/workflows.ts";
import { githubSetup, KEY_MODELS, modelProblem, pickModel } from "../setup.ts";
import { addLens, sharedModelProblem, pluginRoots, detectStacks, stackLens, pinModel, repoLensFile } from "../lens.ts";
import { BUNDLE_ROOT, ENTRY, bundleVersion, opts, positionals, skillsDest, commandsDest, repoRoot, report, orExit, MERGE_NOTE } from "../cli-context.ts";
import { policy, personal, validate, workingTree } from "./shared.ts";

/** `shepherd install`, `uninstall`, `init`, `workflows`, `doctor`: false for any other command. */
export async function runSetup(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, , ] = positionals;

  if (command === "install") {
    if (report(install(BUNDLE_ROOT, skillsDest, commandsDest, opts.link, opts.force))) {
      console.log("\nskipped: something this installer did not create is in the way; rerun with --force to replace it.");
    }

    console.log("\nNext: in a repository with an open PR, run /shepherd <pr> (or /swarm, /triage, /ci-repair on their own).\nBefore a PR: /shepherd --local. To try it: shepherd local demo.");
  } else if (command === "uninstall") {
    report(uninstall(BUNDLE_ROOT, skillsDest, commandsDest));
  } else if (command === "workflows") {
    const problem = opts.model ? sharedModelProblem(opts.model) : null;

    if (problem) {
      console.error(problem);
      process.exit(2);
    }

    // Settings go in the team policy, reviewed and versioned, rather than in repository variables. Pinned before the
    // gate's init, which names the key for this model.
    if (opts.model) {
      orExit(() => pinModel(repoLensFile(repoRoot), "loop", opts.model!));
      console.log(`pinned    models.loop: ${opts.model} in ${path.relative(repoRoot, repoLensFile(repoRoot))}`);
    }

    // The one workflow and the reviewer's policy. No --model: the reviewer reads models.loop, so a later --model moves it.
    const gateArgs = ["init", ...(opts.upgrade ? ["--upgrade"] : []), ...(opts.environment ? ["--environment", opts.environment] : []), ...(opts["aws-region"] ? ["--region", opts["aws-region"]] : []), ...(opts["anthropic-oidc"] ? ["--anthropic-oidc"] : []), ...(opts["vertex-oidc"] ? ["--vertex-oidc"] : []), ...(opts["status-app"] ? ["--status-app"] : []), ...(opts["ci-fix"] ? ["--ci-fix"] : [])];

    if (spawnSync(process.execPath, [ENTRY, "gate", ...gateArgs], { cwd: repoRoot, stdio: "inherit" }).status !== 0) process.exitCode = 1;
  } else if (command === "init") {
    const file = path.join(repoRoot, TEAM_FILES[0]!);

    // With --stacks on an existing policy, add the detected stacks' lenses it lacks and keep everything else.
    if (existsSync(file) && opts.stacks) {
      addStackLenses(file);
      validate();
      console.log(MERGE_NOTE);
      process.exit(process.exitCode ?? 0);
    }

    const presetMode = Object.entries(PRESETS).find(([name]) => name === opts.preset)?.[1];

    if (opts.preset && !presetMode) orExit(() => { throw new Error(`--preset is one of ${Object.keys(PRESETS).join(", ")}`); });

    // Rerunnable: an existing policy is kept, and the rest of setup still runs. --preset on it changes only fixes.mode.
    const kept = existsSync(file);

    if (kept && presetMode) {
      const doc = parseDocument(readFileSync(file, "utf8"));

      doc.setIn(["fixes", "mode"], presetMode);
      writeFileSync(file, doc.toString());
      console.log(`set       fixes.mode: ${doc.getIn(["fixes", "mode"])} in ${TEAM_FILES[0]}`);
    } else if (kept) console.log(`kept      ${TEAM_FILES[0]}`);
    else {
      const legacy = workingTree(TEAM_FILES[1]!);
      const seed = legacy ? orExit(() => ConfigSchema.parse(parseYaml(legacy) ?? {})) : { lenses: {} };
      // Every repository starts review-only, a migration too: push needs SHEPHERD_TOKEN and lets the bot push, so it is
      // opted into, never inherited. A pack or a legacy fixes: keeps its mode.
      const preset = opts.preset ?? (opts.from || seed.fixes ? undefined : "review-only");

      const mode = Object.entries(PRESETS).find(([name]) => name === preset)?.[1];

      if (preset && !mode) orExit(() => { throw new Error(`--preset is one of ${Object.keys(PRESETS).join(", ")}`); });
      const config: Config = { ...seed };

      if (opts.from) config.extends = [opts.from, ...(seed.extends ?? [])];

      if (mode) config.fixes = { mode };

      if (opts.model) config.models = { ...config.models, loop: opts.model }; // the session model, in the reviewed policy
      const stacks = detectStacks(trackedFiles(), workingTree);

      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${schemaLine(bundleVersion())}\n# shepherd team policy. Presets: review-only (fixes.mode suggest), local-fix (local), push.\n${stringify(config)}`);
      console.log(`wrote ${TEAM_FILES[0]}${preset ? ` (preset ${preset})` : ""}${opts.model ? ` with models.loop ${opts.model}` : ""}${legacy ? ` from ${TEAM_FILES[1]} (delete it: ${TEAM_FILES[0]} now wins)` : ""}`);

      if (legacy && !opts.preset && !seed.fixes) console.log(`this policy starts review-only. To push fixes: rm ${TEAM_FILES[0]} && shepherd init --preset push`);

      // After the file exists, so a pack named by --from counts as already providing its lenses.
      if (opts.stacks) addStackLenses(file);
      else {
        if (stacks.length) console.log(`detected ${stacks.join(", ")}: run shepherd init --stacks to add their lenses, or extend github:jagreehal/shepherd/packs/<stack>.yml@<sha>`);
        pstackHint("pstack" in policy(true).lenses);
      }
    }

    validate();

    // The rest of a first run: one model for the loop and the gate, the workflows and the gate's files, then GitHub.
    // Team policy only, packs included and no personal layer: what CI will read, so an inherited model or push mode
    // counts as the repository's own and a personal pin never does.
    const resolved = orExit(() => loadPolicy(workingTree, ghFetch, null));
    const pick = pickModel(opts.model, resolved.models.loop, process.env);
    const problem = pick && modelProblem(pick.model);

    if (problem) {
      console.error(problem);
      process.exit(2);
    }

    // Only a new choice is written: a rerun keeps the model the policy names.
    const wf = spawnSync(process.execPath, [ENTRY, "workflows", ...(pick?.chosen ? ["--model", pick.model] : [])], { cwd: repoRoot, encoding: "utf8" });

    for (const line of `${wf.stdout}${wf.stderr}`.split("\n")) if (/^(wrote|created|added|upgraded|pinned|scoped|Priced|No list price)\b/.test(line)) console.log(line); // a rerun's kept files are not news

    if (wf.status !== 0) orExit(() => { throw new Error(`writing the workflows failed:\n${wf.stderr}`); });
    console.log(pick ? `model     ${pick.model} (${pick.why})` : `model     none found: set ${KEY_MODELS.map(([k]) => k).join(", ")} or pass --model provider/model`);

    // The environment the workflow on disk names: one kept from before environments reads a repository secret.
    const { environment, signIns } = workflowChoices(readFileSync(path.join(repoRoot, ".github/workflows/shepherd.yml"), "utf8"));
    const secrets = (pick?.key && !(signIns.includes("anthropic") && pick.key === "ANTHROPIC_API_KEY") ? [pick.key] : []).map((name) => ({ name, value: process.env[name]?.trim() || undefined }));

    const view = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner,defaultBranchRef", "--jq", '.nameWithOwner + " " + .defaultBranchRef.name'], { cwd: repoRoot, encoding: "utf8" });
    const [repo = "", branch = ""] = view.status === 0 ? view.stdout.trim().split(" ") : [];
    const place = environment ? ` in the "${environment}" environment, which only ${branch} can use` : "";
    const ask = () => opts.yes || (process.stdin.isTTY === true && /^(y|yes|)$/i.test((prompt(`\nOn ${repo}: set ${secrets.map((x) => x.name).join(" and ")}${place}? [Y/n]`) ?? "n").trim()));
    const todo: string[] = [];

    if (repo && secrets.length && ask()) {
      const gh = (args: string[], input?: string) => {
        const r = spawnSync("gh", args, { cwd: repoRoot, encoding: "utf8", input });

        return { ok: r.status === 0, out: r.stdout ?? "" };
      };

      const done = githubSetup(gh, { repo, secrets, environment, branch, allowRepositorySecrets: opts["allow-repository-secrets"] });

      for (const line of done.lines) console.log(line);
      todo.push(...done.todo);
    } else todo.push(...secrets.map((x) => `gh secret set ${x.name}${environment ? ` --env ${environment}` : ""}`));

    // Committing is the user's, like any change: one command, on a branch of their choosing.
    const fixMode = resolved.fixes.value.mode;
    const changed = spawnSync("git", ["status", "--porcelain", "--untracked-files=all", "--", ".shepherd", ".github/workflows"], { cwd: repoRoot, encoding: "utf8" }).stdout?.split("\n").filter(Boolean).map((l) => l.slice(3)) ?? [];
    const MODES = { suggest: "reviews and suggests fixes, never pushes", local: "fixes stay in your working tree", push: "pushes fixes to the PR's branch" } as const;

    console.log(`\nmode      ${fixMode}: ${MODES[fixMode]} (fixes.mode in ${TEAM_FILES[0]})`);
    console.log(`commit    ${changed.length ? changed.join(", ") : "nothing new"}`);
    console.log(`missing   ${todo.length ? todo.join("; ") : "nothing"}`);

    const pushers = repo ? spawnSync("gh", ["api", `repos/${repo}/collaborators?permission=push`, "--jq", "length"], { cwd: repoRoot, encoding: "utf8" }).stdout?.trim() : "";

    if (pushers === "1" && !/^\s+author_can_accept:/m.test(readFileSync(file, "utf8"))) console.log(`alone     only you can push here, and GitHub won't take your approval of your own pull request: set review.author_can_accept: true in ${TEAM_FILES[0]} to settle an escalation with /approve`);
    console.log(["", "Next", ...(changed.length ? ["  git add .shepherd .github/workflows && git commit -m 'Set up shepherd', then open a PR and merge it"] : []), "  shepherd doctor        once merged: checks the workflows and the model key on GitHub", "  shepherd review <pr>   on any PR, then shepherd status <pr>"].join("\n"));
  } else if (command === "doctor") {
    const checks = doctor(BUNDLE_ROOT, homedir(), repoRoot, orExit(personal));

    if (opts.json) console.log(JSON.stringify(checks, null, 2));
    else for (const c of checks) console.log(`${c.status.padEnd(5)} ${c.check.padEnd(28)} ${c.detail}${c.fix ? `\n${"".padEnd(34)} -> ${c.fix}` : ""}`);

    if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
  } else return false;

  return true;
}

function trackedFiles(): string[] {
  try {
    return execFileSync("git", ["-C", repoRoot, "ls-files", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Add a starter lens for each detected stack the effective team policy lacks. A lens a pack provides, or the
 * file declares, is kept as it is: its skill, scope and gate are the team's.
 */
function addStackLenses(file: string): void {
  const have = policy(true).lenses;
  const stacks = detectStacks(trackedFiles(), workingTree);

  for (const s of stacks) {
    const lens = have[s];

    if (lens?.scope === "team") {
      console.log(`lens ${s}: kept, from ${lens.source}`);
      continue;
    }

    orExit(() => addLens(file, s, stackLens(repoRoot, s)));
    console.log(`lens ${s}: .shepherd/lenses/${s} from the ${s} starter; trim its rules with only or disable`);
  }

  if (!stacks.length) console.log("no stack detected");
  pstackHint("pstack" in have);
}

/** pstack installed here: its principles are a lens away, so reviews check what its agents are told to do. */
function pstackHint(declared: boolean): void {
  if (!declared && pluginRoots(homedir()).has("pstack")) console.log("pstack is installed: review against its principles with shepherd lens new pstack --from pstack");
}
