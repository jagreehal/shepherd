// Pins a finding to the line it names. GitHub takes a review comment on a line inside a diff hunk, so gate checks each
// anchor against the diff before sending it. The review body lists every issue, anchored or not.
import path from "node:path";
import type { OpenFinding, Ruling, Verdict } from "./github.ts";
import { STANDARDS_FILE, type HouseRule } from "./house-rules.ts";
import { type Combined, diffSectionPath, findingId, type LLMVerdict } from "./reviewer.ts";

/** A finding on a line of the head's side of the diff. `returns`: the thread of the fixed finding it brings back. */
export type Anchored = { path: string; line: number; body: string; returns?: string };

const MAX_ANCHORS = 25;

/** Line comments kept for coding-standard breaches however many blocking issues a review raises. */
const STANDARD_SLOTS = 10;

/** The longest title a line comment shows before it falls back to the opening words. */
const TITLE_MAX = 100;

/** The new-side lines of a section GitHub accepts a comment on: added and context lines, inside a hunk. */
export function commentableLines(section: string): Set<number> {
  const lines = new Set<number>();
  let next = 0;
  let inHunk = false;

  for (const l of section.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);

    if (hunk) {
      next = Number(hunk[1]);
      inHunk = true;
    } else if (inHunk && (l[0] === "+" || l[0] === " ")) lines.add(next++);
  }

  return lines;
}

/** Each file's commentable lines, by its path on the head: a section's `+++` line when it has one, for a rename's new name. */
function commentableMap(diff: string): Map<string, Set<number>> {
  const sections = diff.split(/^(?=diff --git )/m).filter((s) => s.startsWith("diff --git "));

  return new Map(
    sections.flatMap((s) => {
      const firstHunk = s.search(/^@@/m);
      const meta = firstHunk < 0 ? s : s.slice(0, firstHunk);
      const head = /^\+\+\+ b\/(.+)$/m.exec(meta)?.[1]?.replace(/\t$/, "") ?? diffSectionPath(s);

      return head ? [[head, commentableLines(s)] as const] : [];
    }),
  );
}

