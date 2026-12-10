import { execFileSync } from "node:child_process";
import { callTimeout } from "./github.ts";

// Settings that would run user code or write inside `.git` during a read, off for every call. quotePath off
// keeps non-ASCII names readable; names with quotes, backslashes or control characters are still quoted.
const GIT_SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "core.quotePath=false"];

/**
 * Flags for before the git subcommand: hooks, fsmonitor, gc and every filter driver off. A `.gitattributes` filter
 * runs its configured clean, smudge or process command whenever git reads or writes a working-tree file, so every
 * driver in config gets empty commands, which git skips, and loses `required`.
 */
export function gitSafe(cwd: string): string[] {
  let names: string[] = [];

  try {
    names = execFileSync("git", ["config", "--null", "--name-only", "--get-regexp", "^filter\\..+\\.(clean|smudge|process|required)$"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: callTimeout() }).split("\0");
  } catch (e) {
    // git config exits 1 when nothing matches: no drivers to switch off.
    if (!(e instanceof Error && "status" in e && e.status === 1)) throw e;
  }

  const drivers = new Set(names.filter(Boolean).map((n) => n.slice("filter.".length, n.lastIndexOf("."))));

  return [...GIT_SAFE, ...[...drivers].flatMap((d) => ["clean", "smudge", "process"].flatMap((k) => ["-c", `filter.${d}.${k}=`]).concat("-c", `filter.${d}.required=false`))];
}

/** A detached worktree at `sha`. The checkout runs no hook or filter: a relative `core.hooksPath` would name the commit's own files. */
export function addWorktree(repoRoot: string, dir: string, sha: string): void {
  execFileSync("git", [...gitSafe(repoRoot), "-C", repoRoot, "worktree", "add", "--detach", "-q", dir, sha], { stdio: ["ignore", "ignore", "pipe"], timeout: callTimeout() });
}
