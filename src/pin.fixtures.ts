// Shared by pin's tests: a throwaway repository whose sum() subtracts, the fix, and a test that pins it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

export const put = (dir: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

export const commit = (dir: string, message: string) => {
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);

  return sh(dir, "rev-parse", "HEAD").trim();
};

/** A repository whose sum() subtracts, committed. */
export function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-test-"));

  sh(dir, "init", "-q");
  put(dir, "src/sum.js", "exports.sum = (a, b) => a - b;\n");

  commit(dir, "sum");

  return dir;
}

export const FIX = "exports.sum = (a, b) => a + b;\n";

export const PINS = "if (require('../src/sum.js').sum(1, 2) !== 3) { console.log('FAIL sum'); process.exit(1); }\n";

export const NODE = [process.execPath, "test/sum.test.js"];

export const opts = { timeoutMs: 30_000, expect: "FAIL sum" };
