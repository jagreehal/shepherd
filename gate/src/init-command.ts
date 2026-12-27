// `shepherd gate init`: setup in the working tree. It reviews nothing and calls no model.
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { setting } from "./config.ts";
import { keyEnvFor, parseModelId } from "./llm.ts";
import { CONFIG_FILE, DEFAULTS_DIR, hasReview, parsePolicy, policyWithSettings, shepherdModel, type Policy } from "./policy.ts";
import { catalogPrice } from "./prices.ts";
import { installWorkflow, REVIEW_ENVIRONMENT, workflowChoices, type SignIn } from "./workflows.ts";

export type InitOptions = { signIns: SignIn[]; "ci-fix": boolean; "status-app": boolean; strict: boolean; upgrade: boolean; environment?: string | undefined; model?: string | undefined; region?: string | undefined };

/** The one field setup reads from a gate policy already in the working tree. */
const PolicyModel = z.object({ model: z.string().optional() }).loose();

/** "+a −r lines": how far an upgraded file moved, counting lines as a multiset (order ignored). */
function lineDiff(before: string, after: string): string {
  const count = (text: string) => text.split("\n").reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const [a, b] = [count(before), count(after)];
  const extra = (x: Map<string, number>, y: Map<string, number>) => [...x].reduce((n, [l, k]) => n + Math.max(0, k - (y.get(l) ?? 0)), 0);

  return `+${extra(b, a)} −${extra(a, b)} lines`;
}

/** What to set before the first review: the model's key, or the variables its sign-in reads. */
function credentials(model: string, signIns: SignIn[], environment: string | undefined): string {
  const where = environment ? ` in the "${environment}" GitHub environment` : "";
  const subject = `repo:<owner>/<repo>${environment ? `:environment:${environment}` : ":ref:refs/heads/<default branch>"}`;
  const { provider } = parseModelId(model);

  if (provider === "vertex") return `${signIns.includes("vertex") ? "" : "run `shepherd workflows --upgrade --vertex-oidc`, "}set provider.vertex_project under review: in ${CONFIG_FILE} and the GCP_WORKLOAD_IDENTITY_PROVIDER variable${where}, naming a provider that trusts ${subject}`;

  if (provider === "anthropic" && signIns.includes("anthropic")) return `set the ANTHROPIC_FEDERATION_RULE_ID and ANTHROPIC_ORGANIZATION_ID variables${where}, for a rule at https://platform.claude.com/keys/workload-identity that matches ${subject}`;

  if (signIns.includes("aws")) return `set the AWS_ROLE_ARN variable, naming a role that can invoke Bedrock and trusts ${subject}`;

  return `add your provider key as the ${keyEnvFor(model)} secret${where}`;
}

