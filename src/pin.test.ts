import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitEnv, gitSafe } from "../gate/src/git-safe.ts";
import { pinCheck } from "./pin.ts";
import { inAssertion, inTestBody } from "./pin-scan.ts";
import { dropSnapshot, snapshotTree } from "./pin-state.ts";
import { commit, FIX, NODE, opts, PINS, put, repo, sh } from "./pin.fixtures.ts";

describe("pin", () => {
  test("a Python assertion can put its message on a continuation line", () => {
    const message = "sum includes both arguments";

    const source = `def test_sum():
    assert (
        add(1, 2) == 3
    ), (
        "${message}"
    )
`;

    expect(inAssertion("tests/test_sum.py", source, source.indexOf(message), message.length)).toBe(true);
  });

  test("pytest traceback source does not prove that an assertion failed", async () => {
    const dir = repo();
    const message = "sum includes both arguments";

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "tests/test_sum.py", `def test_sum():\n    assert sum_values(1, 2) == 3, "${message}"\n`);
      const sha = commit(dir, "fix sum");

      // Model pytest's traceback when computing the asserted value raises. The message appears only in the source excerpt.
      const runner = `
if (require('./src/sum.js').sum(1, 2) === 3) process.exit(0);
const assertion = require('node:fs').readFileSync('tests/test_sum.py', 'utf8').split('\\n')[1].trim();
console.error('>       ' + assertion);
console.error('E       TypeError: sum_values raised before returning');
process.exit(1);
`;

      const result = await pinCheck(dir, [process.execPath, "-e", runner], { ...opts, commit: sha, expect: message });

      expect(result).toMatchObject({ status: "unchecked", evidence: null });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a fix commit whose test fails without it, naming the expected failure, is pinned, and the tree ends as it began", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");
    const r = await pinCheck(dir, NODE, { ...opts, commit: sha });

    expect(r).toMatchObject({ status: "pinned", pinned: true, commit: sha, command: NODE, expect: "FAIL sum", evidence: "FAIL sum", code: ["src/sum.js"], tests: ["test/sum.test.js"], reason: "fails without the change, for the named reason, and passes with it" });
    expect(readFileSync(path.join(dir, "src/sum.js"), "utf8")).toBe(FIX);
    expect(sh(dir, "status", "--porcelain")).toBe("");
  });

  test("a test that passes on the old code does not pin the fix", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", "require('../src/sum.js');\n");
    const r = await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "fix sum") });

    expect(r).toMatchObject({ status: "unpinned", pinned: false, reason: "the test passes without the change: it does not pin it" });
  });

  test("a commit that replaces a file with a directory can be pinned", async () => {
    const dir = repo();

    unlinkSync(path.join(dir, "src/sum.js"));
    put(dir, "src/sum.js/index.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "move implementation and fix sum");

    expect(await pinCheck(dir, NODE, { ...opts, commit: sha })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("rechecking a fix can restore a directory that the fix replaced with a file", async () => {
    const dir = repo();

    unlinkSync(path.join(dir, "src/sum.js"));
    put(dir, "src/sum.js/index.js", "exports.sum = (a, b) => a - b;\n");
    commit(dir, "move sum into a directory");
    rmSync(path.join(dir, "src/sum.js"), { recursive: true });
    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const fix = commit(dir, "flatten and fix sum");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("a deleted test file does not count as an added or updated regression test", async () => {
    const dir = repo();

    put(dir, "test/obsolete.test.js", "// obsolete test\n");
    put(dir, "check.js", PINS.replace("../src/", "./src/"));
    commit(dir, "add existing checks");
    unlinkSync(path.join(dir, "test/obsolete.test.js"));
    put(dir, "src/sum.js", FIX);
    const sha = commit(dir, "fix sum and drop an obsolete test");

    expect(await pinCheck(dir, [process.execPath, "check.js"], { ...opts, commit: sha })).toMatchObject({ status: "unpinned", tests: [] });
  });

  test("the red run does not reuse a result cached by the green run", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `const fs = require('node:fs');
if (!fs.existsSync('sum.cache')) fs.writeFileSync('sum.cache', String(require('../src/sum.js').sum(1, 2)));
if (fs.readFileSync('sum.cache', 'utf8') !== '3') { console.log('FAIL sum'); process.exit(1); }
`);

    expect(await pinCheck(dir, NODE, opts)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("a matching test name printed on both runs does not explain an unrelated red failure", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `console.log('Running sum suite');
if (!require('../src/sum.js').ready) throw new Error('setup failed');
`);

    expect(await pinCheck(dir, NODE, { ...opts, expect: "sum suite" })).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a setup failure mentioning the suite is not a failed regression assertion", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", "if (!require('../src/sum.js').ready) throw new Error('setup failure for sum suite');\n");

    expect(await pinCheck(dir, NODE, { ...opts, expect: "sum suite" })).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a runner marking a test failed because its setup hook threw does not pin the fix", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { beforeEach, test, expect } from 'bun:test';
const subject = require('../src/sum.js');
beforeEach(() => {
  if (!subject.ready) throw new Error('fixture setup failed');
});
test('sum regression', () => expect(subject.sum(1, 2)).toBe(-1));
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum regression" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("an assertion in setup does not prove that the named regression test failed", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { beforeEach, test, expect } from 'bun:test';
const subject = require('../src/sum.js');
beforeEach(() => expect(subject.ready).toBe(true));
test('sum regression', () => expect(subject.sum(1, 2)).toBe(-1));
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum regression" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("matching assertion text from a setup hook does not pin the test body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { beforeEach, test, expect } from 'bun:test';
const subject = require('../src/sum.js');
beforeEach(() => expect(subject.ready === true).toBe(true));
test('sum regression', () => expect(subject.sum(1, 2) === -1).toBe(true));
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "Expected: true" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a custom assertion message in a setup hook still does not pin the test body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { beforeEach, test, expect } from 'bun:test';
import assert from 'node:assert/strict';
const subject = require('../src/sum.js');
beforeEach(() => assert.equal(subject.ready === true, true, 'sum fixture is ready'));
test('sum regression', () => expect(subject.sum(1, 2)).toBe(-1));
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum fixture is ready" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("aliasing a setup hook does not make its assertion evidence for the test body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { beforeEach as prepareFixture, test, expect } from 'bun:test';
import assert from 'node:assert/strict';
const subject = require('../src/sum.js');
prepareFixture(() => assert.equal(subject.ready === true, true, 'sum fixture is ready'));
test('sum regression', () => expect(subject.sum(1, 2)).toBe(-1));
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum fixture is ready" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("an assertion evaluated while registering a test does not count as its body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { test, expect } from 'bun:test';
import assert from 'node:assert/strict';
const subject = require('../src/sum.js');
test('sum regression', (assert.equal(subject.ready === true, true, 'sum fixture is ready'),
  () => expect(subject.sum(1, 2)).toBe(-1)));
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum fixture is ready" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a diagnostic from the test body is not the assertion failure", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { test, expect } from 'bun:test';
const subject = require('../src/sum.js');
test('sum regression', () => {
  if (subject.sum(1, 2) !== 3 && !subject.ready) console.log('legacy sum result');
  expect(subject.ready).toBe(true);
});
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "legacy sum result" });

    expect(result).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a Node assertion imported under another name can pin a Bun test", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `import { test } from 'bun:test';
import { strictEqual as equal } from 'node:assert/strict';
const { sum } = require('../src/sum.js');
test('sum regression', () => {
  equal(sum(1, 2), 3, 'sum adds its arguments');
});
`);

    expect(await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum adds its arguments" })).toMatchObject({ status: "pinned" });
  });

  test("a diagnostic in a standalone assertion script is not its failure message", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `const assert = require('node:assert/strict');
const subject = require('../src/sum.js');
if (subject.sum(1, 2) !== 3 && !subject.ready) console.log('legacy sum result');
assert.equal(subject.ready, true);
`);

    expect(await pinCheck(dir, NODE, { ...opts, expect: "legacy sum result" })).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a multiline standalone failure can pin a fix", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `const { sum } = require('../src/sum.js');
if (sum(1, 2) !== 3) {
  console.error('FAIL sum');
  process.exit(1);
}
`);

    expect(await pinCheck(dir, NODE, opts)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("a top-level standalone failure can pin a fix after an early success exit", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `const { sum } = require('../src/sum.js');
if (sum(1, 2) === 3) process.exit(0);
console.error('FAIL sum');
process.exit(1);
`);

    expect(await pinCheck(dir, NODE, opts)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("an exit mentioned in a comment is not evidence of a failure path", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `const assert = require('node:assert/strict');
const subject = require('../src/sum.js');
if (!subject.ready) {
  console.log('legacy sum result');
  // process.exit(1) is handled by the caller.
}
assert.equal(subject.ready, true);
`);

    expect(await pinCheck(dir, NODE, { ...opts, expect: "legacy sum result" })).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("an exit on the same line as a diagnostic does not make it a failure message", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `const subject = require('../src/sum.js');
if (!subject.ready && subject.sum(1, 2) !== 3) console.log('legacy sum result'); if (!subject.ready) process.exit(1);
`);

    expect(await pinCheck(dir, NODE, { ...opts, expect: "legacy sum result" })).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("a named function registered as the test callback is a test body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `import { test, expect } from 'bun:test';
const subject = require('../src/sum.js');
function checkSum() {
  expect(subject.sum(1, 2), 'sum returns the total').toBe(3);
}
test('sum regression', checkSum);
`);

    const result = await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum returns the total" });

    expect(result).toMatchObject({ status: "pinned" });
  });

  test("a working-tree pin preserves bytes that Git normalizes on add", async () => {
    const dir = repo();

    put(dir, ".gitattributes", "src/number.txt text eol=crlf\n");
    put(dir, "src/number.txt", "2\r\n");
    commit(dir, "add CRLF fixture");
    put(dir, "src/number.txt", "3\r\n");
    put(dir, "test/sum.test.js", `const value = require('node:fs').readFileSync('src/number.txt', 'utf8');
if (value !== '3\\r\\n') { console.log('FAIL sum'); process.exit(1); }
`);

    expect(await pinCheck(dir, NODE, opts)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("a test process terminated by a signal does not pin the fix", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", "if (require('../src/sum.js').sum(1, 2) !== 3) process.kill(process.pid, 'SIGKILL');\n");
    const r = await pinCheck(dir, NODE, opts);

    expect(r.red?.signal).toBe("SIGKILL");
    expect(r.green?.exit).toBe(0);
    expect(r.pinned).toBe(false);
    expect(r).toMatchObject({ status: "unchecked", reason: "the red run was killed by SIGKILL, a crash rather than a failing assertion" });
  });

  test("a command that ignores SIGTERM is stopped at the deadline, and red does not run after green timed out", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");
    const started = Date.now();
    const r = await pinCheck(dir, [process.execPath, "-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 10_000)"], { ...opts, commit: sha, timeoutMs: 200 });

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(r).toMatchObject({ status: "unchecked", reason: "the green run hit the time limit: raise --timeout", red: null });
  });

  test("a timed-out run's subprocesses are killed with it, so none writes after pin returns", async () => {
    const dir = repo();
    const marker = path.join(mkdtempSync(path.join(tmpdir(), "shepherd-pin-late-")), "late");

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");
    const r = await pinCheck(dir, ["sh", "-c", `(sleep 1; touch '${marker}') & sleep 10`], { ...opts, commit: sha, timeoutMs: 200 });

    expect(r.status).toBe("unchecked");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_500);
    expect(existsSync(marker)).toBe(false);
  });

  test("a subprocess that leaves the group neither holds pin past its timeout nor writes after it", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");
    const marker = path.join(mkdtempSync(path.join(tmpdir(), "shepherd-pin-late-")), "late");
    const late = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 1000)`;
    const escape = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(late)}], { detached: true, stdio: 'inherit' }).unref(); setTimeout(() => {}, 10_000);`;
    const started = Date.now();
    const r = await pinCheck(dir, [process.execPath, "-e", escape], { ...opts, commit: sha, timeoutMs: 150 });

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(r).toMatchObject({ status: "unchecked", reason: "the green run hit the time limit: raise --timeout" });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_500);
    expect(existsSync(marker)).toBe(false); // it left the group, but carried the run's tag
  });

  test("when processes cannot be listed, pin proves nothing and runs nothing more: a leftover could fail the next run", async () => {
    const dir = repo();
    const bin = mkdtempSync(path.join(tmpdir(), "shepherd-pin-bin-"));
    const was = process.env.PATH;

    put(bin, "ps", "#!/bin/sh\necho 'ps: Operation not permitted' >&2\nexit 1\n");
    chmodSync(path.join(bin, "ps"), 0o755);
    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");

    process.env.PATH = `${bin}:${was}`;

    try {
      const r = await pinCheck(dir, NODE, { ...opts, commit: sha });

      expect(r).toMatchObject({ status: "unchecked", red: null, green: { cleanup: "could not list processes to stop the run's subprocesses (ps: ps: Operation not permitted): some may still be running" } });
      expect(r.reason).toStartWith("the green run's could not list processes");
    } finally {
      process.env.PATH = was;
    }
  });

  test("a run that prints past the capture limit is stopped and proves nothing", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");
    const flood = "const s = 'x'.repeat(1 << 20) + '\\n'; const w = () => process.stdout.write(s, w); w();";
    const r = await pinCheck(dir, [process.execPath, "-e", flood], { ...opts, commit: sha });

    expect(r).toMatchObject({ status: "unchecked", red: null, green: { overflow: true } });
    expect(r.reason).toStartWith("the green run printed more than 64 MiB");
  });

  test("Ctrl+C stops the running test's group and starts no later run", async () => {
    const dir = repo();
    const marker = path.join(mkdtempSync(path.join(tmpdir(), "shepherd-pin-late-")), "late");

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");
    const child = Bun.spawn(["bun", path.join(import.meta.dir, "cli.ts"), "pin", "--commit", sha, "--expect", "FAIL sum", "--", "sh", "-c", `sleep 1; touch '${marker}'`], { cwd: dir, stdout: "pipe", stderr: "pipe" });

    await Bun.sleep(500);
    child.kill("SIGINT");
    expect(await child.exited).toBe(130);
    await Bun.sleep(1_500);
    expect(existsSync(marker)).toBe(false);
  });

  test.each(["sha1", "sha256"])("a staged initial change includes both implementation and tests (%s)", async (format) => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-test-"));

    sh(dir, "init", "-q", `--object-format=${format}`);
    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    sh(dir, "add", "-A");

    expect(await pinCheck(dir, NODE, opts)).toMatchObject({ code: ["src/sum.js"], tests: ["test/sum.test.js"] });
  });

  test("a fix with no test, or a test with no fix, has nothing to check", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    expect((await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "fix sum") })).reason).toBe("the change adds or edits no test file");
    put(dir, "test/sum.test.js", PINS);
    expect((await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "test sum") })).reason).toBe("the change touches only tests: there is no code to take away");
  });

  test("an uncommitted fix that adds a module is checked in the working tree and left in place", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = require('./add.js').add;\n");
    put(dir, "src/add.js", "exports.add = (a, b) => a + b;\n");
    put(dir, "test/sum.test.js", PINS);
    const status = sh(dir, "status", "--porcelain");
    const r = await pinCheck(dir, NODE, opts);

    expect(r).toMatchObject({ pinned: true, code: ["src/add.js", "src/sum.js"] });
    expect(sh(dir, "status", "--porcelain")).toBe(status);
    expect(readFileSync(path.join(dir, "src/add.js"), "utf8")).toContain("a + b");
  });

  test("a failure that does not name the expected reason, or no expectation at all, leaves the pin unchecked", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");

    expect(await pinCheck(dir, NODE, { ...opts, commit: sha, expect: "a different test" })).toMatchObject({ status: "unchecked", evidence: null });
    expect((await pinCheck(dir, NODE, { timeoutMs: 30_000, commit: sha })).reason).toContain("pass --expect");
    expect((await pinCheck(dir, ["/no/such/runner"], { ...opts, commit: sha })).reason).toStartWith("the green run did not start");
  });

  test("the copy keeps symlinks and modes, and a test that writes or deletes files never touches the checkout", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "src/tool.sh", "#!/bin/sh\n");
    execFileSync("chmod", ["755", path.join(dir, "src/tool.sh")]);
    symlinkSync("sum.js", path.join(dir, "src/alias.js"));
    put(dir, "test/sum.test.js", `const fs = require('fs');
if (!fs.lstatSync('src/alias.js').isSymbolicLink() || !(fs.statSync('src/tool.sh').mode & 0o111)) { console.log('copy lost a type or mode'); process.exit(3); }
fs.rmSync('src', { recursive: true, force: true });
${PINS.replace("require('../src/sum.js')", "({ sum: (a, b) => a + b })")}`);
    const sha = commit(dir, "fix sum");
    const r = await pinCheck(dir, NODE, { ...opts, commit: sha });

    expect(r.green?.exit).toBe(0);
    expect(lstatSync(path.join(dir, "src/alias.js")).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(dir, "src/sum.js"), "utf8")).toBe(FIX);
    expect(sh(dir, "status", "--porcelain")).toBe("");
  });

  test("a commit is checked as it was committed, whatever later commits changed", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const sha = commit(dir, "fix sum");

    put(dir, "src/sum.js", `${FIX}// later\n`);
    commit(dir, "later");
    expect((await pinCheck(dir, NODE, { ...opts, commit: sha })).status).toBe("pinned");
    // Exit codes: 0 pinned, 1 unpinned, 2 unchecked or could not check.
    const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(import.meta.dir, "bin.ts"), "pin", ...args, "--", ...NODE], { cwd: dir, encoding: "utf8" });

    expect(cli("--commit", sha, "--expect", "FAIL sum").status).toBe(0);
    expect(cli("--commit", "HEAD").status).toBe(1); // a commit with no test file
    expect(cli("--commit", sha).status).toBe(2); // no --expect
    expect(cli("--commit", "no-such-ref").status).toBe(2);
  });

  test("dependencies are never copied through a symlink the checked state has", async () => {
    const dir = repo();
    const outside = mkdtempSync(path.join(tmpdir(), "shepherd-pin-outside-"));

    try {
      put(dir, ".gitignore", "node_modules\n");
      symlinkSync(outside, path.join(dir, "pkg"));
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const sha = commit(dir, "fix sum with pkg linked");

      // Today's checkout has a real pkg directory with installed dependencies where the commit had the link.
      unlinkSync(path.join(dir, "pkg"));
      put(dir, "pkg/node_modules/dep/index.js", "module.exports = 1;\n");

      await pinCheck(dir, NODE, { ...opts, commit: sha });

      expect(existsSync(path.join(outside, "node_modules"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("pin reads a commit as it is published: a replace ref never swaps its tree", async () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const fix = commit(dir, "fix sum");

      // A local stand-in for the fix commit whose tree lacks the fix: honoured, the green run would test it and fail.
      put(dir, "src/sum.js", "exports.sum = (a, b) => a - b;\n");
      const decoy = commit(dir, "decoy");

      sh(dir, "replace", fix, decoy);

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unqualified command resolves in the copy, not the checkout's node_modules/.bin", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      // The binary reports which tree it was launched from; it runs the test only from a copy.
      put(dir, "node_modules/.bin/runtests", `#!/bin/sh\ncase "$0" in "${realpathSync(dir)}"/*|"${dir}"/*) echo "launched from the original checkout"; exit 3;; esac\nexec "${process.execPath}" test/sum.test.js\n`);
      chmodSync(path.join(dir, "node_modules/.bin/runtests"), 0o755);
      commit(dir, "ignore deps");
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const sha = commit(dir, "fix sum");

      const invocation = spawnSync(process.execPath, [path.resolve(import.meta.dir, "cli.ts"), "pin", "--commit", sha, "--expect", opts.expect, "--", "runtests"], {
        cwd: dir,
        env: { ...process.env, PATH: `${path.join(dir, "node_modules/.bin")}${path.delimiter}${process.env.PATH}` },
        encoding: "utf8",
      });

      expect(JSON.parse(invocation.stdout)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin launched from a subdirectory runs in the same subdirectory of each copy", async () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const sha = commit(dir, "fix sum");

      // From test/, the command names its file relative to there, as a package's own test script would.
      expect(await pinCheck(dir, [process.execPath, "sum.test.js"], { ...opts, commit: sha, cwd: path.join(dir, "test") })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a subdirectory whose name starts with .. is still inside the checkout", async () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "..math/sum.test.js", PINS);
      const sha = commit(dir, "fix sum");

      expect(await pinCheck(dir, [process.execPath, "sum.test.js"], { ...opts, commit: sha, cwd: path.join(dir, "..math") })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a test at the repository root passes the control check", async () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "sum.test.js", PINS.replace("../src/sum.js", "./src/sum.js"));
      const sha = commit(dir, "fix sum");

      expect(await pinCheck(dir, [process.execPath, "sum.test.js"], { ...opts, commit: sha })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin runs an absolute test path against each copied checkout", async () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const sha = commit(dir, "fix sum");

      const result = await pinCheck(dir, [process.execPath, path.join(dir, "test/sum.test.js")], { ...opts, commit: sha });

      expect(result).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin refuses a repository whose graft file rewrites history", async () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const fix = commit(dir, "fix sum");

      writeFileSync(path.join(dir, ".git/info/grafts"), `${fix}\n`);

      await expect(pinCheck(dir, NODE, { ...opts, commit: fix })).rejects.toThrow("git grafts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a snapshot never deletes through a directory that became a symlink", async () => {
    const dir = repo();
    const outside = mkdtempSync(path.join(tmpdir(), "shepherd-pin-outside-"));

    try {
      put(dir, "lib/x.txt", "tracked\n");
      commit(dir, "track lib");
      writeFileSync(path.join(outside, "x.txt"), "the developer's file\n");
      rmSync(path.join(dir, "lib"), { recursive: true });
      symlinkSync(outside, path.join(dir, "lib"));

      dropSnapshot(snapshotTree(dir));

      expect(readFileSync(path.join(outside, "x.txt"), "utf8")).toBe("the developer's file\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("the control run never writes through a symlinked test file", async () => {
    const dir = repo();
    const outside = mkdtempSync(path.join(tmpdir(), "shepherd-pin-outside-"));

    try {
      const original = "if (require(process.cwd() + '/src/sum.js').sum(1, 2) !== 3) { console.log('FAIL sum'); process.exit(1); }\n";

      put(dir, "src/sum.js", FIX);
      writeFileSync(path.join(outside, "sum.test.js"), original);
      mkdirSync(path.join(dir, "test"), { recursive: true });
      symlinkSync(path.join(outside, "sum.test.js"), path.join(dir, "test/sum.test.js"));

      const result = await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "fix sum") });

      expect(result).toMatchObject({ status: "unchecked", reason: expect.stringContaining("symlink") });
      expect(readFileSync(path.join(outside, "sum.test.js"), "utf8")).toBe(original);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("rechecking a fix requires the selected head to contain the fix commit", async () => {
    const dir = repo();

    try {
      const base = sh(dir, "rev-parse", "HEAD").trim();

      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const fix = commit(dir, "fix sum");

      sh(dir, "switch", "--detach", "-q", base);
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const head = commit(dir, "independently fix sum");

      const result = await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix });

      expect(result).toMatchObject({ status: "unchecked", green: null, red: null });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a later edit to nearby lines does not conflict with reversing an independent fix", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b;\nexports.label = 'old';\n");
    commit(dir, "add label");
    put(dir, "src/sum.js", FIX + "exports.label = 'old';\n");
    put(dir, "test/sum.test.js", "if (require('../src/sum.js').label !== 'new') throw new Error('later edit was lost');\n" + PINS);
    const fix = commit(dir, "fix sum");
    put(dir, "src/sum.js", FIX + "exports.label = 'new';\n");
    const head = commit(dir, "update label");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("reversing an executable-bit fix restores the prior mode", async () => {
    const dir = repo();

    put(dir, "src/tool.sh", "#!/bin/sh\n");
    commit(dir, "add tool");
    chmodSync(path.join(dir, "src/tool.sh"), 0o755);
    put(dir, "test/sum.test.js", `const fs = require('node:fs');
if (!(fs.statSync('src/tool.sh').mode & 0o111)) { console.log('FAIL tool mode'); process.exit(1); }
`);
    const fix = commit(dir, "make tool executable");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix, expect: "FAIL tool mode" })).toMatchObject({ status: "pinned", evidence: "FAIL tool mode" });
  });

  test("a reverse hunk preserves an old line starting with two dashes", async () => {
    const dir = repo();

    put(dir, "src/query.sql", "-- old query\n");
    commit(dir, "add query");
    put(dir, "src/query.sql", "SELECT 1;\n");
    put(dir, "test/sum.test.js", `const query = require('node:fs').readFileSync('src/query.sql', 'utf8');
if (query !== '-- old query\\n' && query !== 'SELECT 1;\\n') throw new Error('unexpected query contents');
if (query !== 'SELECT 1;\\n') { console.log('FAIL query'); process.exit(1); }
`);
    const fix = commit(dir, "fix query");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix, expect: "FAIL query" })).toMatchObject({ status: "pinned", evidence: "FAIL query" });
  });

  test("reverse application preserves unchanged bytes in a non-UTF-8 text file", async () => {
    const dir = repo();
    const fixture = path.join(dir, "src/fixture.txt");

    writeFileSync(fixture, Buffer.from("caf\u00e9\nold\n", "latin1"));
    commit(dir, "add Latin-1 fixture");
    writeFileSync(fixture, Buffer.from("caf\u00e9\nnew\n", "latin1"));
    put(dir, "test/sum.test.js", `const fs = require('node:fs');
const text = fs.readFileSync('src/fixture.txt').toString('latin1');
if (!text.startsWith('caf\\u00e9\\n')) throw new Error('unchanged fixture bytes were corrupted');
if (!text.endsWith('new\\n')) { console.log('FAIL fixture'); process.exit(1); }
`);
    const fix = commit(dir, "update fixture value");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix, expect: "FAIL fixture" })).toMatchObject({ status: "pinned", evidence: "FAIL fixture" });
  });

  test("reverse application uses stored bytes rather than the repository's textconv display", async () => {
    const dir = repo();

    sh(dir, "config", "diff.summary.textconv", "head -n 1");
    put(dir, ".gitattributes", "src/fixture.txt diff=summary\n");
    put(dir, "src/fixture.txt", "header\nold\n");
    commit(dir, "add summarized fixture");
    put(dir, "src/fixture.txt", "header\nnew\n");
    put(dir, "test/sum.test.js", `const text = require('node:fs').readFileSync('src/fixture.txt', 'utf8');
if (!text.endsWith('new\\n')) { console.log('FAIL fixture'); process.exit(1); }
`);
    const fix = commit(dir, "update the hidden fixture line");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix, expect: "FAIL fixture" })).toMatchObject({ status: "pinned", evidence: "FAIL fixture" });
  });

  test("reverse application works when the repository omits diff path prefixes", async () => {
    const dir = repo();

    sh(dir, "config", "diff.noprefix", "true");
    put(dir, "src/sum.js", "exports.sum = require('./add.js').add;\n");
    put(dir, "src/add.js", "exports.add = (a, b) => a + b;\n");
    put(dir, "test/sum.test.js", PINS);
    const fix = commit(dir, "fix sum with a new helper");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("reverse application treats brackets in a source path literally", async () => {
    const dir = repo();

    put(dir, "src/[id].js", "exports.sum = (a, b) => a - b;\nexports.label = 'new';\n");
    put(dir, "src/i.js", "// sibling\nexports.label = 'old';\n");
    commit(dir, "add route and sibling");
    put(dir, "src/[id].js", FIX + "exports.label = 'new';\n");
    put(dir, "src/i.js", "// sibling\nexports.label = 'new';\n");
    put(dir, "test/sum.test.js", `const route = require('../src/[id].js');
if (route.label !== 'new') throw new Error('the unrelated route label was overwritten');
if (route.sum(1, 2) !== 3) { console.log('FAIL route sum'); process.exit(1); }
`);
    const fix = commit(dir, "fix route sum and update sibling label");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix, expect: "FAIL route sum" })).toMatchObject({ status: "pinned", evidence: "FAIL route sum" });
  });

  test("reversing a fix cannot modify a matching line in a different function", async () => {
    const dir = repo();

    const source = (first: number) => `exports.first = () => {
  return ${first};
};
exports.second = () => {
  return 3;
};
`;

    put(dir, "src/sum.js", source(2));
    commit(dir, "add functions");
    put(dir, "src/sum.js", source(3));
    put(dir, "test/sum.test.js", `const { first, second } = require('../src/sum.js');
if (first() < 3 || second() !== 3) { console.log('FAIL sum'); process.exit(1); }
`);
    const fix = commit(dir, "fix first function");
    put(dir, "src/sum.js", source(4));
    const head = commit(dir, "replace the fixed line");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix })).toMatchObject({ status: "unchecked" });
  });

  test("a historical pin uses the attributes of the selected commit", async () => {
    const dir = repo();

    put(dir, ".gitattributes", "src/number.txt text eol=crlf\n");
    put(dir, "src/number.txt", "2\n");
    commit(dir, "add CRLF fixture");
    put(dir, "src/number.txt", "3\n");
    put(dir, "test/sum.test.js", `const value = require('node:fs').readFileSync('src/number.txt', 'utf8');
if (value !== '3\\r\\n') { console.log('FAIL sum'); process.exit(1); }
`);
    const sha = commit(dir, "fix number");
    put(dir, ".gitattributes", "src/number.txt text eol=lf\n");
    commit(dir, "change checkout format later");

    expect(await pinCheck(dir, NODE, { ...opts, commit: sha })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("rechecking a fix on a later head works for a file checked out with CRLF", async () => {
    const dir = repo();

    put(dir, ".gitattributes", "src/number.txt text eol=crlf\n");
    put(dir, "src/number.txt", "2\n");
    commit(dir, "add CRLF fixture");
    put(dir, "src/number.txt", "3\n");
    put(dir, "test/sum.test.js", `const value = require('node:fs').readFileSync('src/number.txt', 'utf8');
if (value !== '3\\r\\n') { console.log('FAIL sum'); process.exit(1); }
`);
    const fix = commit(dir, "fix number");
    put(dir, "notes.txt", "unrelated follow-up\n");
    const head = commit(dir, "add notes");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("pin runs with PWD pointing to the copied checkout", () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", `const { realpathSync } = require('node:fs');
if (!process.env.PWD || realpathSync(process.env.PWD) !== process.cwd()) throw new Error('PWD does not name the current checkout');
${PINS}`);
      const sha = commit(dir, "fix sum");

      const invocation = spawnSync(process.execPath, [path.resolve(import.meta.dir, "cli.ts"), "pin", "--commit", sha, "--expect", opts.expect, "--", ...NODE], {
        cwd: dir,
        env: { ...process.env, PWD: dir },
        encoding: "utf8",
      });

      expect(JSON.parse(invocation.stdout)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin does not inherit the original checkout's npm invocation directory", () => {
    const dir = repo();

    try {
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", `const { realpathSync } = require('node:fs');
if (process.env.INIT_CWD && realpathSync(process.env.INIT_CWD) !== process.cwd()) throw new Error('INIT_CWD points outside the copy');
${PINS}`);
      const sha = commit(dir, "fix sum");

      const invocation = spawnSync(process.execPath, [path.resolve(import.meta.dir, "cli.ts"), "pin", "--commit", sha, "--expect", opts.expect, "--", ...NODE], {
        cwd: dir,
        env: { ...process.env, INIT_CWD: dir },
        encoding: "utf8",
      });

      expect(JSON.parse(invocation.stdout)).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("each run gets its own dependencies, so a test writing into node_modules never reaches the checkout", async () => {
    const dir = repo();

    put(dir, ".gitignore", "node_modules\n");
    put(dir, "node_modules/dep/index.js", "module.exports = 'pristine';\n");
    commit(dir, "ignore deps");
    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `require('fs').writeFileSync(require.resolve('dep'), "module.exports = 'written';\\n");
${PINS}`);
    const r = await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "fix sum") });

    expect(r.status).toBe("pinned");
    expect(readFileSync(path.join(dir, "node_modules/dep/index.js"), "utf8")).toBe("module.exports = 'pristine';\n");
  });

  test("pin copies installed dependencies under an ignored workspace directory", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "/tools/\n");
      put(dir, "tools/node_modules/dep/index.js", "module.exports = 3;\n");
      commit(dir, "ignore dependency contents");
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", `const expected = require('../tools/node_modules/dep');
if (require('../src/sum.js').sum(1, 2) !== expected) { console.log('FAIL sum'); process.exit(1); }
`);

      const result = await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "fix sum") });

      expect(result).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin copies ignored packages alongside a tracked file in node_modules", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules/*\n!node_modules/.keep\n");
      put(dir, "node_modules/.keep", "");
      put(dir, "node_modules/dep/index.js", "module.exports = 3;\n");
      commit(dir, "keep the dependency directory");
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", `const expected = require('dep');
if (require('../src/sum.js').sum(1, 2) !== expected) { console.log('FAIL sum'); process.exit(1); }
`);

      const result = await pinCheck(dir, NODE, { ...opts, commit: commit(dir, "fix sum") });

      expect(result).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an uncommitted fix is checked against the tree taken just before it, so an earlier fix's test cannot stand in", async () => {
    const dir = repo();

    // An earlier uncommitted fix, with its own test that fails without it.
    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const objects = sh(dir, "count-objects");
    const baseline = snapshotTree(dir);

    expect(sh(dir, "count-objects")).toBe(objects); // the snapshot writes nothing into the repository

    // The later fix changes behaviour no test covers.
    put(dir, "src/other.js", "exports.other = 1;\n");
    put(dir, "test/other.test.js", "// no assertion\n");

    expect((await pinCheck(dir, NODE, opts)).status).toBe("pinned"); // against HEAD, the earlier fix's test answers for it
    expect(await pinCheck(dir, NODE, { ...opts, before: baseline })).toMatchObject({ status: "unpinned", code: ["src/other.js"] });
    expect(() => dropSnapshot(dir)).toThrow("is not a snapshot");
    dropSnapshot(baseline);

    const empty = mkdtempSync(path.join(tmpdir(), "shepherd-pin-test-"));

    sh(empty, "init", "-q");
    dropSnapshot(snapshotTree(empty)); // a checkout with no files still gives a snapshot --drop accepts
    expect(existsSync(baseline)).toBe(false);
  });

  test("on a later head, --revert takes out only that fix, and leaves the check unchecked when later work conflicts", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", PINS);
    const fix = commit(dir, "fix sum");

    // Later work the red run must keep: a module the test needs, which a rollback to the fix's parent would remove.
    put(dir, "src/check.js", "exports.ok = true;\n");
    put(dir, "test/sum.test.js", `require('../src/check.js');\n${PINS}`);
    const later = commit(dir, "later work");

    expect(await pinCheck(dir, NODE, { ...opts, commit: later, revert: fix })).toMatchObject({ status: "pinned", code: ["src/sum.js"] });
    expect((await pinCheck(dir, NODE, { ...opts, commit: later, before: `${fix}^` })).status).not.toBe("pinned"); // rolling back to the fix's parent loses check.js

    put(dir, "src/sum.js", "exports.sum = (a, b) => b + a;\n");
    const conflicting = commit(dir, "rewrite sum");

    expect(await pinCheck(dir, NODE, { ...opts, commit: conflicting, revert: fix })).toMatchObject({ status: "unchecked", reason: expect.stringContaining("conflicts") });
  });

  test("a test imported under another name is still a test body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `import { test as check, expect } from 'bun:test';
const { sum } = require('../src/sum.js');
check('sum regression', () => {
  expect(sum(1, 2), 'sum adds its arguments').toBe(3);
});
`);
    const sha = commit(dir, "fix sum");

    expect(await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, commit: sha, expect: "sum adds its arguments" })).toMatchObject({ status: "pinned" });
  });

  test("a named function that a hook also runs is not evidence of a test body", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => a - b; exports.ready = true;\n");
    put(dir, "test/sum.test.js", `import { beforeEach, test, expect } from 'bun:test';
const subject = require('../src/sum.js');
const checkReady = () => {
  expect(subject.ready === true, 'sum fixture is ready').toBe(true);
};
beforeEach(checkReady);
test('sum regression', checkReady);
`);

    expect(await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, expect: "sum fixture is ready" })).toMatchObject({ status: "unchecked", evidence: null });
  });

  test("reversing a fix follows its lines when later work moves them, past an identical line elsewhere", async () => {
    const dir = repo();

    const source = (first: number, header = "") => `${header}exports.first = () => {
  return ${first};
};
exports.second = () => {
  return 3;
};
`;

    put(dir, "src/sum.js", source(2));
    commit(dir, "add functions");
    put(dir, "src/sum.js", source(3));
    put(dir, "test/sum.test.js", `const { first, second } = require('../src/sum.js');
if (first() !== 3 || second() !== 3) { console.log('FAIL sum'); process.exit(1); }
`);
    const fix = commit(dir, "fix first function");
    put(dir, "src/sum.js", source(3, "// sums\n// more\n"));
    const head = commit(dir, "add a header");

    expect(await pinCheck(dir, NODE, { ...opts, commit: head, revert: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
  });

  test("a Bun assertion whose diff runs long still counts as an assertion", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(dir, "test/sum.test.js", `import { test, expect } from 'bun:test';
const { sum } = require('../src/sum.js');
test('sum regression', () => {
  expect({ total: sum(1, 2), a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }, 'sum adds its arguments').toMatchObject({ total: 3, a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 });
});
`);
    const sha = commit(dir, "fix sum");

    expect(await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, commit: sha, expect: "sum adds its arguments" })).toMatchObject({ status: "pinned" });
  });

  test("a Go TestMain is a setup hook, not a test body", () => {
    const text = `package sum

import (
  "fmt"
  "os"
  "testing"
)

func TestMain(m *testing.M) {
  if Sum(1, 2) != 3 {
    fmt.Println("sum adds its arguments")
    os.Exit(1)
  }
  os.Exit(m.Run())
}

func TestSum(t *testing.T) {
  if Sum(1, 2) != 3 {
    t.Fatal("sum adds its arguments")
  }
}
`;

    expect(inTestBody("sum_test.go", text, text.indexOf('fmt.Println("sum adds its arguments")'))).toBe(false);
    expect(inTestBody("sum_test.go", text, text.indexOf('t.Fatal("sum adds its arguments")'))).toBe(true);

    const hookOnly = text.slice(0, text.indexOf("func TestSum"));

    expect(inTestBody("setup_test.go", hookOnly, hookOnly.indexOf('fmt.Println("sum adds its arguments")'))).toBe(false);
  });

  test("a control run that hits the time limit names the timeout, not a hook", async () => {
    const dir = repo();

    put(dir, "src/sum.js", FIX);
    put(
      dir,
      "test/sum.test.js",
      `const fs = require("fs");
const text = fs.readFileSync(__filename, "utf8");
if (!text.includes(["FAIL", "sum"].join(" "))) { setInterval(() => {}, 1000); }
else if (require("../src/sum.js").sum(1, 2) !== 3) { console.log("FAIL sum"); process.exit(1); }
`,
    );
    const r = await pinCheck(dir, [process.execPath, "test/sum.test.js"], { ...opts, commit: commit(dir, "fix sum"), timeoutMs: 2000 });

    expect(r.status).toBe("unchecked");
    expect(r.reason).toMatch(/time limit/);
  });

  test("pin refuses a timeout that is not a number of seconds", () => {
    const run = spawnSync(process.execPath, [path.resolve(import.meta.dir, "cli.ts"), "pin", "--timeout", "nope", "--expect", "FAIL sum", "--", process.execPath, "-e", "process.exit(0)"], { encoding: "utf8" });

    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--timeout takes a number of seconds");
    expect(run.stdout).not.toContain('"status"');
  });

  test("a Bun .not.toThrow() assertion counts as an assertion", async () => {
    const dir = repo();

    put(dir, "src/sum.js", "exports.sum = (a, b) => { if (a + b !== 3) throw new Error('bad sum'); return a + b; };\n");
    commit(dir, "sum that throws");
    put(dir, "src/sum.js", "exports.sum = (a, b) => a + b;\n");
    put(dir, "test/sum.test.js", `import { test, expect } from 'bun:test';
const { sum } = require('../src/sum.js');
test('sum regression', () => {
  expect(() => { if (sum(1, 2) !== 3) throw new Error('wrong'); sum(2, 2); }, 'sum never throws').not.toThrow();
});
`);
    const sha = commit(dir, "fix sum");

    expect(await pinCheck(dir, [process.execPath, "test", "test/sum.test.js"], { ...opts, commit: sha, expect: "sum never throws" })).toMatchObject({ status: "pinned" });
  });
});
