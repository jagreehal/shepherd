// `shepherd gate fix`: gathers what a fix run reads from GitHub and hands over its patch. The model's side is in fix.ts.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ghFetch, loadPolicy as loadTeamPolicy } from "../../src/config.ts";
import { readCi } from "./ci.ts";
import { setting } from "./config.ts";
import { fixFindings, makeChange } from "./fix.ts";
import { addWorktree } from "./git-safe.ts";
import { AUTOMATED_HEADER, fetchIssue, fetchPR, filesPeopleHold, GH_CREDENTIALS, openFindings, reviewThreads, type PR } from "./github.ts";
import { houseRulesPrompt, readHouseRules, rulesBeyond } from "./house-rules.ts";
import { summarizeRun } from "./llm.ts";
import { addedSecrets, CONFIG_FILE, readTrusted, sensitiveAreas, type Policy } from "./policy.ts";
import { scrub } from "./redact.ts";
import { unreadRules, type Backend } from "./reviewer.ts";
import { inert, oneLine } from "./untrusted-text.ts";

/** What the command line gives a fix run. `me` is the login Shepherd's findings post under. */
export type FixRun = {
  repoRoot: string;
  me: string;
  json: string | undefined;
  handoff: boolean;
  verbose: boolean;
  git: (...args: string[]) => string;
  trustedPolicy: (ref: string) => { policy: Policy; backends: Backend[]; summary: string };
  fetchRefs: (pr: PR) => void;
};

/** What a fix run hands over until it finishes. */
const UNFINISHED = "The fix did not finish, and nothing was pushed.";

/**
 * What a fix run made: a patch on stdout, or with its notes under --json. It writes nothing to GitHub and nothing to this
 * checkout. `threads` are the findings it fixed: the job that pushes reads them again, for a person who has since replied.
 */
async function handOver(o: FixRun, head: string, notes: string, patch = "", threads: string[] = []): Promise<void> {
  console.error(scrub(notes));

  if (o.json) writeFileSync(o.json, JSON.stringify({ header: AUTOMATED_HEADER, head, notes: scrub(notes), patch, threads }, null, 2));
  else await Bun.write(Bun.stdout, patch); // whole before the process exits: a pipe takes a long patch in parts
}

/** The models and limits a fix runs under, from the default branch. `off` says why the policy lets nothing be pushed. */
function fixerFor(o: FixRun, ref: string) {
  const { backends, summary, policy } = o.trustedPolicy(ref);
  const backend = backends[0]!;
  const modelOf = (b: Backend) => (b === "api" ? setting("model") : b);
  const second = backends.slice(1).find((b) => b !== "claude" && b !== "codex") ?? backend;
  const areaOf = sensitiveAreas(policy);

  if (backend === "claude" || backend === "codex") throw new Error(`the fixer needs a model with an API key, not the ${backend} backend: set review.model`);
  const team = loadTeamPolicy((rel) => readTrusted(o.repoRoot, rel, ref), ghFetch, null);

  return {
    policy,
    summary,
    modelId: modelOf(backend),
    judgeId: modelOf(second),
    off: o.handoff && team.fixes.value.mode !== "push" ? `\`fixes.mode\` is \`${team.fixes.value.mode}\` in \`${CONFIG_FILE}\` on the default branch, so nothing was pushed. Set it to \`push\` to use \`/fix\`.` : null,
    refuse: (p: string) => {
      if (team.escalate?.value.paths.some((g) => new Bun.Glob(g).match(p))) return team.escalate.value.reason ?? "the policy escalates it";
      const area = areaOf(p);

      return area && `it is in a sensitive area (${area})`;
    },
  };
}

