import { describe, expect, test } from "bun:test";
import { existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pinCheck } from "./pin.ts";
import { commit, FIX, NODE, opts, PINS, put, repo, sh } from "./pin.fixtures.ts";

describe("pin's installed dependencies in a historical state", () => {
  test("a workspace package linked in node_modules is each run's own copy", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "node_modules/.keep", "");
      sh(dir, "add", "-f", "node_modules/.keep");
      put(dir, "packages/sum/index.js", "exports.sum = (a, b) => a - b;\n");
      commit(dir, "workspace package");
      put(dir, "packages/sum/index.js", FIX);
      put(dir, "test/sum.test.js", PINS.replace("'../src/sum.js'", "'sum'"));
      const fix = commit(dir, "fix the workspace sum");

      symlinkSync("../packages/sum", path.join(dir, "node_modules/sum")); // as a workspace install links it

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an absolute workspace link inside a cloned node_modules points into each copy", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "packages/sum/index.js", "exports.sum = (a, b) => a - b;\n");
      commit(dir, "workspace package");
      put(dir, "packages/sum/index.js", FIX);
      put(dir, "test/sum.test.js", PINS.replace("'../src/sum.js'", "'sum'"));
      const fix = commit(dir, "fix the workspace sum");

      put(dir, "node_modules/other/index.js", ""); // node_modules is ignored whole, so it is cloned whole
      symlinkSync(path.join(dir, "packages/sum"), path.join(dir, "node_modules/sum"));

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a workspace link through another spelling of the checkout points into each copy", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "packages/sum/index.js", "exports.sum = (a, b) => a - b;\n");
      put(dir, "packages/wrong/index.js", "exports.sum = () => 3;\n"); // where a lexically collapsed alias/.. would lead
      symlinkSync("packages/sum/inner", path.join(dir, "alias"));
      put(dir, "packages/sum/inner/.keep", "");
      commit(dir, "workspace package");
      put(dir, "packages/sum/index.js", FIX);
      put(dir, "test/sum.test.js", PINS.replace("'../src/sum.js'", "'sum'"));
      const fix = commit(dir, "fix the workspace sum");

      put(dir, "node_modules/other/index.js", "");
      // Through the root's other spelling (/var for /private/var on macOS), and through alias/.. into packages/sum.
      symlinkSync(`${tmpdir()}/${path.basename(dir)}/alias/..`, path.join(dir, "node_modules/sum"));

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an absolute workspace link into the checkout points into each copy", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "node_modules/.keep", "");
      sh(dir, "add", "-f", "node_modules/.keep");
      put(dir, "packages/sum/index.js", "exports.sum = (a, b) => a - b;\n");
      commit(dir, "workspace package");
      put(dir, "packages/sum/index.js", FIX);
      put(dir, "test/sum.test.js", PINS.replace("'../src/sum.js'", "'sum'"));
      const fix = commit(dir, "fix the workspace sum");

      symlinkSync(path.join(dir, "packages/sum"), path.join(dir, "node_modules/sum"));

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a dangling symlink nothing uses in node_modules does not stop the check", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "node_modules/.keep", "");
      sh(dir, "add", "-f", "node_modules/.keep");
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const fix = commit(dir, "fix sum");

      symlinkSync("nowhere", path.join(dir, "node_modules/broken")); // ignored, listed on its own

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a historical state that tracked a file in node_modules still gets the installed packages", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "node_modules/.keep", "");
      sh(dir, "add", "-f", "node_modules/.keep");
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", "require('dep');\n" + PINS);
      const fix = commit(dir, "fix sum, test it with dep");

      sh(dir, "rm", "-q", "--cached", "node_modules/.keep");
      commit(dir, "stop tracking node_modules/.keep");
      rmSync(path.join(dir, "node_modules/.keep"));
      put(dir, "node_modules/dep/index.js", "module.exports = 1;\n"); // installed, ignored

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
      expect(existsSync(path.join(dir, "node_modules/.keep"))).toBe(false); // the checkout itself is untouched
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an installed file where the historical state has a directory leaves the state's directory", async () => {
    const dir = repo();

    try {
      put(dir, ".gitignore", "node_modules\n");
      put(dir, "node_modules/optional/index.js", "module.exports = 'tracked';\n");
      sh(dir, "add", "-f", "node_modules/optional/index.js");
      put(dir, "src/sum.js", FIX);
      put(dir, "test/sum.test.js", PINS);
      const fix = commit(dir, "fix sum");

      sh(dir, "rm", "-q", "-r", "--cached", "node_modules/optional");
      commit(dir, "stop tracking optional");
      rmSync(path.join(dir, "node_modules/optional"), { recursive: true });
      put(dir, "node_modules/.keep", "");
      sh(dir, "add", "-f", "node_modules/.keep");
      commit(dir, "list node_modules package by package");
      put(dir, "node_modules/optional", "an ignored file now\n");

      expect(await pinCheck(dir, NODE, { ...opts, commit: fix })).toMatchObject({ status: "pinned", evidence: "FAIL sum" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
