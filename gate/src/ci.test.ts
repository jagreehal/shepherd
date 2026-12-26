import { expect, test } from "bun:test";
import { ciChecks } from "./ci.ts";

const row = (id: number, name: string, conclusion: string | null, slug = "github-actions") => ({ id, name, status: conclusion ? "completed" : "in_progress", conclusion, app: { slug } });

test("failed checks come first, with the log only Actions serves, scrubbed; a log that cannot be read costs the log alone", () => {
  const read: number[] = [];

  const checks = ciChecks([row(1, "build", "success"), row(2, "Claude Code Review", "failure"), row(3, "lint", null), row(4, "test", "failure"), row(5, "gone", "failure"), row(6, "scanner", "failure", "other-app")], ["Claude Code Review"], (id) => {
    read.push(id);

    if (id === 5) throw new Error("HTTP 410");

    return "2026-12-25T00:00:00.0Z setup\n2026-12-25T00:00:01.0Z token ghp_abcdefghijklmnopqrstuvwxyz1234\n2026-12-25T00:00:02.0Z ##[error]expected 3, got 4";
  });

  expect(read).toEqual([4, 5]);
  expect(checks).toEqual([
    { name: "test", result: "failure", failed: true, log: "setup\ntoken [redacted]\n##[error]expected 3, got 4" },
    { name: "gone", result: "failure", failed: true },
    { name: "scanner", result: "failure", failed: true },
    { name: "build", result: "success", failed: false },
    { name: "lint", result: "in_progress", failed: false },
  ]);
});
