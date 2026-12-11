import { expect, test } from "bun:test";
import { mergedPRs } from "./github.ts";
import type { Gate } from "./policy.ts";
import { replayReport, reverted } from "./replay.ts";

const gate = (name: string, message: string): Gate => ({ gate: name, passed: false, message });

test("a merged revert names the pull request it undid, in this repository only", () => {
  const merged = [
    { number: 9, title: 'Revert "feat: x"', body: "Reverts o/r#4" },
    { number: 8, title: "docs", body: "This explains why #3 Reverts #2" },
    { number: 7, title: "vendor", body: "Reverts other/repo#5" },
    { number: 6, title: "undo", body: "Broke the build.\r\n\r\nReverts #1\r\n" },
  ];

  expect([...reverted(merged, "O/r")]).toEqual([[4, 9], [1, 6]]);
});

test("a replay says where each pull request would have gone, why, and which reverted one no rule held", () => {
  const report = replayReport(
    [
      { number: 4, title: "feat: x", failed: [] },
      { number: 3, title: "auth", failed: [gate("deny-list", "touches auth (src/auth.ts)"), gate("tier", "T2-never")] },
      { number: 2, title: "key", failed: [gate("deny-list", "touches auth (src/auth.ts)"), gate("secrets", "credential added in a.ts")] },
    ],
    new Map([[4, 9], [99, 100]]),
  );

  expect(report).toContain("#4  review   feat: x\n");
  expect(report).toContain("#3  person   auth: touches auth (src/auth.ts)\n"); // the tier only repeats it
  expect(report).toContain("#2  refused  key: touches auth (src/auth.ts); credential added in a.ts");
  expect(report).toContain("1 need a person (deny-list 1)");
  expect(report).toContain("1 are refused before any review (deny-list 1, secrets 1)");
  expect(report).toContain("  #4, by #9: review");
  expect(report).not.toContain("#99");
  expect(replayReport([], new Map())).not.toContain("Reverted later");
});

test("the last merged are picked by merge time, reading on while a later page could hold a newer merge", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
  const row = (number: number, merged: number, updated: number) => ({ number, title: "t", body: "", mergedAt: at(merged), updatedAt: at(updated) });

  const pages = [
    [row(10, 5, 900), row(48, 700, 800)], // #10 merged long ago and was commented on since
    [row(47, 710, 750), row(46, 600, 600)], // opened first, merged last
    [row(1, 4, 4)],
  ];

  const read: number[] = [];

  const pick = (limit: number) =>
    mergedPRs(limit, "o/r", ".", (after) => {
      const page = Number(after ?? 0);
      read.push(page);

      return { nodes: pages[page]!, pageInfo: { hasNextPage: page < 2, endCursor: String(page + 1) } };
    }).map((p) => p.number);

  expect(pick(2)).toEqual([47, 48]);
  expect(read).toEqual([0, 1]); // the third page was last updated before either merged
  expect(pick(9)).toEqual([47, 48, 46, 10, 1]); // fewer merged than asked for: all of them
});
