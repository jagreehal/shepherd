// A PR's findings across its reviews, read from their GitHub threads: how many are open, fixed or closed, which came
// back, and what the reviews cost. Garden reads the same record.
import { issueAnchor, type Anchored } from "./inline.ts";
import { isAutomatedComment, isOurs, isOwnBot, NEAR, priorRounds, settled, threadLogin, type FixedFinding, type ReviewRecord, type Thread, type ThreadPlan } from "./github.ts";
import { fixedId, type Combined, type LLMVerdict } from "./reviewer.ts";

/** The line a comment carries when its finding was fixed earlier on the PR. */
export const undoes = (url: string) => `↩️ This undoes the fix for [a finding resolved earlier](${url}).`;

const UNDOES = /^↩️ This undoes the fix for \[/m;

type Rulings = LLMVerdict["threads"];

/** The fixed findings a reviewer ruled open again, each with what was said of it. */
const returned = (fixed: FixedFinding[], rulings: Rulings) =>
  fixed.flatMap(({ url }, i) => {
    const said = rulings.filter((r) => r.status === "open" && r.id.trim() === fixedId(i));

    return said.length ? [{ url, said }] : [];
  });

/**
 * Which returned finding each place reports: one each, the closest first, among places near enough to the `file:line`
 * its evidence opens with. A finding left without one takes a place whose holder can move to another.
 */
function match<T extends { path: string; line: number }>(places: T[], back: ReturnType<typeof returned>) {
  const wanted = back.map(({ url, said }) => {
    const spots = said.flatMap((r) => issueAnchor(r.evidence) ?? []);

    const near = places.flatMap((place) => {
      const away = Math.min(...spots.map((at) => (at.path === place.path ? Math.abs(at.line - place.line) : Infinity)));

      return away <= NEAR ? [{ place, away }] : [];
    }).sort((x, y) => x.away - y.away);

    return { url, near };
  }).sort((x, y) => (x.near[0]?.away ?? Infinity) - (y.near[0]?.away ?? Infinity));

  type Wanted = (typeof wanted)[number];

  const holders = new Map<T, Wanted>();

  const take = (w: Wanted, tried: Set<T>): boolean => {
    const open = w.near.filter(({ place }) => !tried.has(place));
    const free = open.find(({ place }) => !holders.has(place));

    if (free) return !!holders.set(free.place, w);

    return open.some(({ place }) => {
      tried.add(place);

      return take(holders.get(place)!, tried) && !!holders.set(place, w); // SAFETY: no place here is free
    });
  };

  for (const w of wanted) take(w, new Set());

  return new Map([...holders].map(([place, w]) => [place, w.url]));
}

/** Adds the earlier thread's link to the comment that reports each finding that is back. */
export function linkReturned(anchors: Anchored[], fixed: FixedFinding[], rulings: Rulings): Anchored[] {
  const links = match(anchors, returned(fixed, rulings));

  return anchors.map((a) => {
    const url = links.get(a);

    return url ? { ...a, body: `${a.body}\n\n${undoes(url)}`, returns: url } : a;
  });
}

/**
 * A finding ruled back that the review never reports becomes an issue. An approval goes to a person with it, unless it
 * is a coding standard, whose open thread holds the check, or one REVIEW.md waives on its very line. One report covers
 * one finding.
 */
export function reportReturned(outcome: Combined, fixed: FixedFinding[], rulings: Rulings): Combined {
  const { llm } = outcome;
  const places = (findings: string[]) => findings.flatMap((f) => issueAnchor(f) ?? []);

  const missingFrom = (reported: ReturnType<typeof places>) => {
    const back = returned(fixed, rulings);
    const found = new Set(match(reported, back).values());

    return back.filter(({ url }) => !found.has(url));
  };

  const onItsLine = (finding: string) => returned(fixed, rulings).some(({ said }) => said.some((r) => {
    const [at, waived] = [issueAnchor(r.evidence), issueAnchor(finding)];

    return !!at && at.path === waived?.path && at.line === waived.line;
  }));

  const unblocked = [...llm.standards, ...llm.waived.filter((w) => onItsLine(w.finding))].map((s) => s.finding);
  const missing = missingFrom(places([...llm.issues, ...unblocked]));
  const issues = [...llm.issues, ...missing.map(({ url, said }) => said.find((r) => issueAnchor(r.evidence))?.evidence ?? `An earlier finding is back: ${url}`)];

  if (outcome.verdict !== "APPROVE" || !missingFrom(places(unblocked)).length) return { ...outcome, llm: { ...llm, issues } };

  return { verdict: "ESCALATE", llm: { ...llm, issues, reasoning: `The reviewer approved, and also ruled that a finding fixed earlier is back. ${llm.reasoning}`, next_steps: llm.next_steps || "Fix the issues below, or a person approves." } };
}

/** A thread a review of ours opened, whoever wrote in it since. */
const isFinding = (t: Thread, login: string) => t.comments.nodes.slice(0, 1).some((c) => threadLogin(c) === login || isOwnBot(threadLogin(c), c.body));

/** The PR's finding threads in one line, as they stand once this review posts; null while there is nothing but open ones. */
export function findingsLine(threads: Thread[], plan: ThreadPlan, login: string): string | null {
  const ours = threads.filter((t) => isFinding(t, login));
  const count = (state: ReturnType<typeof settled>) => ours.filter((t) => (plan.retire.includes(t.id) ? "fixed" : settled(t)) === state).length;
  const [fixed, closed] = [count("fixed"), count("closed")];
  const back = plan.post.filter((a) => a.returns).length;

  if (!fixed && !closed) return null;

  return `**Finding threads:** ${[`${count("open") + plan.post.length} open${back ? ` (${back} came back)` : ""}`, `${fixed} fixed`, ...(closed ? [`${closed} closed by hand`] : [])].join(" · ")}`;
}

const COST = /<!-- gate-cost:usd=(\d+\.\d+) -->/g;

/** Written on a review whose every model run had a price. */
export const costMarker = (usd: number) => `<!-- gate-cost:usd=${usd.toFixed(6)} -->`;

/** What one review cost, from its own marker, written after the model's text; null when a run had no price. */
const costOf = (body: string) => {
  const usd = [...body.matchAll(COST)].at(-1)?.[1];

  return usd === undefined ? null : Number(usd);
};

/** How a finding's thread ended. `argued`: a person replied in it, or may have in a thread read only in part. */
export type Ending = ReturnType<typeof settled> | "argued";

/** What the reviews did on one PR. `costUsd` is null unless every review had a price. */
export type ReviewLoop = { rounds: number; findings: Record<Ending, number>; returned: number; costUsd: number | null };

/** Whether a reply is a person's. The header marks one automated only from an account that can push: anyone can paste it. */
export const isPersons = (c: { author: string; bot: boolean; body: string }, canPush: (login: string) => boolean) => !c.bot && !(isAutomatedComment(c.body) && canPush(c.author));

/** A thread's comments as `isPersons` reads them; a deleted account reads as "ghost", which can push nowhere. */
export const commentsOf = (t: Thread) => t.comments.nodes.map((c) => ({ author: c.author?.login ?? "ghost", bot: c.author?.__typename === "Bot", body: c.body }));

/** One PR's reviews and findings, counting only what a bot account posted under the gate's marker; null when it has none. */
export function reviewLoop(reviews: ReviewRecord[], threads: Thread[], canPush: (login: string) => boolean = () => false): ReviewLoop | null {
  const ours = reviews.filter((r) => isOurs(r, ""));
  const found = threads.filter((t) => isFinding(t, ""));

  if (!ours.length) return null;
  const findings: ReviewLoop["findings"] = { fixed: 0, closed: 0, argued: 0, open: 0 };

  for (const t of found) {
    const argued = t.comments.totalCount > t.comments.nodes.length || commentsOf(t).slice(1).some((c) => isPersons(c, canPush));

    findings[argued ? "argued" : settled(t)] += 1;
  }

  const costs = ours.map((r) => costOf(r.body));

  return {
    rounds: priorRounds(ours, "", "").length,
    findings,
    returned: found.filter((t) => UNDOES.test(t.comments.nodes[0]!.body)).length, // SAFETY: isFinding holds only for a thread with a comment
    costUsd: costs.reduce<number | null>((sum, c) => (sum === null || c === null ? null : sum + c), 0),
  };
}