/** The `file:line` an issue opens with, as the verdict schema asks; null when it opens with anything else. */
export function issueAnchor(issue: string): { path: string; line: number } | null {
  const m = /^[\s*_`"']*(?:\.\/)?([^\s:*`"']+):(\d+)/.exec(issue);

  return m ? { path: m[1]!, line: Number(m[2]) } : null; // SAFETY: both groups are mandatory in the match
}

/**
 * What the reviewers said of each open finding. It is fixed only when every reviewer that ran says so and gives the
 * evidence: a finding one of them left out, doubted or contradicted itself on stays open.
 */
export function threadRulings(findings: OpenFinding[], verdicts: Pick<LLMVerdict, "threads">[]): Ruling[] {
  return findings.map((f, i) => {
    const said = verdicts.map((v) => v.threads.filter((t) => t.id === findingId(i)));
    const fixed = said.length > 0 && said.every((s) => s.length > 0 && s.every((t) => t.status === "fixed" && t.evidence.trim()));

    return { id: f.id, fixed, at: fixed ? null : (said.flat().flatMap((t) => (t.status === "fixed" ? [] : (issueAnchor(t.evidence) ?? [])))[0] ?? null) };
  });
}

/** The issues that open with a line inside the diff, ready to post. The rest stay in the review body alone. */
export function anchoredIssues(issues: string[], diff: string): Anchored[] {
  const map = commentableMap(diff);

  return issues.flatMap((body) => {
    const at = issueAnchor(body);

    return at && map.get(at.path)?.has(at.line) ? [{ ...at, body }] : [];
  }).slice(0, MAX_ANCHORS);
}

// The `file:line` an issue opens with, and the separator after it.
const LOCATION = /^[\s*_`"']*(?:\.\/)?[^\s:*`"']+:\d+(?:-\d+)?[*_`"']*\s*[-:—–]?\s*/;

/** A REVIEW.md breach as the reviewer reports it: the rule's source path, and the finding that posts. */
export type Standard = { source: string; finding: string };

/** The files holding the rules of each STANDARDS_FILE the review applied at or above `file`; the root one's alone without a file. */
const reviewFilesAt = (rules: HouseRule[], file: string | undefined) =>
  rules.flatMap((r) => {
    const dir = path.posix.dirname(r.file);
    const governs = !r.linked && path.posix.basename(r.file) === STANDARDS_FILE && (dir === "." || file?.startsWith(`${dir}/`));

    return governs ? [r.file, ...(r.includes ?? [])] : [];
  });

/**
 * Only a breach whose finding opens with a changed file's `file:line`, and whose source is a STANDARDS_FILE the review
 * applied in a directory above that file, or a file the root one includes, stays in standards, the list that posts as
 * line comments. Any other becomes a note.
 */
export function reviewFileStandards<T extends { notes: string[]; standards: Standard[] }>(llm: T, rules: HouseRule[]): T {
  const posts = ({ source, finding }: Standard) => {
    const at = issueAnchor(finding);

    return !!at && reviewFilesAt(rules, at.path).includes(path.posix.normalize(source.trim()));
  };

  return { ...llm, standards: llm.standards.filter(posts), notes: [...llm.notes, ...llm.standards.filter((s) => !posts(s)).map((s) => s.finding)] };
}

/** A finding a STANDARDS_FILE rule stops from blocking: `rule` is that rule, copied from its source. */
export type Waiver = Standard & { rule: string };

// An included skill as `expandIncludes` marks it: its text never waives.
const SKILL_TEXT = /<!-- included skill (\S+): [\s\S]*?\n<!-- end of \1 -->/g;

// Shorter than this, a quote such as "the" is in any file.
const QUOTE_MIN = 6;

/** A text's words alone: a quote keeps them, and may lose the line breaks, marks and case around them. */
const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whether the STANDARDS_FILE the review read as `cited`, or one including it, says `quote` outside a skill. */
const says = (rules: HouseRule[], cited: string, quote: string) => {
  const said = words(quote);

  return said.length >= QUOTE_MIN && rules.some((r) => !r.linked && (r.file === cited || r.includes?.includes(cited)) && ` ${words(r.text.replace(SKILL_TEXT, "\n"))} `.includes(` ${said} `));
};

/**
 * A finding stays waived only when its source is a STANDARDS_FILE that governs its file, or a file the root one includes
 * that is no skill, and the rule it quotes is in that text. Any other blocks after all: it becomes an issue, and an
 * approval that set it aside goes to a person.
 */
export function checkWaived(outcome: Combined, rules: HouseRule[]): Combined {
  const { llm } = outcome;

  const holds = ({ source, finding, rule }: Waiver) => {
    const cited = path.posix.normalize(source.trim());

    return path.posix.basename(cited) !== "SKILL.md" && reviewFilesAt(rules, issueAnchor(finding)?.path).includes(cited) && says(rules, cited, rule);
  };

  const refused = llm.waived.filter((w) => !holds(w));

  if (!refused.length) return outcome;
  const checked = { ...llm, waived: llm.waived.filter(holds), issues: [...llm.issues, ...refused.map((w) => w.finding)] };

  if (outcome.verdict !== "APPROVE") return { ...outcome, llm: checked };

  return { verdict: "ESCALATE", llm: { ...checked, reasoning: `The reviewer approved by setting aside a finding that no ${STANDARDS_FILE} rule here covers. ${llm.reasoning}`, next_steps: llm.next_steps || "Fix the issues below, or a person approves." } };
}

/**
 * An anchored issue as its comment reads: the grade, a short title, then the rest. The comment sits on the line, so the
 * text drops the `file:line` it opened with: after a later push GitHub moves the comment, and the number would not
 * match. `clean` makes model text safe to post.
 */
export function inlineBody(issue: string, grade: string, clean: (text: string) => string): string {
  const text = issue.replace(LOCATION, "").trim();
  // The title ends at the first sentence break or spaced dash: models separate a title either way.
  const end = /(?<=[.!?;:])\s|\s[–—-]\s|\n/.exec(text);
  const clause = (end ? text.slice(0, end.index) : text).replace(/[.;:]$/, "");

  if (clause.length <= TITLE_MAX) {
    const rest = end ? text.slice(end.index).replace(/^[\s.;:,–—-]+/, "") : "";

    return [`${grade} · **${clean(clause)}**`, ...(rest ? ["", clean(rest)] : [])].join("\n");
  }

  // A first clause too long to scan gives its opening words as the title, and the text stays whole below it.
  const cut = clause.slice(0, TITLE_MAX - 1);

  return `${grade} · **${clean(`${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:–—-]+$/, "")}…`)}**\n\n${clean(text)}`;
}

/**
 * The line comments a review posts. Blocking issues post only on a refusal or an escalation. A coding-standard breach
 * posts on any finished review, approval included, so triage can fix it; as an open thread it holds the check until then.
 */
export function lineComments(verdict: Verdict, llm: { issues: string[]; standards: Standard[] } | null | undefined, diff: string, grades: { blocking: string; standard: string }, clean: (text: string) => string): Anchored[] {
  if (verdict === "ERROR" || !llm) return [];

  const anchor = (items: string[], grade: string) => anchoredIssues(items, diff).map((a) => ({ ...a, body: inlineBody(a.body, grade, clean) }));

  const standards = anchor(llm.standards.map((s) => s.finding), grades.standard);
  // Leave STANDARD_SLOTS for standards so a busy refusal still posts them for triage.
  const blocking = verdict === "APPROVED" ? [] : anchor(llm.issues, grades.blocking).slice(0, MAX_ANCHORS - Math.min(standards.length, STANDARD_SLOTS));

  return [...blocking, ...standards].slice(0, MAX_ANCHORS);
}
