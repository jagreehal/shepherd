import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PR, ReviewRecord } from "./github.ts";
import { loadPolicy, PolicySchema } from "./policy.ts";
import { approvedBasis, earlierHead, fingerprint, tryRetainApproval } from "./retention.ts";
import { readRules, type ReviewRules } from "./rules.ts";

const policy = loadPolicy(path.resolve(import.meta.dir, ".."), "no-such-ref"); // no such ref: the bundled defaults

describe("what an approval rests on", () => {
  const none: ReviewRules = { packs: { flags: [], missing: [], unread: [] }, house: { rules: [], skipped: [], unread: [] }, guidance: "", codeowners: null, unread: [] };
  const print = (diff: string, rules = none, version = "1.0.0") => fingerprint(diff, version, policy, rules);

  test("the same diff, rules and version have one fingerprint; a change to any has another", () => {
    expect(print("diff a\n")).toBe(print("diff a\n"));

    for (const other of [print("diff b\n"), print("diff a\n", { ...none, guidance: "stricter" }), print("diff a\n", none, "1.0.1")]) expect(other).not.toBe(print("diff a\n"));
  });
  test("an empty or binary diff has none: it does not show the whole change", () => {
    for (const diff of ["", "  ", "diff --git a/x b/x\nBinary files a/x and b/x differ\n"]) expect(print(diff)).toBeNull();
  });
  test("a policy that reads CI test evidence has none: each head has its own", () => {
    const stories = PolicySchema.parse({ ...policy, stories: { workflow: "ci.yml", artifact: "stories" } });

    expect(fingerprint("diff a\n", "1.0.0", stories, none)).toBeNull();
  });
  const hunk = (at: number, blobs = "1111111..2222222") => `diff --git a/x.py b/x.py\nindex ${blobs} 100644\n--- a/x.py\n+++ b/x.py\n@@ -${at},2 +${at},2 @@\n def f():\n-    return 1\n+    return 2\n`;
  test("a base edit to a file the PR touches changes it, even far from the PR's change", () => {
    expect(print(hunk(9, "3333333..4444444"))).not.toBe(print(hunk(3))); // lines added above it
    expect(print(hunk(3, "3333333..4444444"))).not.toBe(print(hunk(3))); // lines edited below it
  });

  test("a rule the review reads changes it, wherever the rule lives, and one that did not load leaves none", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gate-rules-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
    const pinned = `github:acme/rules/api/SKILL.md@${"a".repeat(40)}`;
    const pack = (rule: string) => `## Review\n\n- **one**: ${rule}\n`;
    const trusted = { policy: PolicySchema.parse({ ...policy, rules: { logging: { skill: "docs/rules/logging.md" }, shared: { skill: pinned } } }), unread: [] };

    /** The fingerprint once the default branch holds `files` (null deletes one). */
    const after = (files: Record<string, string | null>, shared: string | null = pack("Page every list.")) => {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });

        if (text === null) rmSync(path.join(dir, name));
        else writeFileSync(path.join(dir, name), text);
      }

      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "x");

      return fingerprint("diff a\n", "1.0.0", trusted.policy, readRules(dir, "main", trusted, ["src/a.ts"], () => shared));
    };

    git("init", "-q", "-b", "main");
    const before = after({ "docs/rules/logging.md": pack("Log no tokens."), "AGENTS.md": "Use tabs.\n" });

    expect(before).not.toBeNull();
    expect(after({ "README.md": "no rule\n" })).toBe(before);
    expect(after({}, pack("Page every list, 50 at most."))).not.toBe(before); // in another repository
    expect(after({}, null)).toBeNull();

    const seen = new Set([before]);

    for (const [name, text] of [["docs/rules/logging.md", pack("Log no tokens or emails.")], ["AGENTS.md", "Use spaces.\n"], [".shepherd/steering.md", "We sell shoes.\n"], ["CODEOWNERS", "* @acme/core\n"]] as const) {
      const now = after({ [name]: text });

      expect(now).not.toBeNull();
      expect(seen.has(now)).toBe(false);
      seen.add(now);
    }

    expect(after({ "docs/rules/logging.md": null })).toBeNull();
  });
});

