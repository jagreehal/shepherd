import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { callTimeout } from "./github.ts";

// Settings that would run user code or write inside `.git` during a read, off for every call. quotePath off
// keeps non-ASCII names readable; names with quotes, backslashes or control characters are still quoted.
// --no-replace-objects: a replace ref makes a commit's hash read as another commit's tree, so a check could pass on
// code that is never published.
// advice off: gitEnv's empty graft file would otherwise print a hint ahead of git's own error.
const GIT_SAFE = ["--no-replace-objects", "-c", "advice.graftFileDeprecated=false", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "core.quotePath=false"];

/**
 * Refuse a repository with a graft file, so the developer's own git and shepherd never disagree about history. The
 * check alone cannot keep grafts out (a file can appear after it), so every git call also runs with gitEnv.
 */
function refuseGrafts(cwd: string): void {
  // Looked up on every call, never cached: the git directory can move (git init --separate-git-dir) and a graft file can
  // appear between two reads.
  let file: string;

  try {
    file = path.resolve(cwd, execFileSync("git", ["rev-parse", "--git-path", "info/grafts"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: callTimeout(), env: { ...process.env, GIT_GRAFT_FILE: undefined } }).trim());
  } catch {
    return; // not inside a repository yet (git init, a clone): there is no history to rewrite
  }

  if (existsSync(file)) throw new Error(`${file} rewrites this repository's history (git grafts); remove it, or convert it with \`git replace --convert-graft-file\`, which shepherd ignores`);
}

/**
 * Flags for before the git subcommand: hooks, fsmonitor, gc and every filter driver off. A `.gitattributes` filter
 * runs its configured clean, smudge or process command whenever git reads or writes a working-tree file, so every
 * driver in config gets empty commands, which git skips, and loses `required`.
 */
/**
 * The environment for every git call made with gitSafe. Grafts rewrite a commit's parents and no flag switches them
 * off, only GIT_GRAFT_FILE; /dev/null also overrides any graft file the caller's environment names.
 */
export const gitEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...env, GIT_GRAFT_FILE: "/dev/null" });

export function gitSafe(cwd: string): string[] {
  refuseGrafts(cwd);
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
  execFileSync("git", [...gitSafe(repoRoot), "-C", repoRoot, "worktree", "add", "--detach", "-q", dir, sha], { env: gitEnv(), stdio: ["ignore", "ignore", "pipe"], timeout: callTimeout() });
}
