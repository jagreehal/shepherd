import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prCommits } from "./github.ts";

const dir = mkdtempSync(path.join(tmpdir(), "gate-commits-"));

const before = process.env.PATH;

afterAll(() => {
  process.env.PATH = before;
  rmSync(dir, { recursive: true, force: true });
});

test("a pull request past GitHub's 250 listed commits is read whole, so a later fix commit is seen", () => {
  const row = (n: number) => ({ sha: String(n), commit: { message: n === 300 ? "fix: x\n\nShepherd: fix" : "feat: x" } });
  const rows = Array.from({ length: 301 }, (_, n) => row(n));

  writeFileSync(path.join(dir, "listed"), JSON.stringify([rows.slice(0, 250)]));
  writeFileSync(path.join(dir, "short"), JSON.stringify([rows.slice(0, 3)]));
  writeFileSync(path.join(dir, "compared"), JSON.stringify([{ commits: rows.slice(0, 200) }, { commits: rows.slice(200) }]));
  writeFileSync(path.join(dir, "gh"), `#!/bin/sh\ncase "$*" in *compare/b...h*) cat ${dir}/compared ;; *pulls/7/commits*) cat ${dir}/listed ;; *pulls/8/commits*) cat ${dir}/short ;; *pulls/7*) echo '{"base":{"sha":"b"},"head":{"sha":"h"}}' ;; esac\n`);
  chmodSync(path.join(dir, "gh"), 0o755);
  process.env.PATH = `${dir}:${before}`;

  expect(prCommits("repos/o/r", 7, dir)).toHaveLength(301);
  expect(prCommits("repos/o/r", 7, dir).at(300)?.message).toContain("Shepherd: fix");
  expect(prCommits("repos/o/r", 8, dir)).toHaveLength(3);
});
