// First-run setup on GitHub: what a hosted console does for other tools, done here through `gh`, so nothing outside
// the repository and the user's own credentials is involved.
import { z } from "zod";
import { providerKeyEnv, sharedModelProblem } from "./lens.ts";

/** The model `shepherd init` picks from the first key it finds, in this order. */
export const KEY_MODELS = [
  ["OPENCODE_API_KEY", "opencode-go/deepseek-v4.1-flash"],
  ["ANTHROPIC_API_KEY", "anthropic/claude-opus-5"],
  ["OPENAI_API_KEY", "openai/gpt-5.5"],
  ["OPENROUTER_API_KEY", "openrouter/moonshotai/kimi-k3"],
] as const;

export type Pick = { model: string; key: string | null; why: string; chosen: boolean };

/**
 * The model to set up. An explicit choice (the flag) wins; then the model the policy already names, so a rerun never
 * moves it; then SHEPHERD_MODEL; then the first provider key present. `chosen` is true only when it should be written.
 */
export function pickModel(flag: string | undefined, existing: { value: string; source: string } | undefined, env: Record<string, string | undefined>): Pick | null {
  const at = (model: string, why: string, chosen: boolean): Pick => ({ model, key: providerKeyEnv(model), why, chosen });

  if (flag) return at(flag, "--model", true);

  if (existing) return at(existing.value, `models.loop from ${existing.source}`, false);
  const named = env.SHEPHERD_MODEL?.trim();

  if (named) return at(named, "SHEPHERD_MODEL", true);
  const found = KEY_MODELS.find(([key]) => env[key]?.trim());

  return found ? { model: found[1], key: found[0], why: `${found[0]} is set`, chosen: true } : null;
}

/** Why the picked model cannot drive both halves, or null. */
export const modelProblem = (model: string) => sharedModelProblem(model);

export type Gh = (args: string[], input?: string) => { ok: boolean; out: string };

export type Secret = { name: string; value: string | undefined };

export type GithubSetup = { repo: string; secrets: Secret[]; environment?: string | undefined; branch: string; allowRepositorySecrets?: boolean };

/** What setup did on GitHub: one line per step, and what is left for a person. */
export type SetupOutcome = { lines: string[]; todo: string[] };

/** Who can use an environment: `locked` is the default branch alone, `guarded` has rules of its own that may let others in. */
export type Lock = "locked" | "open" | "guarded" | "missing" | "unreadable";

const Environment = z.object({
  protection_rules: z.array(z.unknown()).default([]),
  deployment_branch_policy: z.object({ protected_branches: z.boolean() }).nullable(),
});

const Branches = z.object({ branch_policies: z.array(z.object({ name: z.string(), type: z.enum(["branch", "tag"]) })) });

/** A GitHub answer in the shape asked for, or null when it is not JSON or not that shape. */
function answer<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export function environmentLock(gh: Gh, repo: string, environment: string, branch: string): Lock {
  const at = `repos/${repo}/environments/${environment}`;
  const found = gh(["api", at]);

  if (!found.ok) return /Not Found/.test(found.out) ? "missing" : "unreadable";
  const env = answer(Environment, found.out);

  if (!env) return "unreadable";

  if (!env.deployment_branch_policy) return env.protection_rules.length ? "guarded" : "open";

  if (env.deployment_branch_policy.protected_branches) return "guarded"; // every protected branch, now or later
  const names = answer(Branches, gh(["api", `${at}/deployment-branch-policies`]).out)?.branch_policies;

  if (!names) return "unreadable";

  return names.length === 1 && names[0]?.name === branch && names[0].type === "branch" ? "locked" : "guarded";
}

/** Lets only the default branch use the environment. One with rules of its own is a person's to change: writing it would drop them. */
function lockEnvironment(gh: Gh, repo: string, environment: string, branch: string): Lock {
  const before = environmentLock(gh, repo, environment, branch);

  if (before !== "missing" && before !== "open") return before;
  const at = `repos/${repo}/environments/${environment}`;

  gh(["api", "-X", "PUT", at, "--input", "-"], JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }));
  gh(["api", "-X", "POST", `${at}/deployment-branch-policies`, "-f", `name=${branch}`]);

  return environmentLock(gh, repo, environment, branch);
}

/**
 * The repository-side step, safe to repeat and never fatal: the review's environment locked to the default branch, then
 * each secret set there from the environment, sent on stdin and never in arguments. Where GitHub cannot limit the environment,
 * any branch could read the secret, so none is set unless `allowRepositorySecrets` says to. Committing the setup files stays with the user, as any other change does.
 */
export function githubSetup(gh: Gh, s: GithubSetup): SetupOutcome {
  const lines: string[] = [];
  const todo: string[] = [];
  const lock = s.environment ? lockEnvironment(gh, s.repo, s.environment, s.branch) : null;
  const usable = lock !== null && lock !== "missing";

  // GitHub did not answer: the key waits for a rerun rather than landing where every branch can read it.
  if (lock === "unreadable") return { lines: [`keys      could not read the "${s.environment}" environment, so no secret was set`], todo: ["run shepherd init again"] };

  if (!s.allowRepositorySecrets && lock !== "locked" && lock !== "guarded") {
    return {
      lines: [`keys      ${s.environment ? `GitHub could not limit the "${s.environment}" environment to ${s.branch}: your plan or access may not allow it` : "the workflow names no environment"}, so no secret was set where any branch's workflow could read it`],
      todo: ["run shepherd init --allow-repository-secrets to store the key anyway, if you trust everyone who can push"],
    };
  }

  if (lock === "locked") lines.push(`keys      only ${s.branch} can use the "${s.environment}" environment`);
  else if (lock) {
    lines.push(`keys      ${usable ? `the "${s.environment}" environment is not limited to ${s.branch}, so another branch or tag may read its secrets` : `could not create an "${s.environment}" environment limited to ${s.branch}: your plan or access may not allow it, so the secret goes on the repository, where any branch's workflow can read it`}`);
    todo.push(`limit the "${s.environment}" environment to ${s.branch} alone (Settings > Environments > Deployment branches and tags > Selected branches and tags)`);
  }

  const target = ["--repo", s.repo, ...(usable && s.environment ? ["--env", s.environment] : [])];

  for (const { name, value } of s.secrets) {
    if (value && gh(["secret", "set", name, ...target], value).ok) lines.push(`secret    ${name} set on ${s.repo}${usable ? ` in "${s.environment}"` : ""}`);
    else {
      lines.push(`secret    ${name} ${value ? "could not be set" : "is not in your environment"}`);
      todo.push(`gh secret set ${name} ${target.join(" ")}`);
    }
  }

  return { lines, todo };
}
