import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitEnv, gitSafe } from "./git-safe.ts";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

const put = (dir: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

const commit = (dir: string, message: string) => {
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);

  return sh(dir, "rev-parse", "HEAD").trim();
};

function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "shepherd-git-safe-test-"));

  sh(dir, "init", "-q");
  put(dir, "a.txt", "one\n");
  commit(dir, "first");

  return dir;
}

describe("git safety", () => {
  test("a failing git call reports git's own error first", () => {
    const dir = repo();

    try {
      const run = spawnSync("git", [...gitSafe(dir), "cat-file", "-e", "HEAD^"], { cwd: dir, env: gitEnv(), encoding: "utf8" });

      expect(run.stderr.split("\n")[0]).toStartWith("fatal:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a GIT_GRAFT_FILE in the environment never reaches the git call", () => {
    const dir = repo();
    const was = process.env.GIT_GRAFT_FILE;

    try {
      put(dir, "a.txt", "two\n");
      commit(dir, "second");
      process.env.GIT_GRAFT_FILE = "grafts"; // git would read it from the child's directory, not ours
      writeFileSync(path.join(dir, "grafts"), `${sh(dir, "rev-parse", "HEAD").trim()}\n`);

      const parents = execFileSync("git", [...gitSafe(dir), "rev-list", "--parents", "-n", "1", "HEAD"], { cwd: dir, env: gitEnv(), encoding: "utf8" });

      expect(parents.trim().split(" ")).toHaveLength(2); // the graft would make HEAD a root
    } finally {
      if (was === undefined) delete process.env.GIT_GRAFT_FILE;
      else process.env.GIT_GRAFT_FILE = was;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a graft that appears after the check never reaches the git call", () => {
    const dir = repo();

    try {
      put(dir, "a.txt", "two\n");
      const head = commit(dir, "second");
      const flags = gitSafe(dir); // no graft yet: the check passes

      writeFileSync(path.join(dir, ".git/info/grafts"), `${head}\n`);

      const parents = execFileSync("git", [...flags, "rev-list", "--parents", "-n", "1", head], { cwd: dir, env: gitEnv(), encoding: "utf8" });

      expect(parents.trim().split(" ")).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every git call made with the safe flags also takes the safe environment", () => {
    const files = ["gate/src", "src"].flatMap((d) => readdirSync(path.resolve(import.meta.dir, "../..", d)).map((f) => `${d}/${f}`)).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    const calls = files.flatMap((f) => readFileSync(path.resolve(import.meta.dir, "../..", f), "utf8").split("\n").filter((l) => /"git", \[\.\.\.(safe|gitSafe\()/.test(l)).map((l) => `${f}: ${l.trim()}`));

    expect(calls.length).toBeGreaterThan(8);

    for (const call of calls) expect(call).toContain("gitEnv(");
  });

  test("Git checks for a graft file again after an earlier read", () => {
    const dir = repo();

    try {
      put(dir, "notes.txt", "second commit\n");
      const head = commit(dir, "add notes");

      gitSafe(dir);
      put(dir, ".git/info/grafts", `${head}\n`);

      expect(() => gitSafe(dir)).toThrow("git grafts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Git rechecks the graft location when the Git directory moves", () => {
    const dir = repo();

    try {
      const head = sh(dir, "rev-parse", "HEAD").trim();
      const gitDir = path.join(dir, "repo-metadata");

      gitSafe(dir);
      sh(dir, "init", "-q", "--separate-git-dir", gitDir);
      put(gitDir, "info/grafts", `${head}\n`);

      expect(() => gitSafe(dir)).toThrow("git grafts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
