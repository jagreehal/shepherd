// The gardener's evidence: what shepherd did on a repository's recent PRs, read from GitHub (the record,
// never a session), and scored by fixed signals. The `garden` skill turns the scores into skill edits and
// the recurring lens findings into lint-rule proposals.
import { execFileSync } from "node:child_process";
import { z } from "zod";
import { commentsOf, isPersons, reviewLoop, type Ending, type ReviewLoop } from "../gate/src/findings.ts";
import { isAutomatedComment, listReviews, reviewThreads } from "../gate/src/github.ts";

export type Thread = { tag: string; severity: string; path: string; resolved: boolean; humanReplied: boolean };

export type Commit = { sha: string; headline: string; skill: string | null; lens: string | null; fixes: string[]; date: string };

export type PrRecord = {
  number: number;
  headSha?: string;
  title: string;
  state: string;
  threads: Thread[];
  commits: Commit[];
  status: { state: string; description: string; updatedAt: string } | null;
  rounds: number | null;
  /** The author can push to the repository. Only then do the PR's Shepherd-Fixes trailers count. */
  trusted: boolean;
  /** What the review in CI did: null when it has not reviewed the PR. */
  review: ReviewLoop | null;
};

const DAY = 864e5;

type Outcome = "fixed" | "dismissed" | "argued" | "open";

export type Signal = "reverted_fix" | "human_replied" | "round_cap" | "stopped_short" | "loop_stalled" | "churn" | "finding_returned";

const TAG = /\*\*\[(?:convergent: )?([^\]]+)\]\*\*\s*\S+\s*(CRITICAL|HIGH|MEDIUM|LOW|NIT)/;

