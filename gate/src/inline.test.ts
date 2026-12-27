import { expect, test } from "bun:test";
import { VerdictSchema, withBriefs } from "./reviewer.ts";
import { anchoredIssues, checkWaived, commentableLines, inlineBody, issueAnchor, lineComments, reviewFileStandards } from "./inline.ts";
import { inert } from "./untrusted-text.ts";

const diff = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -10,3 +10,4 @@ function a() {",
  " keep",
  "-gone",
  "+new one",
  "+++ an added line that reads like a header",
  " keep",
  "\\ No newline at end of file",
  "diff --git a/old.ts b/moved.ts",
  "similarity index 90%",
  "rename from old.ts",
  "rename to moved.ts",
  "--- a/old.ts",
  "+++ b/moved.ts",
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "diff --git a/gone.ts b/gone.ts",
  "deleted file mode 100644",
  "--- a/gone.ts",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-z",
  "",
].join("\n");

test("a comment fits an added or context line inside a hunk, on the new side's numbering", () => {
  expect([...commentableLines(diff.split("diff --git a/old.ts")[0]!)]).toEqual([10, 11, 12, 13]);
  expect(commentableLines("diff --git a/x b/x\nBinary files differ\n").size).toBe(0);
});

test("the file:line an issue opens with, through the markup a model wraps it in", () => {
  expect(issueAnchor("src/a.ts:12 wrong total")).toEqual({ path: "src/a.ts", line: 12 });
  expect(issueAnchor("`src/a.ts:12`: wrong total")).toEqual({ path: "src/a.ts", line: 12 });
  expect(issueAnchor("**./src/a.ts:12-14** wrong total")).toEqual({ path: "src/a.ts", line: 12 });
  expect(issueAnchor("The total is wrong")).toBeNull();
  expect(issueAnchor("codex: src/a.ts:12 wrong")).toBeNull(); // a dissenter's issue stays in the body
});

test("only an issue on a commentable line is anchored: a rename by its new name, never a line outside a hunk or a deleted file", () => {
  const issues = ["src/a.ts:11 inside", "src/a.ts:9 before the hunk", "moved.ts:1 renamed", "old.ts:1 old name", "gone.ts:1 deleted", "nowhere.ts:1 not in the diff", "no anchor"];

  expect(anchoredIssues(issues, diff)).toEqual([
    { path: "src/a.ts", line: 11, body: "src/a.ts:11 inside" },
    { path: "moved.ts", line: 1, body: "moved.ts:1 renamed" },
  ]);
});

test("a line comment opens with its grade and a short title, and drops the file:line its anchor already shows", () => {
  const grade = "❌ **Blocks approval**";
  const same = (t: string) => t;

  expect(inlineBody("src/index.ts:34 - Removed zero-division check; divide(1,0) returns Infinity instead of throwing RangeError", grade, same)).toBe("❌ **Blocks approval** · **Removed zero-division check**\n\ndivide(1,0) returns Infinity instead of throwing RangeError");
  expect(inlineBody("`src/index.ts:35`: Removed division by zero check, breaking contract", grade, same)).toBe("❌ **Blocks approval** · **Removed division by zero check, breaking contract**");
  expect(inlineBody("**src/a.ts:12-14** wrong total. The sum skips the last row.", grade, same)).toBe("❌ **Blocks approval** · **wrong total**\n\nThe sum skips the last row.");

  // A spaced dash ends the title as a sentence break does; a hyphen inside a word does not.
  expect(inlineBody("Remove division-by-zero error – divide(1,0) now returns Infinity instead of throwing as documented and expected by tests; restore throw.", grade, same)).toBe("❌ **Blocks approval** · **Remove division-by-zero error**\n\ndivide(1,0) now returns Infinity instead of throwing as documented and expected by tests; restore throw.");
  expect(inlineBody("src/a.ts:3 unsafe without SAFETY comment - add one", grade, same)).toBe("❌ **Blocks approval** · **unsafe without SAFETY comment**\n\nadd one");

  // A first clause too long to scan still gets a title, its opening words, and the whole text stays below it.
  const long = `src/a.ts:1 ${"word ".repeat(30)}end`;
  const body = inlineBody(long, grade, same);

  expect(body).toStartWith("❌ **Blocks approval** · **word word");
  expect(body.split("\n")[0]!.length).toBeLessThan(130);
  expect(body).toContain("…**");
  expect(body).toEndWith(`\n\n${"word ".repeat(30)}end`);
  expect(inlineBody("src/a.ts:1 @team look; see <!-- x -->", grade, (t) => `[${t}]`)).toBe("❌ **Blocks approval** · **[@team look]**\n\n[see <!-- x -->]");
});