/** Writes the review workflows and its policy into the repository at `repoRoot`, keeping what is there unless `--upgrade` asks for today's templates. */
export async function init(repoRoot: string, opts: InitOptions): Promise<void> {
  // Setup, not review: the working tree names the key, since the default branch has not seen it yet. Same order as a
  // review, after --model: SHEPHERD_MODEL, then the gate policy's `model:`, then the loop's models.loop, then the default.
  const local = (rel: string) => (existsSync(path.join(repoRoot, rel)) ? readFileSync(path.join(repoRoot, rel), "utf8") : null);
  const config = local(CONFIG_FILE);
  // The reviewer's policy: review: in config.yml, else an older gate.yml.
  const inConfig = config !== null && hasReview(config);
  const policyText = inConfig ? (PolicyModel.safeParse(parseYaml(config).review).success ? config : null) : local(".shepherd/gate.yml");
  const policyModel = inConfig ? PolicyModel.safeParse(parseYaml(config).review ?? {}).data?.model : PolicyModel.safeParse(parseYaml(policyText ?? "") ?? {}).data?.model;
  // SAFETY: shepherdModel reads only `model` and `policyFiles` from the policy, and both are optional.
  const model = opts.model ?? (process.env.SHEPHERD_MODEL?.trim() || undefined) ?? policyModel ?? shepherdModel({} as Policy, local).model ?? setting("model");
  // A new policy gets today's list price for that model, dated, so the $ budget works from the first review.
  const policyExists = inConfig || existsSync(path.join(repoRoot, ".shepherd/gate.yml"));
  const priced = policyExists ? null : await catalogPrice(model);

  // Existing files are kept: the repo's policy is the repo's. --upgrade rewrites the workflows only, from this
  // gate's templates, keeping the environment, OIDC and region each was written with unless a flag changes one.
  // The policy goes under review: in the one config file, comments and all. A repository keeps its own; --upgrade moves
  // an older gate.yml in, and removes it only once config.yml holds every line of it.
  const legacyPolicy = path.join(repoRoot, ".shepherd/gate.yml");

  const withReview = (policy: string) => {
    const block = `review:\n${policy.split("\n").filter((l) => !l.startsWith("# yaml-language-server") && l.trim() !== "---").map((l) => (l ? `  ${l}` : l)).join("\n").trimEnd()}\n`;

    return config === null ? block : `${config.trimEnd()}\n\n${block}`;
  };

  const writeReview = (text: string) => {
    mkdirSync(path.join(repoRoot, ".shepherd"), { recursive: true });
    writeFileSync(path.join(repoRoot, CONFIG_FILE), text);
  };

  if (inConfig) console.log(`kept    review: in ${CONFIG_FILE}`);
  else if (existsSync(legacyPolicy) && opts.upgrade) {
    const moved = withReview(readFileSync(legacyPolicy, "utf8"));

    // Parse the moved policy before anything is written: one that does not read back leaves both files as they were.
    parsePolicy(moved, CONFIG_FILE, ["review"]);
    writeReview(moved);
    unlinkSync(legacyPolicy);
    console.log(`moved   .shepherd/gate.yml to review: in ${CONFIG_FILE}`);
  } else if (existsSync(legacyPolicy)) console.log(`kept    .shepherd/gate.yml: run \`shepherd gate init --upgrade\` to move it under review: in ${CONFIG_FILE}`);
  else {
    writeReview(withReview(policyWithSettings(readFileSync(opts.strict ? path.join(DEFAULTS_DIR, "templates/policy-strict.yml") : path.join(DEFAULTS_DIR, ".shepherd/gate.yml"), "utf8"), { model: opts.model, region: opts.region, pricing: priced ? { [priced.key]: priced.price } : undefined })));
    console.log(`${config === null ? "created" : "added  "} review: in ${CONFIG_FILE}`);
  }

  for (const rel of [".shepherd/review-guidance.md", ".github/workflows/shepherd.yml"]) {
    const dest = path.join(repoRoot, rel);
    // The one workflow is shepherd's, at the bundle root; the policy defaults are the gate's.
    const src = rel.startsWith(".github") ? path.join(DEFAULTS_DIR, "..", "templates", "shepherd.yml") : path.join(DEFAULTS_DIR, rel);
    const workflow = rel.startsWith(".github");

    if (existsSync(dest) && !(workflow && opts.upgrade)) {
      console.log(`kept    ${rel}${workflow ? " (exists): run `shepherd gate init --upgrade` to update it" : ""}`);
      continue;
    }

    if (existsSync(dest)) {
      const before = readFileSync(dest, "utf8");
      const was = workflowChoices(before);
      const after = installWorkflow(readFileSync(src, "utf8"), { signIns: [...new Set([...was.signIns, ...opts.signIns])], environment: opts.environment ?? was.environment ?? REVIEW_ENVIRONMENT, region: opts.region ?? was.region, statusApp: opts["status-app"] || was.statusApp });

      if (after !== before) writeFileSync(dest, after);
      console.log(after === before ? `current ${rel}` : `upgraded ${rel} (${lineDiff(before, after)})`);

      if (/vars\.(OPENAI_COMPATIBLE_BASE_URL|ANTHROPIC_BASE_URL|OTEL_EXPORTER_OTLP_ENDPOINT)/.test(before)) console.log("moved   endpoints to the policy: if you set the OPENAI_COMPATIBLE_BASE_URL, ANTHROPIC_BASE_URL or OTEL_EXPORTER_OTLP_ENDPOINT variable, write its value as provider.base_url, provider.anthropic_base_url or telemetry.endpoint under review: in .shepherd/config.yml");
      continue;
    }

    mkdirSync(path.dirname(dest), { recursive: true });

    if (rel.startsWith(".github")) writeFileSync(dest, installWorkflow(readFileSync(src, "utf8"), { signIns: opts.signIns, environment: opts.environment ?? REVIEW_ENVIRONMENT, region: opts.region, statusApp: opts["status-app"] }));
    else copyFileSync(src, dest);
    console.log(`created ${rel}`);
  }

  // The trigger starts shepherd.yml, so it goes beside one that can be started: a kept older workflow starts itself.
  const installed = readFileSync(path.join(repoRoot, ".github/workflows/shepherd.yml"), "utf8");
  const { environment, signIns, region, statusApp } = workflowChoices(installed);
  const trigger = ".github/workflows/shepherd-trigger.yml";

  if (/^ {2}workflow_dispatch:/m.test(installed)) {
    const before = local(trigger);
    const after = readFileSync(path.join(DEFAULTS_DIR, "..", "templates", "shepherd-trigger.yml"), "utf8");

    if (before === null || opts.upgrade) writeFileSync(path.join(repoRoot, trigger), after);
    console.log(before === null ? `created ${trigger}` : before === after ? `current ${trigger}` : opts.upgrade ? `upgraded ${trigger} (${lineDiff(before, after)})` : `kept    ${trigger} (exists): run \`shepherd gate init --upgrade\` to update it`);
  }

  // `/fix` is asked for once; later upgrades keep it current.
  const fixer = ".github/workflows/shepherd-fix.yml";
  const had = local(fixer);

  if (had === null ? opts["ci-fix"] : true) {
    // Both jobs hold a key the environment guards, as the App's do.
    const after = installWorkflow(readFileSync(path.join(DEFAULTS_DIR, "..", "templates", "shepherd-fix.yml"), "utf8"), { environment, signIns, region, statusApp: true });

    if (had === null || opts.upgrade) writeFileSync(path.join(repoRoot, fixer), after);
    console.log(had === null ? `created ${fixer}` : had === after ? `current ${fixer}` : opts.upgrade ? `upgraded ${fixer} (${lineDiff(had, after)})` : `kept    ${fixer} (exists): run \`shepherd gate init --upgrade\` to update it`);

    if (had === null) console.log(`\n\`/fix\` pushes as your GitHub App: give it Contents write on this repository, and set the SHEPHERD_APP_CLIENT_ID variable and the SHEPHERD_APP_PRIVATE_KEY secret${environment ? ` in the "${environment}" GitHub environment` : ""}. It runs once fixes.mode is push in ${CONFIG_FILE}.`);
  }

  // Workflows from before shepherd was one reviewer: shepherd.yml does their work now, and two reviewers would post.
  const legacy = ["shepherd-gate.yml", "shepherd-gate-edited.yml", "shepherd-gate-actions.yml", "shepherd-incident.yml", "shepherd-audit.yml"].filter((f) => existsSync(path.join(repoRoot, ".github/workflows", f)));

  if (legacy.length) console.log(`\nDelete ${legacy.map((f) => `.github/workflows/${f}`).join(", ")}: .github/workflows/shepherd.yml replaces ${legacy.length === 1 ? "it" : "them"}.`);

  const where = environment ? ` in the "${environment}" GitHub environment` : "";

  console.log(`\nNext: ${credentials(model, signIns, environment)}, then merge. The model is SHEPHERD_MODEL, else review.model, else models.loop, in .shepherd/config.yml; every other setting lives under review: there. Run \`shepherd gate config\` to see what is in effect.`);

  if (priced) console.log(`Priced ${priced.key} at $${priced.price.inputPer1M} in / $${priced.price.outputPer1M} out per 1M tokens (${priced.price.source}, ${priced.price.as_of}) in .shepherd/config.yml: edit it to your region's or contract's rate.`);
  else if (!policyExists) console.log(`No list price found for ${model}: add one under review.pricing in .shepherd/config.yml (with as_of and source), or the $ budget stays inactive and only the token ceiling applies.`);

  if (environment) console.log(`The "${environment}" environment should allow only the default branch, so no other branch's workflow can read the key. \`shepherd init\` sets that up; \`shepherd doctor\` checks it.`);

  if (statusApp) console.log(`The check is signed by your GitHub App: install one with Commit statuses write on this repository, then set the SHEPHERD_APP_CLIENT_ID variable and the SHEPHERD_APP_PRIVATE_KEY secret${where}, and make the branch rule's "shepherd" check expect that App.`);
  console.log(`\nThe gate reads its policy from the default branch, so whoever can merge there decides what it approves. Suggested .github/CODEOWNERS entries (replace @your-team):\n\n/.shepherd/  @your-team\n/.github/   @your-team\n\nThen turn on "Require review from Code Owners" for the default branch.\n`);
  console.log("Optional alerts: add the SHEPHERD_NOTIFY_WEBHOOK secret (Slack or any JSON endpoint) for refused, escalated and failed reviews.");
}
