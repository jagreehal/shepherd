// Approval retention: keep an approval when a push left everything it rested on as it was (typical case: merging a
// base that touched none of the PR's files).
//
// The proof is the `shepherd` check on the head that was reviewed: it carries the fingerprint of what the review read,
// set by whoever signs the check. A review's text only says which head to look at. Fail closed on anything ambiguous:
// an empty or binary diff, GitHub errors, a check without a fingerprint, a failed gate, or a PR that moved.
import { createHash } from "node:crypto";
import { isOurs, listReviews, reviewedShas, shepherdCheck, unchanged, type PR, type ReviewRecord, type SignedCheck } from "./github.ts";
import type { Policy } from "./policy.ts";
import type { ReviewRules } from "./rules.ts";

const BINARY_MARKER_RE = /^Binary files\b.*differ$/m;

/**
 * What an approval rests on: the PR's own diff, and the policy, rules and version it was read with. A base merge that
 * leaves every file the PR touches alone keeps it; one that edits such a file changes its blob ids, since the base edit
 * can change what the PR's code does. Null for a diff that does not show the whole change, a rule that did not load, or
 * a policy that reads CI test evidence: each head has its own, and the review of this one read another's.
 */
export function fingerprint(diff: string, version: string, policy: Policy, rules: ReviewRules): string | null {
  if (!diff.trim() || BINARY_MARKER_RE.test(diff) || rules.unread.length || policy.stories) return null;

  return createHash("sha256").update(JSON.stringify([diff, version, policy, rules])).digest("hex");
}

/** The head our newest review covered, when it is not `headSha`: the one whose check may carry an approval over. */
export function earlierHead(reviews: ReviewRecord[], headSha: string, botLogin: string): string | null {
  const head = reviews.filter((r) => isOurs(r, botLogin)).flatMap((r) => reviewedShas(r)?.head ?? []).at(-1);

  return head && head !== headSha ? head : null;
}

/** The fingerprint on a check that says a review approved its head. A person's approval of an escalation is for that head alone. */
export const approvedBasis = (check: SignedCheck | undefined) =>
  check?.description?.startsWith("approved;") ? (/#reviewed=([0-9a-f]{64})$/.exec(check.target_url ?? "")?.[1] ?? null) : null;

export type RetentionResult =
  | { kept: true; from: string; basis: string; pr: PR }
  | { kept: false; reason: "not_posting" | "check_failed" | "rereview_requested" | "withdrawn" | "no_standing" | "diff_or_rules_changed" | "gates_failed" | "pr_moved" };

const github = {
  earlierHead: (pr: PR, botLogin: string, cwd: string) => earlierHead(listReviews(pr.repo, pr.number, cwd), pr.headSha, botLogin),
  shepherdCheck,
  unchanged,
};

/**
 * Keep an approval only when the live PR has the fingerprint its check carries, every gate passes against today's
 * trusted policy, and, checked last, the PR still matches what was checked. `signer` is the login the check must come
 * from; with none, the caller verifies it: in CI only the settle job knows the GitHub App's.
 */
export function tryRetainApproval(pr: PR, botLogin: string, cwd: string, now: { basis: () => string | null; gatesPass: () => boolean; signer?: string }, deps = github): RetentionResult {
  const from = deps.earlierHead(pr, botLogin, cwd);
  const check = from ? deps.shepherdCheck(pr.repo, from, cwd) : undefined;
  const basis = approvedBasis(check);

  if (!from || !basis || (now.signer && check?.creator?.login !== now.signer)) return { kept: false, reason: "no_standing" };

  if (now.basis() !== basis) return { kept: false, reason: "diff_or_rules_changed" };

  // The same diff says nothing about a new CHANGES_REQUESTED, or a conflict.
  if (!now.gatesPass()) return { kept: false, reason: "gates_failed" };

  // Last, because every check above read state that a push or retarget can change.
  if (!deps.unchanged(pr, cwd)) return { kept: false, reason: "pr_moved" };

  return { kept: true, from, basis, pr };
}