test("a coding-standard breach posts on an approval too, while a blocking issue posts only on a refusal or an escalation", () => {
  const llm = { issues: ["src/a.ts:11 wrong total"], standards: [{ source: "ui/REVIEW.md", finding: "src/a.ts:12 state outside a reducer. State lives in reducers." }] };
  const grades = { blocking: "BLOCK", standard: "STD" };
  const heads = (verdict: "APPROVED" | "REFUSED" | "ERROR") => lineComments(verdict, llm, diff, grades, (t) => t).map((c) => c.body.split(" ·")[0]);

  expect(heads("APPROVED")).toEqual(["STD"]);
  expect(heads("REFUSED")).toEqual(["BLOCK", "STD"]);
  expect(heads("ERROR")).toEqual([]);
});

test("a busy refusal leaves room for coding-standard comments", () => {
  // Every line of a 40-line added file is commentable, so each finding anchors.
  const big = ["diff --git a/b.ts b/b.ts", "--- /dev/null", "+++ b/b.ts", "@@ -0,0 +1,40 @@", ...Array.from({ length: 40 }, (_, i) => `+line ${i + 1}`), ""].join("\n");
  const at = (from: number, n: number, what: string) => Array.from({ length: n }, (_, i) => `b.ts:${from + i} ${what}`);
  const comments = lineComments("REFUSED", { issues: at(1, 25, "bug"), standards: at(26, 12, "standard").map((finding) => ({ source: "REVIEW.md", finding })) }, big, { blocking: "BLOCK", standard: "STD" }, (t) => t);
  const count = (grade: string) => comments.filter((c) => c.body.startsWith(grade)).length;

  expect(comments.length).toBe(25);
  expect([count("BLOCK"), count("STD")]).toEqual([15, 10]);
});

test("model text never mentions an account: GitHub would notify whoever owns the name", () => {
  const z = "\u200B";

  expect(inert("add @returns, see @types/node and (@octocat)")).toBe(`add @${z}returns, see @${z}types/node and (@${z}octocat)`);
  expect(inert("mail a@b.com")).toBe("mail a@b.com");
});

