// Does a fix carry a test that fails without it, for the reason the test names? Capture the change (a commit's own
// snapshot, or the working tree's bytes as they are) into two disposable copies, each with its own clone of the installed
// dependencies: green runs with the change's code, red with that code put back as it was. Neither run sees what the
// other wrote, and neither writes the developer's checkout or its object database through a regular file. A symlink
// keeps its target, tracked or in node_modules, so one that points outside the repository still leads there.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_FILE } from "./leads.ts";
import { type Active, CAPTURE_LIMIT, killTagged, type PinRun, run, type Run } from "./pin-run.ts";
import { git } from "./local.ts";
import { inAssertion, inTestBody } from "./pin-scan.ts";
import { change, cloneDependencies, cloneTree, revertInto, treeState, writeEntry } from "./pin-state.ts";

/** Does `head` descend from `fix` (or is it)? A failed lookup counts as no. */
function contains(repoRoot: string, head: string, fix: string): boolean {
  try {
    return git(repoRoot, ["merge-base", fix, head]).trim() === fix;
  } catch {
    return false; // no common history
  }
}

// A thrown error that is not an assertion (bun `error: fixture setup failed`, vitest and node `Error: ...`): a hook or
// setup that threw, so the test marked failed never reached its assertion.
const NON_ASSERTION_ERROR = /^(error: (?!expect\()|(?!Assertion)[A-Z]\w*Error: )/;

/**
 * A thrown, non-assertion error at line `i`. Bun prints a custom `expect` message as `error: <message>` too, followed by
 * its diff, which for toMatchObject and friends can run long: read the whole failure record, up to the runner's next
 * test title or error, for an Expected/Received diff.
 */
const thrownAt = (lines: string[], i: number): boolean => {
  if (!NON_ASSERTION_ERROR.test(lines[i]!)) return false;
  const next = lines.slice(i + 1).findIndex((l) => NOT_A_REASON.test(l) || NON_ASSERTION_ERROR.test(l));
  const record = lines.slice(i + 1, next < 0 ? undefined : i + 1 + next);

  // Bun's assertion records: Expected/Received diffs, "Expected length:", "Received function did not throw", and for
  // .not.toThrow() "Error name:" and "Error message:". A thrown setup error carries only its stack.
  return !record.some((l) => /^([-+]\s*)?(Expected|Received|Error name|Error message|Thrown)\b/.test(l));
};

// Lines that name a failed test or point at code rather than say why it failed: a runner's failed-test title (bun
// `(fail)`, vitest `×` and `FAIL <file>`, jest `✕` and `●`, go `--- FAIL:`, TAP `not ok`), a quoted source line, a stack
// frame. A hook that fails marks the test failed too, so only the assertion's own message proves it ran and failed.
const NOT_A_REASON = /^(\(fail\)|[×✕✗●]\s|FAIL\s+\S+\.(test|spec)\.|--- FAIL:|not ok\b|\d+\s*\||at\s|>\s)/; // >: pytest quoting the failing source line



export type { PinRun } from "./pin-run.ts";

export type PinStatus = "pinned" | "unpinned" | "unchecked";

export type PinResult = {
  status: PinStatus;
  pinned: boolean;
  reason: string;
  commit: string | null; // the snapshot checked; null for the working tree
  before: string; // a tree, or a snapshot directory
  command: string[];
  expect: string | null;
  evidence: string | null; // a line of the assertion's failure message, only the red run printed, naming `expect`
  code: string[];
  tests: string[];
  red: PinRun | null;
  green: PinRun | null;
};

/** Why a run proves nothing either way, or null when it ran to an exit code of its own. */
const unrun = (label: string, r: PinRun): string | null =>
  r.launch_error ? `the ${label} run did not start: ${r.launch_error}` : r.cleanup ? `the ${label} run's ${r.cleanup}, and could change the next run's result` : r.overflow ? `the ${label} run printed more than ${CAPTURE_LIMIT / 1024 / 1024} MiB and was stopped: run a narrower test command` : r.timed_out ? `the ${label} run hit the time limit: raise --timeout` : r.signal ? `the ${label} run was killed by ${r.signal}, a crash rather than a failing assertion` : null;

/** Green with the change's code, red without it, both in one disposable copy of the same captured state. */
/** Where `cwd` sits inside `root`, as a relative path; "" for the root itself or anywhere outside it. */
export function subdirOf(root: string, cwd: string): string {
  const inside = path.relative(realpathSync(root), realpathSync(cwd));

  return inside === ".." || inside.startsWith(".." + path.sep) || path.isAbsolute(inside) ? "" : inside; // "..math" is a name
}

export async function pinCheck(repoRoot: string, cmd: string[], opts: { commit?: string; before?: string; revert?: string; expect?: string; timeoutMs: number; cwd?: string }): Promise<PinResult> {
  const commit = opts.commit ? git(repoRoot, ["rev-parse", "--verify", `${opts.commit}^{commit}`]).trim() : null;
  const revert = opts.revert ? git(repoRoot, ["rev-parse", "--verify", `${opts.revert}^{commit}`]).trim() : null;

  if (revert && !commit) throw new Error("--revert needs --commit: the head to take the fix out of");
  // With --revert, the change is that one fix, checked on a later head: red is the head with only its diff taken out.
  const changed = revert ? { ...change(repoRoot, revert), after: treeState(repoRoot, commit!) } : change(repoRoot, commit, opts.before);
  const { before, after, files, old } = changed;
  // Only a test the change adds or edits counts: deleting one proves nothing.
  const tests = files.filter((f) => TEST_FILE.test(f) && after.has(f));
  const code = files.filter((f) => !TEST_FILE.test(f));
  const expect = opts.expect?.trim() || null;
  const strip = ({ output: _, ...r }: Run): PinRun => r;
  const result = (status: PinStatus, reason: string, red: PinRun | null = null, green: PinRun | null = null, evidence: string | null = null): PinResult => ({ status, pinned: status === "pinned", reason, commit, before, command: cmd, expect, evidence, code, tests, red, green });

  if (!tests.length) return result("unpinned", "the change adds or edits no test file");

  if (!code.length) return result("unchecked", "the change touches only tests: there is no code to take away");

  // Before any run: a head that never contained the fix says nothing about it, even when it makes the same edit.
  if (revert && !contains(repoRoot, commit!, revert)) return result("unchecked", `${commit!.slice(0, 12)} does not contain ${revert.slice(0, 12)}: recheck a fix only on a head that descends from it`);

  const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-"));
  const greenDir = path.join(dir, "green");
  const redDir = path.join(dir, "red");
  const controlDir = path.join(dir, "control");
  const cleanup = () => rmSync(dir, { recursive: true, force: true });

  const active: Active = { child: null, tag: "" };

  // Launched inside the checkout (a package directory): each run starts in the same place in its copy.
  const subdir = opts.cwd ? subdirOf(repoRoot, opts.cwd) : "";
  const tracked = (cwd: string) => run(cwd, cmd, opts.timeoutMs, active, repoRoot, subdir);

  // The runs are awaited, so this fires mid-run: kill the running group and stop before any later run starts.
  const interrupted = () => {
    try {
      if (active.child?.pid) process.kill(-active.child.pid, "SIGKILL");
    } catch {} // the group already exited

    const failed = killTagged(active.tag);

    if (failed) process.stderr.write(`shepherd pin: ${failed}\n`);

    cleanup();
    process.exit(130);
  };

  process.once("SIGINT", interrupted).once("SIGTERM", interrupted);

  try {
    // One capture, two copies made before either run, so the red run cannot read what the green run left behind.
    mkdirSync(greenDir);

    for (const [file, src] of after) writeEntry(repoRoot, greenDir, file, src);
    cloneTree(greenDir, redDir);

    const was = old(code);

    if (revert) {
      const conflict = revertInto(repoRoot, redDir, commit!, revert, code, dir);

      if (conflict) return result("unchecked", `could not take ${revert.slice(0, 12)} out of ${commit!.slice(0, 12)}, which conflicts with what came after it or failed to read: ${conflict}`);
    } else {
      // Remove what the change added before restoring what it replaced: a file and a directory can swap places.
      for (const f of code) if (!was.has(f)) rmSync(path.join(redDir, f), { recursive: true, force: true });

      for (const [f, src] of was) writeEntry(repoRoot, redDir, f, src);
    }

    cloneTree(redDir, controlDir); // untouched by any run, for the control below

    for (const d of [greenDir, redDir]) cloneDependencies(repoRoot, d);
    const green = await tracked(greenDir);

    if (unrun("green", green)) return result("unchecked", unrun("green", green)!, null, strip(green)); // red could not change the answer
    const red = await tracked(redDir);
    const problem = unrun("red", red);

    if (problem) return result("unchecked", problem, strip(red), strip(green));

    if (green.exit !== 0) return result("unpinned", "the test fails with the change in place", strip(red), strip(green));

    if (red.exit === 0) return result("unpinned", "the test passes without the change: it does not pin it", strip(red), strip(green));

    if (!expect) return result("unchecked", "the test fails without the change, but nothing shows it failed for this fix: pass --expect with the failure message the test's assertion prints", strip(red), strip(green));
    // Evidence is a line only the red run printed, from the assertion's own message: a suite name both runs print, a
    // failed-test title a hook can cause, or a stack trace quoting the source says nothing about which assertion failed.
    const greenLines = new Set(green.output.split("\n").map((l) => l.trim()));
    const redLines = red.output.split("\n").map((l) => l.trim());
    const thrown = redLines.find((l, i) => thrownAt(redLines, i) && !greenLines.has(l));

    if (thrown) return result("unchecked", `the test fails without the change, but on a thrown error, not an assertion: "${thrown}". A hook or setup that throws marks the test failed before it asserts anything`, strip(red), strip(green));
    const named = redLines.filter((l) => l.includes(expect) && !greenLines.has(l));
    const evidence = named.find((l) => !NOT_A_REASON.test(l)) ?? null;

    if (!evidence && named.length) return result("unchecked", `"${expect}" appears only where the runner names a failed test or quotes code ("${named[0]}"), which a failing hook or setup prints too: pass the assertion's own failure message as --expect`, strip(red), strip(green));

    if (!evidence) return result("unchecked", `the test fails without the change but prints no line of a failure message naming "${expect}" that the passing run did not print too: it may have failed for another reason, such as setup, a syntax error or a missing module`, strip(red), strip(green));

    // Tie the message to one line of the test: it must be written there once, and changing it there must change what
    // the red run prints. A hook asserting the same thing prints the same text, but from a line the control leaves alone.
    const sites = tests.flatMap((t) => {
      const text = existsSync(path.join(controlDir, t)) ? readFileSync(path.join(controlDir, t), "utf8") : "";

      return text.split(expect).length > 1 ? [{ t, text, count: text.split(expect).length - 1 }] : [];
    });

    const count = sites.reduce((n, s) => n + s.count, 0);

    if (count !== 1) return result("unchecked", `"${expect}" appears ${count} times in the change's test files: write it once, as the assertion's own message, so the failure can be traced to that assertion`, strip(red), strip(green));
    // Where it is written: inside a test's own body, not a hook, a fixture or a helper outside any test.
    const site = sites[0]!;
    const lineNo = site.text.slice(0, site.text.indexOf(expect)).split("\n").length;

    if (!inAssertion(site.t, site.text, site.text.indexOf(expect), expect.length)) return result("unchecked", `"${expect}" is written at ${site.t}:${lineNo}, but not as an assertion's message (a log line, say): only an assertion's failure shows the check ran and failed`, strip(red), strip(green));

    if (!inTestBody(site.t, site.text, site.text.indexOf(expect))) return result("unchecked", `"${expect}" is written at ${site.t}:${lineNo}, outside any test body (a hook, a fixture or a helper): a pin needs the test's own assertion`, strip(red), strip(green));

    const token = `shepherd-pin-${Math.random().toString(36).slice(2, 10)}`;

    const target = path.join(controlDir, site.t);

    // The copy keeps symlinks: writing through one would change the file it points at, the developer's own included.
    const parent = realpathSync(path.dirname(target));
    const top = realpathSync(controlDir);

    // A test at the repository's root sits in the copy itself: that parent is inside too.
    if (lstatSync(target).isSymbolicLink() || (parent !== top && !parent.startsWith(top + path.sep))) return result("unchecked", `${site.t} is a symlink or sits under one, so the control run cannot change its message without writing outside its copy: make the test a regular file`, strip(red), strip(green));
    writeFileSync(target, site.text.replace(expect, () => token));
    cloneDependencies(repoRoot, controlDir);
    const control = await tracked(controlDir);
    const controlLines = control.output.split("\n").map((l) => l.trim());

    // A control run that never finished says nothing about where the failure came from: name why, as for green and red.
    const controlProblem = unrun("control", control);

    if (controlProblem) return result("unchecked", controlProblem, strip(red), strip(green));

    const traced =
      control.exit !== 0 &&
      controlLines.some((l, i) => l.includes(token) && !NOT_A_REASON.test(l) && !thrownAt(controlLines, i)) &&
      !controlLines.some((l) => l.includes(expect) && !greenLines.has(l));

    if (!traced) return result("unchecked", `changing "${expect}" in ${sites[0]!.t} did not change the red run's failure to match: the failure came from somewhere else, such as a hook or setup`, strip(red), strip(green));

    return result("pinned", "fails without the change, for the named reason, and passes with it", strip(red), strip(green), evidence);
  } finally {
    cleanup();
    process.off("SIGINT", interrupted).off("SIGTERM", interrupted);
  }
}
