// Pin, acceptance: checking that a fix's test pins it, and that a run kept to its fix mode.
import { spawnSync } from "node:child_process";
import { ghThreads, snapshot, verdict } from "../acceptance.ts";
import { pinCheck } from "../pin.ts";
import { commitSha, dropSnapshot, leftOut, sealSnapshot, snapshotCommit, snapshotTree } from "../pin-state.ts";
import { opts, positionals, timeoutMs, repoRoot, orExit, timeoutProblem } from "../cli-context.ts";

/** `shepherd pin`, `acceptance`: false for any other command. */
export async function runPin(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, sub, skillRef, ...rest] = positionals;

  if (command === "pin" && opts.snapshot) {
    const sha = opts.commit === undefined ? undefined : orExit(() => commitSha(repoRoot, opts.commit!));
    const missing = orExit(() => leftOut(repoRoot, sha));

    console.log(orExit(() => (sha ? snapshotCommit(repoRoot, sha) : snapshotTree(repoRoot))));

    // On stderr, since the caller reads the path from stdout. Quoted: a path can hold a newline.
    for (const p of missing) console.error(`nested repository left out: ${JSON.stringify(p)}`);
  } else if (command === "pin" && opts.seal) {
    for (const p of orExit(() => sealSnapshot(opts.seal!))) console.log(`link removed: ${JSON.stringify(p)}`);
  } else if (command === "pin" && opts.drop) {
    orExit(() => dropSnapshot(opts.drop!));
  } else if (command === "pin" && sub) {
    if (timeoutProblem) {
      console.error(timeoutProblem);
      process.exit(2); // before pin copies the tree or runs anything
    }

    try {
      const result = await pinCheck(repoRoot, positionals.slice(1), { commit: opts.commit, before: opts.before, revert: opts.revert, expect: opts.expect, timeoutMs, cwd: process.cwd() });

      console.log(JSON.stringify(result, null, 2));
      process.exitCode = { pinned: 0, unpinned: 1, unchecked: 2 }[result.status];
    } catch (error) {
      // Could not check (a bad ref, no repository): not the same answer as "does not pin".
      console.error(`pin could not check: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  } else if (command === "acceptance" && (sub === "suggest" || sub === "local") && skillRef) {
    const threads = opts.pr ? ghThreads(Number(opts.pr)) : () => [];
    const before = orExit(() => snapshot(repoRoot, threads));
    const run = spawnSync(skillRef, rest, { cwd: repoRoot, stdio: "inherit" });
    const problems = orExit(() => verdict(repoRoot, sub, before, snapshot(repoRoot, threads, before.targets)));

    // A run that never finished proves nothing: an unchanged tree is what a missing binary leaves too.
    const crashed = run.error ? `the agent did not start: ${run.error.message}` : run.status !== 0 ? `the agent ${run.signal ? `was killed by ${run.signal}` : `exited ${run.status}`}` : null;

    for (const m of problems) console.log(`fail: ${m}`);

    if (crashed) console.log(`error: ${crashed}`);
    console.log(problems.length ? `failed fixes.mode ${sub}` : crashed ? "inconclusive: the agent did not finish" : `ok: the run kept to fixes.mode ${sub}`);
    process.exitCode = problems.length ? 1 : crashed ? 2 : 0;
  } else return false;

  return true;
}