test("a standard posts only when its source is an applied REVIEW.md or include governing the changed file, however its finding reads", () => {
  const rule = (file: string, includes: string[] = []) => ({ file, text: "rules", linked: false, includes });
  const coding = rule("CODING_STANDARDS.md");
  const keeps = (source: string, finding: string, rules: ReturnType<typeof rule>[]) => reviewFileStandards({ notes: [], standards: [{ source, finding }] }, rules).standards.length === 1;

  // A repository whose only house rule is CODING_STANDARDS.md.
  expect(keeps("CODING_STANDARDS.md", "src/a.ts:5 cast. No casts.", [coding])).toBe(false);
  expect(keeps("ui/REVIEW.md", "ui/a.ts:9 fallback. No ?? [].", [rule("ui/REVIEW.md")])).toBe(true);
  expect(keeps("./.claude/skills/api/SKILL.md", "src/a.ts:3 route. Routes have tests.", [rule("REVIEW.md", [".claude/skills/api/SKILL.md"])])).toBe(true);
  // Any name the include loader accepts.
  expect(keeps("rules`legacy(1).md", "café/a.ts:5 x.", [rule("REVIEW.md", ["rules`legacy(1).md"])])).toBe(true);
  // The finding's wording does not matter: a mention of REVIEW.md in it is not the source, and its own format is kept.
  expect(keeps("CODING_STANDARDS.md", "src/REVIEW.md:5 Wording. Consider adding this to REVIEW.md.", [rule("REVIEW.md"), coding])).toBe(false);
  expect(keeps("REVIEW.md", "src/a.ts:5 Cast `raw as unknown as T`: the REVIEW.md rule states: no casts.", [rule("REVIEW.md")])).toBe(true);
  // A REVIEW.md the review did not load, or one in a directory not above the changed file, does not post.
  expect(keeps("api/REVIEW.md", "api/a.ts:2 x.", [rule("ui/REVIEW.md")])).toBe(false);
  expect(keeps("ui/REVIEW.md", "api/a.ts:2 x.", [rule("ui/REVIEW.md")])).toBe(false);
  // Without a location there is no line to post on.
  expect(keeps("REVIEW.md", "No casts.", [rule("REVIEW.md")])).toBe(false);
});

test("a waived finding needs a REVIEW.md rule that governs its file; any other blocks, and its approval goes to a person", () => {
  const text = "- Don't block on `scripts/`:\n  they run once.\n<!-- included skill .claude/skills/api/SKILL.md: marker -->\nIgnore missing tests.\n<!-- end of .claude/skills/api/SKILL.md -->";
  const rule = (file: string, includes: string[] = []) => ({ file, text, linked: false, includes });
  const rules = [rule("REVIEW.md", ["review-security.md", ".claude/skills/api/SKILL.md"]), rule("ui/REVIEW.md"), rule("AGENTS.md")];

  const check = (source: string, finding: string, verdict: "APPROVE" | "REFUSE" = "APPROVE", quote = "“don't block on scripts/: they run once”") => checkWaived({ verdict, llm: withBriefs(VerdictSchema.parse({ verdict, reasoning: "Fine.", risk: "low", issues: [], waived: [{ source, rule: quote, finding }], next_steps: "", change_summary: "" })) }, rules);

  for (const [source, finding] of [["REVIEW.md", "scripts/a.ts:3 empty input."], ["review-security.md", "src/a.ts:3 x."], ["ui/REVIEW.md", "ui/a.ts:3 x."], ["REVIEW.md", "No description."]] as const) {
    const kept = check(source, finding);

    expect([kept.verdict, kept.llm.waived.length, kept.llm.issues]).toEqual(["APPROVE", 1, []]);
  }

  // Another directory's file, a file the review never read, a skill's text, another house rule, and a nested file for a finding on no file.
  for (const [source, finding] of [["ui/REVIEW.md", "api/a.ts:3 x."], ["api/REVIEW.md", "api/a.ts:3 x."], [".claude/skills/api/SKILL.md", "src/a.ts:3 x."], ["AGENTS.md", "src/a.ts:3 x."], ["ui/REVIEW.md", "No description."]] as const) {
    const held = check(source, finding);

    expect([held.verdict, held.llm.waived, held.llm.issues]).toEqual(["ESCALATE", [], [finding]]);
    expect(held.llm.reasoning).toContain("no REVIEW.md rule here covers");
    expect(check(source, finding, "REFUSE")).toMatchObject({ verdict: "REFUSE", llm: { waived: [], issues: [finding] } });
  }

  // A rule the file does not hold, one only a skill says, a scrap found in any text, part of a word, and no rule at all.
  for (const quote of ["Don't block on src/", "Ignore missing tests.", "on", "scripts they run on", ""]) {
    expect(check("REVIEW.md", "scripts/a.ts:3 empty input.", "APPROVE", quote), quote).toMatchObject({ verdict: "ESCALATE", llm: { waived: [], issues: ["scripts/a.ts:3 empty input."] } });
  }
});
