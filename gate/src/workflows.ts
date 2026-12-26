// The workflow templates as `gate init` writes them, and the choices read back from one already installed.
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SHEPHERD_VERSION } from "./policy.ts";

/** Clouds a job signs in to with its GitHub identity in place of a stored key. Each has a `--<name>-oidc` flag and `#<name>-oidc ` template lines. */
export const SIGN_INS = ["aws", "anthropic", "vertex"] as const;

export type SignIn = (typeof SIGN_INS)[number];

/** The line only a workflow with that sign-in has. */
const SIGNED_IN: Record<SignIn, RegExp> = {
  aws: /^\s*(?:- )?uses: aws-actions\/configure-aws-credentials@/m,
  anthropic: /^\s*ANTHROPIC_FEDERATION_RULE_ID:/m,
  vertex: /^\s*(?:- )?uses: google-github-actions\/auth@/m,
};

const JobEnvironment = z.union([z.string(), z.object({ name: z.string() }).transform((e) => e.name)]);

const InstalledJobs = z.object({ jobs: z.record(z.string(), z.object({ environment: JobEnvironment.optional() }).loose()) }).loose();

/** The environment a workflow's job runs in, read as YAML: `environment: "ai-review"` and `{ name: … }` both count. */
const environmentOf = (workflow: string) => Object.values(InstalledJobs.parse(parseYaml(workflow)).jobs).find((j) => j.environment)?.environment;

/** The GitHub environment a new workflow's review job runs in: the one place the model key is stored. */
export const REVIEW_ENVIRONMENT = "shepherd";

/** The choices an installed workflow was written with, so `gate init --upgrade` keeps them on today's template. */
export function workflowChoices(installed: string) {
  return {
    signIns: SIGN_INS.filter((s) => SIGNED_IN[s].test(installed)),
    environment: environmentOf(installed),
    region: /vars\.AWS_REGION \|\| '([a-z0-9-]+)'/.exec(installed)?.[1],
    statusApp: /^\s*uses: actions\/create-github-app-token@/m.test(installed),
  };
}

/**
 * A workflow template as `gate init` writes it: pinned to this gate, with OIDC or the GitHub App that signs the check
 * turned on, and the review job in a GitHub environment when asked. An environment's secrets reach only the jobs that
 * name it, so the model key stays out of every other workflow. The App's key lives there too, so settle joins it.
 */
export function installWorkflow(template: string, o: { signIns?: SignIn[]; environment?: string; region?: string; statusApp?: boolean } = {}): string {
  if (o.environment !== undefined && !/^[\w.-]+$/.test(o.environment)) throw new Error(`--environment: not a GitHub environment name: ${o.environment}`);

  if (o.region !== undefined && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(o.region)) throw new Error(`--region: not an AWS region: ${o.region}`);
  // The OIDC step runs before gate reads its policy, so it gets the region written in, under the variable.
  const regional = o.region ? template.replace("aws-region: ${{ vars.AWS_REGION }}", `aws-region: \${{ vars.AWS_REGION || '${o.region}' }}`) : template;
  // A SHEPHERD_VERSION repository variable overrides the pin, so a bump needs no workflow edit.
  const pinned = regional.replace(/^(\s*SHEPHERD_VERSION: )(?:\$\{\{ vars\.SHEPHERD_VERSION \|\| '[^']*' \}\}|\S+)/m, (_, lead: string) => `${lead}\${{ vars.SHEPHERD_VERSION || '${SHEPHERD_VERSION}' }}`);
  const signed = o.statusApp ? pinned.replace(/^(\s*)#status-app /gm, "$1").replace(/^ {4}needs: review$/m, "    needs: [review, pending]") : pinned;
  // `deployment: false`: the environment's secrets without a deployment record for every review.
  const placed = o.environment ? signed.replace(o.statusApp ? /^( {4}runs-on: .*\n)/gm : /^( {4}runs-on: .*\n)/m, `$1    environment: { name: ${o.environment}, deployment: false } # its secrets hold the keys\n`) : signed;

  if (!o.signIns?.length) return placed;

  return placed.replace(new RegExp(`^(\\s*)#(?:(?:${o.signIns.join("|")})-)?oidc `, "gm"), "$1");
}
