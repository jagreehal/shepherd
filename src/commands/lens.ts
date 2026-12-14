// Lens, models, opencode-agents: which reviewers run and on which models.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { defaultBranchReader, type Effective, ghFetch, loadPolicy, type Read, TEAM_FILES } from "../config.ts";
import { addLens, BUILT_IN_LENSES, lensTemplates, globalLensFile, lensProblems, newLens, opencodeAgents, opencodeModel, setTier, pinModel, repoLensFile, resolveSkill, setLadder, skillDescription, type Lens } from "../lens.ts";
import { opts, positionals, repoRoot, orExit, MERGE_NOTE } from "../cli-context.ts";
import { policy, personal } from "./shared.ts";

/** `shepherd lens`, `models`, `opencode-agents`: false for any other command. */
export async function runLens(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, sub, skillRef, ...rest] = positionals;

  if (command === "lens" && sub === "add" && skillRef) {
    const found = resolveSkill(skillRef, homedir(), repoRoot);

    if (!found) {
      console.error(`no SKILL.md found for "${skillRef}": install the skill, or pass a path to its directory`);
      process.exit(1);
    }

    const name = opts.name ?? path.basename(found).toLowerCase();
    const file = opts.global ? globalLensFile(homedir()) : repoLensFile(repoRoot);

    const lens: Lens = { skill: skillRef };

    if (opts.applies?.length) lens.applies_to = opts.applies;

    if (opts.description) lens.description = opts.description;
    const problems = lensProblems(lens, homedir(), repoRoot);

    if (problems.length) {
      for (const p of problems) console.error(p);
      process.exit(1);
    }

    orExit(() => addLens(file, name, lens));

    if (opts.model) pinModel(file, name, opts.model);
    console.log(`lens "${name}" -> ${found}\nwritten to ${file}`);

    console.log(opts.global ? "personal lens: swarm prints its findings locally and never posts them." : MERGE_NOTE);
  } else if (command === "lens" && sub === "new" && skillRef) {
    const lens: Omit<Lens, "skill"> = {};

    if (opts.applies?.length) lens.applies_to = opts.applies;

    if (opts.description) lens.description = opts.description;
    const dir = orExit(() => newLens(repoRoot, skillRef, lens, opts.from));

    if (opts.model) pinModel(repoLensFile(repoRoot), skillRef, opts.model);

    console.log(`lens "${skillRef}" -> ${path.join(dir, "SKILL.md")}\n${opts.from ? `started from the ${opts.from} template: edit its rules to fit` : "fill in its Review and Fix sections"}, try it with /swarm --preview, then: ${MERGE_NOTE}`);
  } else if (command === "lens" && sub === "list") {
    for (const name of BUILT_IN_LENSES) console.log(`${name.padEnd(18)} built-in`);

    console.log(`${"".padEnd(18)} starter templates (lens new <name> --from <template>): ${lensTemplates().join(", ")}`);

    // The effective policy, packs included, as your working tree has it.
    for (const [name, { value: lens, source, scope }] of Object.entries(policy(true).lenses)) {
      const found = resolveSkill(lens.skill, homedir(), repoRoot);
      const about = lens.description ?? (found ? skillDescription(found) : null) ?? "";

      console.log(`${name.padEnd(18)} ${scope === "personal" ? "personal preview  " : ""}${found ?? `MISSING ${lens.skill}`}  [${lens.applies_to?.join(", ") ?? "router picks"}]  (${source})  ${about.slice(0, 80)}`);

      for (const p of lensProblems(lens, homedir(), repoRoot)) {
        console.log(`${"".padEnd(18)} problem: ${p}`);
        process.exitCode = 1;
      }
    }
  } else if (command === "models" && (sub === undefined || (sub === "ladder" && skillRef) || ((sub === "pin" || sub === "tier") && skillRef && rest.length === 1))) {
    const file = opts.global ? globalLensFile(homedir()) : repoLensFile(repoRoot);

    if (sub === "tier") orExit(() => setTier(file, skillRef!, rest[0]!));

    if (sub === "ladder") orExit(() => setLadder(file, [skillRef!, ...rest]));

    if (sub === "pin") orExit(() => pinModel(file, skillRef!, rest[0]!));
    const effective = policy(true);
    const { ladder, models } = choice(effective);

    const spelled = (id: string) => (opencodeModel(id) === id ? id : `${id} (OpenCode: ${opencodeModel(id)})`);

    for (const [name, t] of Object.entries(effective.tiers)) console.log(`tier    ${name.padEnd(18)} ${spelled(t.value)}  (${t.source})`);

    console.log(`ladder  ${ladder?.map(spelled).join(" -> ") ?? "the harness's own (skills/shepherd/references/models.md)"}`);

    for (const [name, model] of Object.entries(models)) console.log(`pin     ${name.padEnd(18)} ${spelled(model)}`);

    if (sub) console.log(`\nwritten to ${file}${opts.global ? "" : `\n${MERGE_NOTE}`}`);
  } else if (command === "opencode-agents") {
    // The models come from the default branch, never the working tree: on a PR checkout that is PR content.
    // Packs count: a ladder an organisation pack sets is the ladder. With --file, its local packs still come
    // from the default branch: the working tree of a PR checkout is the PR's to write.
    const branch = orExit(() => defaultBranchReader(repoRoot));
    const read: Read = opts.file ? ((text) => (rel: string) => (rel === TEAM_FILES[0] ? text : branch(rel)))(readFileSync(path.resolve(opts.file), "utf8")) : branch;

    console.log(JSON.stringify(opencodeAgents(choice(orExit(() => loadPolicy(read, ghFetch, personal()))))));
  } else return false;

  return true;
}

function choice(p: Effective) {
  return { ladder: p.ladder?.value ?? null, models: Object.fromEntries(Object.entries(p.models).map(([k, v]) => [k, v.value])) };
}