/** `shepherd gate fix <pr>`: a patch for shepherd's open findings on the PR, and for the CI jobs that failed on its head. */
export async function fixPR(o: FixRun, number: number): Promise<void> {
  if (o.json) await handOver(o, "", UNFINISHED);
  const target = fetchPR(number, o.repoRoot, [o.me]);

  if (target.isFork) return handOver(o, "", "A fork's branch is its author's to push to, so nothing was fixed.");

  if (addedSecrets(target.diff).length) return handOver(o, "", "A credential is in this change, so no model read it and nothing was fixed. Remove it first.");
  o.fetchRefs(target);
  const ref = `origin/${target.defaultBranch}`;
  const fixer = fixerFor(o, ref);

  if (fixer.off) return handOver(o, "", fixer.off);
  // One read decides both: a thread someone has joined is no finding to fix, and its file is theirs.
  const threads = reviewThreads(target.repo, number, o.repoRoot);
  const findings = openFindings(threads, [o.me]);
  const theirs = filesPeopleHold(threads, o.me);
  const failures = readCi(target.repo, target.headSha, fixer.policy.reviewer_checks, o.repoRoot).filter((c) => c.failed && c.log);

  if (!findings.length && !failures.length) return handOver(o, "", "No finding of shepherd's is open here and no failed CI job has a log to read, so there was nothing to fix. Threads a person wrote in are left to people.");

  console.error(fixer.summary);
  const house = readHouseRules(o.repoRoot, ref, target.files.map((x) => x.filename));

  if (house.unread.length) return handOver(o, "", `${unreadRules(house.unread)} Nothing was fixed without them.`);
  const dir = mkdtempSync(path.join(tmpdir(), "gate-fix-"));

  addWorktree(o.repoRoot, dir, target.headSha);

  try {
    const fixed = await fixFindings({
      checkout: dir,
      findings,
      failures,
      diff: target.diff,
      houseRules: houseRulesPrompt(house.rules),
      rulesFor: rulesBeyond(o.repoRoot, ref, house.rules),
      refuse: (p) => (theirs.has(p) ? "an open thread there has a person in it" : fixer.refuse(p)),
      modelId: fixer.modelId,
      judgeId: fixer.judgeId,
      session: `fix-${number}-${target.headSha}`,
      verbose: o.verbose,
    });

    for (const run of fixed.runs) console.error(`fixer run: ${summarizeRun(run)}`);
    await handOver(o, target.headSha, fixed.findings.map((x) => `- **${x.status === "fixed" ? "Fixed" : "Left for you"}**, ${inert(oneLine(x.path, 200))}: ${inert(oneLine(x.note, 600))}`).join("\n"), fixed.patch, fixed.findings.flatMap((x) => (x.status === "fixed" && x.id ? [x.id] : [])));
  } finally {
    o.git("worktree", "remove", "--force", dir);
  }
}

/** `shepherd gate fix <issue> --ask <comment>`: a patch on the default branch for what the issue asks. */
export async function fixIssue(o: FixRun, number: number, asked: string): Promise<void> {
  if (o.json) await handOver(o, "", UNFINISHED);
  const { defaultBranch, title, body } = fetchIssue(number, o.repoRoot);
  const ref = `origin/${defaultBranch}`;

  o.git(...GH_CREDENTIALS, "fetch", "-q", "origin", `+refs/heads/${defaultBranch}:refs/remotes/${ref}`);
  const fixer = fixerFor(o, ref);

  if (fixer.off) return handOver(o, "", fixer.off);
  console.error(fixer.summary);
  const house = readHouseRules(o.repoRoot, ref, []);

  if (house.unread.length) return handOver(o, "", `${unreadRules(house.unread)} Nothing was changed without them.`);
  const head = o.git("rev-parse", ref);
  const dir = mkdtempSync(path.join(tmpdir(), "gate-fix-"));

  addWorktree(o.repoRoot, dir, head);

  try {
    const made = await makeChange({ checkout: dir, title, body, asked: scrub(asked), houseRules: houseRulesPrompt(house.rules), rulesFor: rulesBeyond(o.repoRoot, ref, house.rules), refuse: fixer.refuse, modelId: fixer.modelId, judgeId: fixer.judgeId, session: `fix-${number}-${head}`, verbose: o.verbose });

    for (const run of made.runs) console.error(`fixer run: ${summarizeRun(run)}`);
    await handOver(o, head, inert(oneLine(made.note, 2000)), made.patch);
  } finally {
    o.git("worktree", "remove", "--force", dir);
  }
}
