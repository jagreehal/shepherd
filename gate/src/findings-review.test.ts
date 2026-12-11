import { expect, test } from "bun:test";
import { costMarker, linkReturned, reviewLoop } from "./findings.ts";
import { AUTOMATED_HEADER, reviewedMarker, runMarker, type Thread } from "./github.ts";

test("two nearby returning findings each retain their earlier thread link", () => {
  const fixed = ["min", "max"].map((name) => ({ path: "a.ts", line: 10, url: `https://github.com/o/r/pull/1#discussion_${name}`, body: `Drops ${name}` }));
  const anchors = [{ path: "a.ts", line: 40, body: "Drops min" }, { path: "a.ts", line: 42, body: "Drops max" }];

  const linked = linkReturned(anchors, fixed, [
    { id: "F1", status: "open", evidence: "a.ts:40 drops min again" },
    { id: "F2", status: "open", evidence: "a.ts:41 drops max again" },
  ]);

  expect(linked.map((a) => a.returns)).toEqual(fixed.map((f) => f.url));

  const links = (lines: number[], ...at: number[]) => linkReturned(lines.map((line) => ({ path: "a.ts", line, body: "x" })), fixed, at.map((line, i) => ({ id: `F${i + 1}`, status: "open", evidence: `a.ts:${line} again` }))).map((a) => fixed.findIndex((f) => f.url === a.returns));

  expect(links([40, 44], 41, 40)).toEqual([1, 0]); // the closest claims first, whatever the order
  expect(links([42, 39], 41, 44)).toEqual([1, 0]); // the second reaches only 42, so the first moves to 39
  expect(links([40], 40, 41)).toEqual([0]);
});

test("a reply counts as a person's unless a bot, or an account that can push, posted it under the automated header", () => {
  const body = `${AUTOMATED_HEADER}\n\nFinding\n${runMarker("2026-11-03T11:00:00Z")}`;

  const thread: Thread = {
    id: "T1", isResolved: false, isOutdated: false, path: "a.ts", line: 10, originalLine: 10,
    comments: { totalCount: 2, nodes: [
      { author: { login: "github-actions", __typename: "Bot" }, body, createdAt: "2026-11-03T11:00:00Z", originalCommit: { oid: "head" } },
      { author: null, body: `${AUTOMATED_HEADER}\n\nI disagree`, createdAt: "2026-11-03T12:00:00Z", originalCommit: { oid: "head" } },
    ] },
  };

  const review = { id: 1, user: { login: "github-actions[bot]" }, state: "COMMENTED", commit_id: "head", body: `## ❌ shepherd: REFUSED\n\nFinding\n${runMarker("2026-11-03T11:00:00Z")}\n${reviewedMarker("a".repeat(40), "b".repeat(40))}\n${costMarker(0.25)}` };

  expect(reviewLoop([review], [thread])?.findings).toEqual({ fixed: 0, closed: 0, argued: 1, open: 0 });

  const reply = { ...thread.comments.nodes[1]!, author: { login: "sam", __typename: "User" } };
  const from = (canPush: boolean) => reviewLoop([review], [{ ...thread, comments: { totalCount: 2, nodes: [thread.comments.nodes[0]!, reply] } }], () => canPush)?.findings.argued;

  expect(from(true)).toBe(0);
  expect(from(false)).toBe(1);
});
