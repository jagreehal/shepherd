// Config, preview: reading and checking the policy.

import { ciSettings, type Effective, preview, configJsonSchema } from "../config.ts";
import { captureChange } from "../local.ts";
import { opts, positionals, repoRoot, orExit, SECRETS } from "../cli-context.ts";
import { policy, validate, lensDir } from "./shared.ts";

/** `shepherd config`, `preview`: false for any other command. */
export async function runConfig(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, sub] = positionals;

  if (command === "config" && sub === "schema") {
    // The JSON Schema editors validate .shepherd/config.yml against; schema/config.json is this output.
    console.log(JSON.stringify(configJsonSchema(), null, 2));
  } else if (command === "config" && sub === "validate") {
    validate();
  } else if (command === "config" && sub === "explain") {
    const p = policy(opts["working-tree"]);

    // Each lens's skill directory on disk, for the skills, so none has to search for it (an agent's glob can skip
    // dot-directories such as .shepherd/): a pinned pack lens from its cached copy, a lens inside the repository from the
    // default branch, never the PR checkout. A team lens that resolves nowhere fails the command.
    if (opts.json) {
      const lenses = Object.fromEntries(Object.entries(p.lenses).map(([k, l]) => [k, { ...l, path: lensDir(l.value.skill) }]));
      const missing = Object.entries(lenses).filter(([, l]) => !l.path && l.scope !== "personal").map(([k, l]) => `lens ${k}: skill ${l.value.skill} not found${opts["working-tree"] ? "" : " on the default branch"}`);

      console.log(JSON.stringify({ ...p, lenses }, null, 2));

      for (const m of missing) console.error(m);

      if (missing.length) process.exitCode = 1;
    } else explain(p);
  } else if (command === "preview") {
    const p = policy(opts["working-tree"]);
    const change = orExit(() => captureChange(repoRoot, opts.base));
    const plan = orExit(() => preview(p, change.files, opts.recipe));

    console.log(`changed   ${plan.files.length} file(s) against ${change.base_sha.slice(0, 7)}`);

    for (const l of plan.lenses) console.log(`lens      ${l.name.padEnd(18)} ${l.runs}${l.scope === "personal" ? " (personal preview, never posts)" : ""}`);

    for (const m of plan.models) console.log(`model     ${m.runner.padEnd(18)} ${m.model}  (${m.source})`);

    for (const c of plan.checks) console.log(`check     ${c}`);

    console.log(`fixes     ${plan.fixes}`);

    for (const f of plan.escalated) console.log(`escalate  ${f}: a person decides any change here`);

    console.log(`recipe    ${plan.recipe}: ${plan.steps.join(" > ")}${opts.recipe ? "" : " (what /shepherd runs under this fix mode)"}`);

    for (const w of plan.writes) console.log(`writes    ${w.step.padEnd(18)} ${w.writes}`);

    for (const u of plan.unavailable) console.log(`blocked   ${u}`);

    console.log(`completes ${plan.unavailable.length ? "cannot run under this policy" : plan.completes}`);
  } else return false;

  return true;
}

function explain(p: Effective & { teamFile: string | null }): void {
  const row = (key: string, value: string, source: string) => console.log(`${key.padEnd(24)} ${value.padEnd(48)} ${source}`);

  console.log(`policy file: ${p.teamFile ?? "none (built-in defaults)"}${opts["working-tree"] ? ", working tree" : ", default branch"}\n`);
  row("fixes.mode", p.fixes.value.mode, p.fixes.source);

  for (const [k, v] of Object.entries(p.tiers)) row(`tiers.${k}`, v.value, v.source);

  row("ladder", p.ladder?.value.join(" -> ") ?? "the harness's own", p.ladder?.source ?? "built-in");

  for (const [k, v] of Object.entries(p.models)) row(`models.${k}`, v.value, v.source);

  for (const [k, v] of Object.entries(p.lenses)) row(`lenses.${k}`, `${v.value.skill} [${v.value.applies_to?.join(", ") ?? "router picks"}]`, v.scope === "personal" ? "personal (preview, never posts)" : v.source);

  for (const [k, v] of Object.entries(p.checks)) row(`checks.${k}`, v.value.command, v.source);

  if (!Object.keys(p.checks).length) row("checks", "discovered by swarm from the repo's config", "built-in");

  if (p.escalate) row("escalate.paths", p.escalate.value.paths.join(", "), p.escalate.source);

  for (const [k, v] of Object.entries(p.recipes)) row(`recipes.${k}`, v.value.steps.join(" > "), v.source);

  // CI settings with where each came from; secrets only as set or unset, from this shell's environment.
  for (const [k, v] of Object.entries(ciSettings(p, process.env))) row(`ci.${k}`, v.value || "(none)", v.source === "variable" ? `variable ${v.variable}` : v.source);

  for (const name of SECRETS) row(name, process.env[name] ? "set" : "unset", "secret");

  for (const m of p.ignored) console.log(`\nignored: ${m}`);
}
