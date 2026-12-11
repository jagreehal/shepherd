import { expect, test } from "bun:test";
import { briefLines, listItem } from "./brief.ts";
import { inlineBody, issueAnchor } from "./inline.ts";
import { parseVerdict, verdictKeys } from "./reviewer.ts";

const verdict = { verdict: "REFUSE", reasoning: "Reads past the end.", risk: "medium", next_steps: "", change_summary: "" };

const issue = "src/a.ts:12 Last page is empty. page(3) of 25 rows returns [] and should return 5.";

const brief = {
  issue: 1,
  also_at: ["src/b.ts:9", "src/c.ts:4"],
  outcome: "The last page holds the remaining rows.",
  keep: ["page(1) still starts at row 0"],
  test: "page(3) of 25 rows returns 5 rows",
};

const issuesOf = (issues: string[], briefs?: Partial<typeof brief>[]) => parseVerdict(JSON.stringify({ ...verdict, issues, briefs })).issues;

test("an issue posts with its brief, under the title its line comment opens with", () => {
  const [text = ""] = issuesOf([issue], [brief]);

  expect(issueAnchor(text)).toEqual({ path: "src/a.ts", line: 12 });
  expect(inlineBody(text, "❌", (t) => t)).toBe(
    [
      "❌ · **Last page is empty**",
      "",
      "page(3) of 25 rows returns [] and should return 5.",
      "",
      "**Also at:** src/b.ts:9, src/c.ts:4",
      "**Done when:** The last page holds the remaining rows.",
      "**Keep:** page(1) still starts at row 0",
      "**Test:** page(3) of 25 rows returns 5 rows",
    ].join("\n"),
  );
});

test("a brief joins the issue it numbers, and an issue without one posts as it is", () => {
  expect(issuesOf(["src/a.ts:1 Wrong.", "src/a.ts:2 Also wrong."], [{ issue: 2, test: "x" }, { issue: 9, test: "y" }])).toEqual(["src/a.ts:1 Wrong.", "src/a.ts:2 Also wrong.\n\n**Test:** x"]);
  expect(issuesOf([issue])).toEqual([issue]);
  expect(issuesOf([issue], [{ test: "names no issue" }])).toEqual([issue]);
  expect(briefLines({ also_at: [], outcome: " ", keep: undefined })).toEqual([]);
});

test("the prompt asks for the briefs after everything the verdict rests on", () => {
  expect(verdictKeys().split("\n").at(-1)).toStartWith('"briefs": [{"issue": integer, "also_at": [string], "outcome": string');
});

test("a brief stays inside its numbered issue", () => {
  expect(listItem("2.", "Wrong.\n\n**Test:** x")).toBe("2. Wrong.\n\n   **Test:** x");
});
