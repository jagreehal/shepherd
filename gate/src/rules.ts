// Every rule a review reads, loaded in one place: the review and the fingerprint its approval carries use the same read,
// so a later push cannot keep an approval given under other rules.
import { readHouseRules, type HouseRules } from "./house-rules.ts";
import { loadGuidance, readTrusted, ruleFlags, type FetchPinned, type Inherited, type RuleFlags } from "./policy.ts";

export type ReviewRules = { packs: RuleFlags; house: HouseRules; guidance: string; codeowners: string | null; unread: string[] };

export const readCodeowners = (repoRoot: string, ref: string) =>
  [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"].map((f) => readTrusted(repoRoot, f, ref)).find((t) => t !== null) ?? null;

/** The rules for a change to `files`, from `ref`. `unread` names each that did not load: no approval stands without it. */
export function readRules(repoRoot: string, ref: string, trusted: Pick<Inherited, "policy" | "unread">, files: string[], fetchPinned: FetchPinned): ReviewRules {
  const packs = ruleFlags(trusted.policy, files, (rel) => readTrusted(repoRoot, rel, ref), fetchPinned);
  const house = readHouseRules(repoRoot, ref, files);

  return { packs, house, guidance: loadGuidance(repoRoot, ref, house.rules), codeowners: readCodeowners(repoRoot, ref), unread: [...trusted.unread, ...packs.unread, ...house.unread] };
}