describe("approval retention flow", () => {
  // SAFETY: tryRetainApproval only hands `pr` to the injected deps, which read repo, number and SHAs alone.
  const livePr = { repo: "o/r", number: 7, headSha: "h2", baseSha: "b2" } as PR;
  const approved = "a".repeat(64);
  const signed = { context: "shepherd", description: "approved; no open thread", target_url: `https://github.com/o/r/actions/runs/1#reviewed=${approved}`, creator: { login: "bot" } };

  const run = (opts: { gates?: boolean; unchanged?: boolean; basis?: string | null; check?: typeof signed; signer?: string } = {}) => {
    const calls: string[] = [];

    const result = tryRetainApproval(
      livePr,
      "bot",
      ".",
      { basis: () => (calls.push("basis"), opts.basis === undefined ? approved : opts.basis), gatesPass: () => (calls.push("gates"), opts.gates ?? true), signer: opts.signer },
      { earlierHead: () => "h1", shepherdCheck: () => opts.check ?? signed, unchanged: () => (calls.push("live"), opts.unchanged ?? true) },
    );

    return { result, calls };
  };

  test("keeps only when fingerprint, gates and the final live check all pass, in that order", () => {
    const { result, calls } = run();
    expect(result).toEqual({ kept: true, from: "h1", basis: approved, pr: livePr });
    expect(calls).toEqual(["basis", "gates", "live"]);
  });
  test("a failed gate dismisses", () => {
    expect(run({ gates: false }).result).toEqual({ kept: false, reason: "gates_failed" });
  });
  test("a PR that moved during the checks dismisses", () => {
    expect(run({ unchanged: false }).result).toEqual({ kept: false, reason: "pr_moved" });
  });
  test("a changed diff, or one that cannot be told, dismisses before gates run", () => {
    for (const basis of ["b".repeat(64), null]) {
      const { result, calls } = run({ basis });
      expect(result).toEqual({ kept: false, reason: "diff_or_rules_changed" });
      expect(calls).not.toContain("gates");
    }
  });
  test("only the signer's check counts when the caller names one", () => {
    expect(run({ signer: "bot" }).result.kept).toBe(true);
    expect(run({ signer: "someone" }).result).toEqual({ kept: false, reason: "no_standing" });
  });
  test.each([
    ["an escalation a person approved", { ...signed, description: "approved by sam" }],
    ["a refusal", { ...signed, description: "changes needed: x" }],
    ["a review under way", { ...signed, description: "shepherd is reviewing this head" }],
    ["an approval with no fingerprint", { ...signed, target_url: "https://github.com/o/r/actions/runs/1" }],
  ])("never keeps %s", (_, check) => {
    expect(approvedBasis(check)).toBeNull();
    expect(run({ check }).result).toEqual({ kept: false, reason: "no_standing" });
  });
  test("an approval waiting on open threads keeps its fingerprint: the threads are counted again", () => {
    expect(approvedBasis({ ...signed, description: "approved; 2 open thread(s) to resolve" })).toBe(approved);
  });
});

describe("the head an approval may come from", () => {
  const head = "c".repeat(40);
  const older = "a".repeat(40);
  const marker = (h: string) => `## ✅ gate: APPROVED\n<!-- gate-reviewed:head=${h};base=${"b".repeat(40)} -->`;
  const review = (over: Partial<ReviewRecord>): ReviewRecord => ({ id: 1, user: { login: "github-actions[bot]" }, state: "COMMENTED", body: marker(older), commit_id: older, ...over });

  test("the earlier head comes from our newest review's marker, not commit_id, which GitHub moves forward on a base update", () => {
    expect(earlierHead([review({ commit_id: head })], head, "github-actions[bot]")).toBe(older);
    expect(earlierHead([review({}), review({ body: marker("d".repeat(40)) })], head, "github-actions[bot]")).toBe("d".repeat(40));
  });

  test.each([
    ["a review of the live head itself", [review({}), review({ body: marker(head), commit_id: head })]],
    ["a review without our marker", [review({ body: "## ✅ shepherd gate: APPROVED" })]],
    ["someone else's review", [review({ user: { login: "teammate" } })]],
  ])("%s names none", (_, reviews) => {
    expect(earlierHead(reviews, head, "github-actions[bot]")).toBeNull();
  });
});
