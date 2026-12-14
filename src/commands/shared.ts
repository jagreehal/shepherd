// Helpers more than one command group uses: the effective policy, its validation, and where a lens's files live.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { type Config, ConfigSchema, defaultBranchDir, defaultBranchReader, fetchPackLenses, ghFetch, ghFetchDir, loadPolicy, policyProblems, type Read, TEAM_FILES } from "../config.ts";
import { globalLensFile, lensProblems, resolveSkill, skillDirs } from "../lens.ts";
import { opts, repoRoot, orExit } from "../cli-context.ts";

/** Team policy from the default branch, the source swarm reviews under, or from your working tree. */
export function policy(fromTree: boolean) {
  const read: Read = fromTree ? workingTree : orExit(() => defaultBranchReader(repoRoot));

  const p = orExit(() => loadPolicy(read, ghFetch, personal()));

  orExit(() => fetchPackLenses(p, homedir(), ghFetchDir));

  return p;
}

export function personal(): Config | null {
  const file = globalLensFile(homedir());

  return existsSync(file) ? ConfigSchema.parse(parseYaml(readFileSync(file, "utf8")) ?? {}) : null;
}

/** The working tree's policy, as you are about to merge it: every problem on one line, exit 1 if any. */
export function validate(): void {
  const p = policy(true);

  const problems = [
    ...policyProblems(p),
    ...Object.entries(p.lenses).flatMap(([name, l]) => lensProblems(l.value, homedir(), repoRoot).map((m) => `lens ${name}: ${m}`)),
    ...(workingTree(TEAM_FILES[0]!) && workingTree(TEAM_FILES[1]!) ? [`${TEAM_FILES[1]} is ignored while ${TEAM_FILES[0]} exists; move its settings over and delete it`] : []),
  ];

  for (const m of [...problems, ...p.ignored]) console.log(`problem: ${m}`);

  if (problems.length) process.exitCode = 1;
  else console.log(`ok: ${p.teamFile ?? "no team policy file, built-in defaults"}`);
}

export function workingTree(rel: string): string | null {
  const file = path.join(repoRoot, rel);

  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** A lens's skill directory: inside the repository, the default branch's copy unless --working-tree asks for yours. */
export function lensDir(skill: string): string | null {
  const inRepo = (rel: string) => !rel.startsWith("..") && !path.isAbsolute(rel);

  // A bare name walks the skills directories in order, the repository's as the default branch has them: a PR can
  // neither delete the team's lens nor shadow it with one of its own.
  if (!opts["working-tree"] && !/[/:]/.test(skill)) {
    for (const d of skillDirs(homedir(), repoRoot)) {
      const rel = path.relative(repoRoot, d);
      const found = inRepo(rel) ? orExit(() => defaultBranchDir(repoRoot, path.join(rel, skill))) : existsSync(path.join(d, skill, "SKILL.md")) ? path.join(d, skill) : null;

      if (found) return found;
    }

    return null;
  }

  const dir = resolveSkill(skill, homedir(), repoRoot);
  const rel = dir ? path.relative(repoRoot, dir) : /^[^~/][^:]*\//.test(skill) ? path.normalize(skill) : null; // a repository path the checkout may lack

  if (opts["working-tree"] || rel === null || !inRepo(rel)) return dir;

  return orExit(() => defaultBranchDir(repoRoot, rel));
}
