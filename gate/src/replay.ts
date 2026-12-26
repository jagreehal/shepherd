// `shepherd gate replay`: where the policy would have sent pull requests that already merged. No model, nothing posted.
import type { Gate } from "./policy.ts";
import { denial } from "./policy.ts";
import { oneLine } from "./untrusted-text.ts";

export type Merged = { number: number; title: string; body: string };

export type Replayed = { number: number; title: string; failed: Gate[] };

/** Merged pull requests a later merged one reverted, by number. GitHub's Revert button writes `Reverts owner/repo#12`. */
export function reverted(merged: Merged[], repo: string): Map<number, number> {
  return new Map(
    merged.flatMap((m) => {
      const [, at, of] = /^Reverts ([\w.-]+\/[\w.-]+)?#(\d+)\s*$/m.exec(m.body) ?? [];

      return of && (!at || at.toLowerCase() === repo.toLowerCase()) ? [[Number(of), m.number] as const] : [];
    }),
  );
}

const ROUTES = { review: "go to the model review, which may approve them", person: "need a person", refused: "are refused before any review" };

const routeOf = (failed: Gate[]): keyof typeof ROUTES => (!failed.length ? "review" : denial(failed).verdict === "ESCALATE" ? "person" : "refused");

// The tier repeats the deny list's reason, so it counts only when it is the one gate that failed.
const reasons = (failed: Gate[]) => (failed.length > 1 ? failed.filter((g) => g.gate !== "tier") : failed);

/** One line per pull request, the totals by route, then the reverted ones: what the policy let past is the case for a new rule. */
export function replayReport(rows: Replayed[], undone: Map<number, number>): string {
  const lines = rows.map((r) => `#${r.number}  ${routeOf(r.failed).padEnd(7)}  ${oneLine(r.title, 60)}${r.failed.length ? `: ${oneLine(reasons(r.failed).map((g) => g.message).join("; "), 160)}` : ""}`);

  const totals = (["review", "person", "refused"] as const).flatMap((route) => {
    const sent = rows.filter((r) => routeOf(r.failed) === route);
    const gates = new Map<string, number>();

    for (const g of sent.flatMap((r) => reasons(r.failed))) gates.set(g.gate, (gates.get(g.gate) ?? 0) + 1);

    return sent.length ? [`  ${String(sent.length).padStart(3)} ${ROUTES[route]}${gates.size ? ` (${[...gates].map(([g, n]) => `${g} ${n}`).join(", ")})` : ""}`] : [];
  });

  const back = rows.flatMap((r) => (undone.has(r.number) ? [`  #${r.number}, by #${undone.get(r.number)}: ${routeOf(r.failed)}`] : []));

  return [
    ...lines,
    "",
    `${rows.length} merged pull request(s), read without a model:`,
    ...totals,
    ...(back.length ? ["", "Reverted later. One marked `review` had no rule asking for a person: consider a `deny` category for its paths.", ...back] : []),
  ].join("\n");
}