const ROUND = /\(round (\d+) @/;

/** The lens rules in a finding's tag, `[convergent: a/b + c/d]` giving both. A bare lens name is no rule, and
 * `checks/*` already comes from a tool, so neither is a candidate for a new lint rule. */
const rulesOf = (tag: string) => tag.split(" + ").map((t) => t.trim()).filter((t) => t.includes("/") && !t.startsWith("checks/"));

const isReverted = (commit: Commit, commits: Commit[]) => commits.some((r) => r.headline === `Revert "${commit.headline}"`);

/** True when shepherd left any mark on the PR: a thread, a commit, a status, a swarm summary or a review. */
const touched = (pr: PrRecord) => pr.threads.length > 0 || pr.commits.some((c) => c.skill) || pr.status !== null || pr.rounds !== null || pr.review !== null;

/** True when the local loop worked on the PR: a swarm summary, or a commit from anything but `/fix`, which CI makes. */
const looped = (pr: PrRecord) => pr.rounds !== null || pr.commits.some((c) => c.skill && c.skill !== "fix");

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** How many PRs, their mean rounds, and the share that took one. */
const roundStats = (rounds: number[]) => ({ prs: rounds.length, mean: mean(rounds), oneRound: mean(rounds.map((r) => Number(r === 1))) });

/**
 * Fixed signals per PR shepherd touched, and the lens rules triage fixed (Shepherd-Fixes) on at least `minPrs` PRs. A reply is
 * only `human_replied`: whether it corrected shepherd is the gardener's reading. `loop_stalled` needs a day of
 * silence, so a run in flight never counts.
 */
export function score(all: PrRecord[], minPrs = 3, now = Date.now()) {
  const prs = all.filter(touched);

  const scored = prs.map((pr) => {
    const shepherdCommits = pr.commits.filter((c) => c.skill);
    const reverted = shepherdCommits.filter((c) => isReverted(c, pr.commits));
    const replied = pr.threads.filter((t) => t.humanReplied);
    const lastActivity = Math.max(Date.parse(pr.status?.updatedAt ?? "") || 0, ...shepherdCommits.map((c) => Date.parse(c.date) || 0));
    const final = pr.status?.state === "success" || pr.status?.state === "failure";
    const signals: Signal[] = [];

    if (reverted.length) signals.push("reverted_fix");

    if (replied.length || pr.review?.findings.argued) signals.push("human_replied");

    if ((pr.rounds ?? 0) >= 4) signals.push("round_cap");

    // A refusal or an escalation in CI sets the same status, and is the review working.
    if (pr.status?.state === "failure" && (looped(pr) || !pr.review)) signals.push("stopped_short");

    if (shepherdCommits.length && !final && now - lastActivity > DAY) signals.push("loop_stalled");

    if (shepherdCommits.length > 10) signals.push("churn");

    if (pr.review?.returned) signals.push("finding_returned");

    return {
      number: pr.number,
      title: pr.title,
      signals,
      shepherdCommits: shepherdCommits.length,
      reverted: reverted.map((c) => ({ sha: c.sha, headline: c.headline, skill: c.skill, lens: c.lens })),
      replied: replied.map((t) => `${t.path} [${t.tag}]`),
      threads: { posted: pr.threads.length, open: pr.threads.filter((t) => !t.resolved).length },
      status: pr.status,
      rounds: pr.rounds,
      review: pr.review,
    };
  });

  const reviewed = prs.flatMap((p) => (p.trusted && p.state === "MERGED" && p.rounds ? [p.rounds] : []));

  const rounds = roundStats(reviewed);

  const byRule = new Map<string, { prs: Set<number>; paths: Set<string> }>();

  // Accepted means triage fixed it and said so in a Shepherd-Fixes trailer. Triage also resolves findings it
  // judged wrong, so a resolved thread proves nothing; and a thread a person argued in never counts.
  for (const pr of prs.filter((p) => p.trusted)) {
    const acceptedCommits = pr.commits.filter((c) => !isReverted(c, pr.commits));

    for (const rule of new Set(acceptedCommits.flatMap((c) => c.fixes).flatMap(rulesOf))) {
      const argued = pr.threads.some((t) => t.humanReplied && rulesOf(t.tag).includes(rule));

      if (argued) continue;
      const entry = byRule.get(rule) ?? { prs: new Set(), paths: new Set() };
      entry.prs.add(pr.number);

      for (const t of pr.threads.filter((x) => rulesOf(x.tag).includes(rule))) entry.paths.add(t.path);
      byRule.set(rule, entry);
    }
  }

  const recurring = [...byRule]
    .flatMap(([rule, e]) => (e.prs.size >= minPrs ? [{ rule, prs: [...e.prs].sort((a, b) => a - b), paths: [...e.paths].sort() }] : []))
    .sort((a, b) => b.prs.length - a.prs.length || a.rule.localeCompare(b.rule));

  return { prs: scored, recurring, rounds, outcomes: outcomesOf(prs.filter((p) => p.trusted)), reviews: reviewTotals(prs) };
}

/**
 * The reviews in CI over every PR: how their findings ended, rounds on merged PRs, and what a fixed finding cost. The
 * cost covers only PRs whose every review had a price, the ones with nothing to fix included.
 */
function reviewTotals(prs: PrRecord[]) {
  const reviewed = prs.flatMap((p) => (p.review ? [{ ...p.review, merged: p.state === "MERGED" }] : []));
  const priced = reviewed.flatMap((r) => (r.costUsd === null ? [] : [{ usd: r.costUsd, fixed: r.findings.fixed }]));
  const ended = (ending: Ending) => reviewed.reduce((n, r) => n + r.findings[ending], 0);
  const usd = priced.reduce((n, p) => n + p.usd, 0);
  const fixed = priced.reduce((n, p) => n + p.fixed, 0);

  return {
    prs: reviewed.length,
    findings: { fixed: ended("fixed"), closed: ended("closed"), argued: ended("argued"), open: ended("open") },
    returned: reviewed.reduce((n, r) => n + r.returned, 0),
    rounds: roundStats(reviewed.flatMap((r) => (r.merged && r.rounds ? [r.rounds] : []))),
    cost: { prs: priced.length, usd, perFixedUsd: fixed ? usd / fixed : null },
  };
}

/** Each lens rule's threads by how they ended, noisiest first. Only a rule can match a trailer, so a thread with a bare lens tag is left out. */
function outcomesOf(prs: PrRecord[]) {
  const byRule = new Map<string, Record<Outcome, number>>();

  for (const pr of prs) {
    const fixed = new Set(pr.commits.filter((c) => !isReverted(c, pr.commits)).flatMap((c) => c.fixes).flatMap(rulesOf));

    for (const t of pr.threads) {
      const rules = rulesOf(t.tag);
      const outcome: Outcome = t.humanReplied ? "argued" : !t.resolved ? "open" : rules.some((r) => fixed.has(r)) ? "fixed" : "dismissed";

      for (const rule of rules) {
        const entry = byRule.get(rule) ?? { fixed: 0, dismissed: 0, argued: 0, open: 0 };
        entry[outcome] += 1;
        byRule.set(rule, entry);
      }
    }
  }

  return [...byRule].map(([rule, counts]) => ({ rule, ...counts })).sort((a, b) => b.dismissed + b.argued - a.dismissed - a.argued || a.rule.localeCompare(b.rule));
}

/** Parse one shepherd thread's first comment and its replies; null when the thread is not shepherd's. */
export function parseThread(path: string, resolved: boolean, comments: { author: string; bot: boolean; body: string }[], canPush: (login: string) => boolean): Thread | null {
  const [first, ...replies] = comments;

  if (!first || !isAutomatedComment(first.body)) return null;
  const m = TAG.exec(first.body);

  if (!m) return null;
  const humanReplied = replies.some((c) => isPersons(c, canPush));

  return { tag: m[1]!, severity: m[2]!, path, resolved, humanReplied };
}

/** One commit's shepherd trailers, from its full message. */
export function parseCommit(sha: string, message: string, date = ""): Commit {
  const trailer = (key: string) => new RegExp(`^${key}: (\\S+)`, "m").exec(message)?.[1] ?? null;

  const fixes = [...message.matchAll(/^Shepherd-Fixes: (\S+)/gm)].map((m) => m[1]!);

  return { sha, headline: message.split("\n")[0] ?? "", skill: trailer("Shepherd"), lens: trailer("Shepherd-Lens"), fixes, date };
}

/** An incident whose culprit PR gate approved: the review let a regression through. */
export type Escape = { incident: number; title: string; url: string; pr: number; sha: string; cause: "coverage_gap" | "merge_skew" | null };

const REGRESSED = /Regressed-by: #(\d+) \(([0-9a-f]{7,40})\), gate: approved\b/;

/** The escape an incident issue records, from the lines the incident skill writes; null unless gate approved the culprit. */
export function parseEscape(issue: { number: number; title: string; url: string; body: string }): Escape | null {
  if (!issue.body.includes("<!-- shepherd-incident:")) return null;
  const m = REGRESSED.exec(issue.body);

  if (!m) return null;
  const cause = /^`?Coverage gap: /m.test(issue.body) ? "coverage_gap" : /^`?Merge skew: /m.test(issue.body) ? "merge_skew" : null;

  return { incident: issue.number, title: issue.title, url: issue.url, pr: Number(m[1]), sha: m[2]!, cause };
}

export const roundsOf = (summaryBody: string | undefined) => (summaryBody ? Number(ROUND.exec(summaryBody)?.[1] ?? 0) || null : null);

const gh = (args: string[]) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }); // stderr rides on the thrown error

const PrList = z.array(z.object({ number: z.number(), title: z.string(), state: z.string(), headRefOid: z.string(), author: z.object({ login: z.string() }) }));

const Permission = z.object({ permission: z.string() });

const Commits = z.array(z.object({ sha: z.string(), commit: z.object({ message: z.string(), committer: z.object({ date: z.string() }).nullable() }) }));

const Statuses = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string(), description: z.string().nullable(), updated_at: z.string() })) });

const Comments = z.array(z.object({ body: z.string(), user: z.object({ login: z.string(), type: z.string() }).nullable() }));

const Issues = z.array(z.object({ number: z.number(), title: z.string(), url: z.string(), body: z.string() }));

/** Incidents updated since `since` whose culprit PR gate approved. */
export function collectEscapes(repo: string, since: string): Escape[] {
  const issues = Issues.parse(JSON.parse(gh(["issue", "list", "-R", repo, "--label", "incident", "--state", "all", "--search", `updated:>=${since}`, "--limit", "100", "--json", "number,title,url,body"])));

  return issues.flatMap((i) => parseEscape(i) ?? []);
}

/** Read shepherd's record on the PRs updated since `since` (YYYY-MM-DD). */
export function collect(repo: string, since: string): PrRecord[] {
  const prs = PrList.parse(JSON.parse(gh(["pr", "list", "-R", repo, "--state", "all", "--search", `updated:>=${since}`, "--limit", "100", "--json", "number,title,state,headRefOid,author"])));
  const canPush = new Map<string, boolean>();

  const trusted = (login: string) => {
    if (!canPush.has(login)) {
      let permission = "none";

      try {
        permission = Permission.parse(JSON.parse(gh(["api", `repos/${repo}/collaborators/${login}/permission`]))).permission;
      } catch {
        // Not a collaborator, or the token cannot say: treat as untrusted.
      }

      canPush.set(login, ["admin", "maintain", "write"].includes(permission));
    }

    return canPush.get(login) === true;
  };

  // Anyone can paste the header on a public PR, so shepherd's marks count only from a bot or an account that can push.
  const canPost = (login: string | undefined, bot: boolean) => bot || (login !== undefined && trusted(login));

  return prs.map((pr) => {
    const found = reviewThreads(repo, pr.number, process.cwd());

    const threads = found.filter((t) => canPost(t.comments.nodes[0]?.author?.login, t.comments.nodes[0]?.author?.__typename === "Bot")).flatMap((t) => parseThread(t.path, t.isResolved, commentsOf(t), trusted) ?? []);

    const commits = Commits.parse(JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/pulls/${pr.number}/commits`])).flat()).map((c) => parseCommit(c.sha, c.commit.message, c.commit.committer?.date ?? ""));

    const status = Statuses.parse(JSON.parse(gh(["api", `repos/${repo}/commits/${pr.headRefOid}/status`]))).statuses.find((s) => s.context === "shepherd");
    const summary = Comments.parse(JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/issues/${pr.number}/comments`])).flat()).find((c) => c.body.includes("<!-- shepherd-swarm-summary -->") && canPost(c.user?.login, c.user?.type === "Bot"));

    return { number: pr.number, headSha: pr.headRefOid, title: pr.title, state: pr.state, threads, commits, status: status ? { state: status.state, description: status.description ?? "", updatedAt: status.updated_at } : null, rounds: roundsOf(summary?.body), trusted: trusted(pr.author.login), review: reviewLoop(listReviews(repo, pr.number, process.cwd()), found, trusted) };
  });
}
