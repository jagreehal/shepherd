import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commit, put, repo, sh } from "./pin.fixtures.ts";
import { change, dropSnapshot, sealSnapshot, snapshotCommit, snapshotTree } from "./pin-state.ts";

test("a snapshot of a commit is its own files, whatever the checkout holds, and runs no hook or filter", () => {
  const dir = repo();
  const ran = path.join(dir, ".git", "ran");

  put(dir, ".gitattributes", "*.big filter=probe\n*.crlf text eol=crlf\n");
  put(dir, "a.big", "pointer\n");
  put(dir, "b.crlf", "x\n");
  put(dir, "bin.dat", "\0\u0001");
  symlinkSync("b.crlf", path.join(dir, "link"));
  const sha = commit(dir, "files");

  // `git worktree add` runs both.
  sh(dir, "config", "filter.probe.smudge", `sh -c 'echo filter >> "${ran}"; cat'`);
  writeFileSync(path.join(dir, ".git", "hooks", "post-checkout"), `#!/bin/sh\necho hook >> "${ran}"\n`, { mode: 0o755 });
  put(dir, "a.big", "edited\n");
  put(dir, "untracked.js", "1;\n");
  sh(dir, "sparse-checkout", "set", "--no-cone", "/a.big"); // files a sparse checkout leaves out are still the commit's
  rmSync(ran, { force: true });
  const status = sh(dir, "status", "--porcelain");
  const baseline = snapshotCommit(dir, sha);
  const files = path.join(baseline, "files");

  try {
    expect(existsSync(ran)).toBe(false);
    expect(readFileSync(path.join(files, "a.big"), "utf8")).toBe("pointer\n");
    expect(readFileSync(path.join(files, "b.crlf"), "utf8")).toBe("x\r\n");
    expect(readFileSync(path.join(files, "bin.dat"), "utf8")).toBe("\0\u0001");
    expect(lstatSync(path.join(files, "link")).isSymbolicLink()).toBe(true);
    expect(existsSync(path.join(files, "src", "sum.js"))).toBe(true);
    expect(existsSync(path.join(files, "untracked.js"))).toBe(false);
    expect(sh(dir, "status", "--porcelain")).toBe(status); // the developer's index and tree are as they were
    expect(sh(dir, "worktree", "list").trim().split("\n")).toHaveLength(1);
  } finally {
    dropSnapshot(baseline);
  }

  expect(existsSync(baseline)).toBe(false);
  expect(() => snapshotCommit(dir, "no-such-commit")).toThrow();
});

test("a snapshot names each nested repository it leaves out, for a commit and for the working tree", () => {
  const [dir, lib] = [repo(), repo()];

  put(dir, "vendor/plain.js", "1;\n");
  sh(dir, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "vendor/a lib");
  const sha = commit(dir, "add a submodule");

  // Not staged as a submodule yet: git lists it as an untracked directory, with nothing in the index.
  sh(dir, "clone", "-q", lib, "vendor/new lib");
  put(dir, "loose/file.js", "1;\n"); // an ordinary untracked directory is copied, not reported
  const submodule = 'nested repository left out: "vendor/a lib"';

  for (const [args, named] of [[["--commit", sha], [submodule]], [[], [submodule, 'nested repository left out: "vendor/new lib"']]] as const) {
    const run = spawnSync(process.execPath, [path.join(import.meta.dir, "bin.ts"), "pin", "--snapshot", ...args], { cwd: dir, encoding: "utf8" });

    expect({ status: run.status, stderr: run.status === 0 ? "" : run.stderr }).toEqual({ status: 0, stderr: "" });
    const snapshot = run.stdout.trim();

    try {
      expect(existsSync(path.join(dir, "vendor", "a lib", "src", "sum.js"))).toBe(true); // the checkout has its files
      expect(existsSync(path.join(snapshot, "files", "vendor", "a lib", "src", "sum.js"))).toBe(false); // the copy does not
      expect(existsSync(path.join(snapshot, "files", "vendor", "plain.js"))).toBe(true);
      expect(existsSync(path.join(snapshot, "files", "vendor", "new lib", "src", "sum.js"))).toBe(false);
      expect(existsSync(path.join(snapshot, "files", "loose", "file.js"))).toBe(args.length === 0);
      expect(run.stderr.split("\n").filter((l) => l.startsWith("nested repository"))).toEqual([...named]);
    } finally {
      dropSnapshot(snapshot);
    }
  }
});

test("a snapshot's files and the paths it names come from one commit, even when HEAD moves between reads", () => {
  const [dir, lib] = [repo(), repo()];
  const later = sh(dir, "rev-parse", "HEAD").trim();

  sh(dir, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "vendor");
  put(dir, "first.js", "1;\n");
  commit(dir, "the commit HEAD names first");

  // A git that moves HEAD to a commit with no submodule and no first.js, right after the first command that reads HEAD.
  const bin = path.join(dir, ".git", "bin");
  const git = Bun.which("git")!;

  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\n"${git}" "$@"; code=$?\ncase "$*" in *HEAD*) [ -e "${bin}/moved" ] || { : > "${bin}/moved"; "${git}" update-ref HEAD ${later}; } ;; esac\nexit $code\n`, { mode: 0o755 });

  const run = spawnSync(process.execPath, [path.join(import.meta.dir, "bin.ts"), "pin", "--snapshot", "--commit", "HEAD"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });

  expect({ status: run.status, stderr: run.status === 0 ? "" : run.stderr }).toEqual({ status: 0, stderr: "" });
  const snapshot = run.stdout.trim();

  try {
    expect(sh(dir, "rev-parse", "HEAD").trim()).toBe(later);
    expect({ first: existsSync(path.join(snapshot, "files", "first.js")), named: run.stderr.includes('nested repository left out: "vendor"') }).toEqual({ first: true, named: true });
  } finally {
    dropSnapshot(snapshot);
  }
});

test("sealing a snapshot removes the links that lead outside it, keeps the rest, and leaves their targets alone", () => {
  const dir = repo();
  const outside = repo();

  put(outside, "index.js", 'module.exports = "outside";\n');
  symlinkSync("missing.js", path.join(outside, "dangling"));
  put(dir, "own/index.js", 'module.exports = "copy";\n');
  const snapshot = snapshotTree(dir);
  const files = path.join(snapshot, "files");
  const link = (target: string, at: string) => symlinkSync(target, path.join(files, at));
  const load = (name: string) => spawnSync(process.execPath, ["-e", `console.log(require("${name}"))`], { cwd: files, encoding: "utf8" });

  try {
    mkdirSync(path.join(files, "node_modules"));
    mkdirSync(`${files}\n`); // a sibling whose name starts with the copy's own
    link(outside, "node_modules/linked"); // as `npm link` leaves it
    link(path.join(outside, "index.js"), "src/source.js");
    link(outside, "src/new\nline");
    link("missing.js", "src/dangling.js");
    link(`${files}\n`, "src/sibling");
    link("../own", "node_modules/own");
    link("..", "src/top");

    for (const name of ["linked", "./src/source.js"]) expect(load(name).stdout.trim()).toBe("outside");

    const seal = spawnSync(process.execPath, [path.join(import.meta.dir, "bin.ts"), "pin", "--seal", snapshot], { cwd: dir, encoding: "utf8" });

    expect({ status: seal.status, stderr: seal.status === 0 ? "" : seal.stderr }).toEqual({ status: 0, stderr: "" });
    expect(seal.stdout.trim().split("\n")).toEqual(["node_modules/linked", "src/dangling.js", "src/new\nline", "src/sibling", "src/source.js"].map((p) => `link removed: ${JSON.stringify(p)}`));

    for (const name of ["linked", "./src/source.js"]) expect(load(name).status).not.toBe(0);

    expect(load("own").stdout.trim()).toBe("copy");
    expect(lstatSync(path.join(files, "src", "top")).isSymbolicLink()).toBe(true);
    expect(sealSnapshot(snapshot)).toEqual([]);
    expect(lstatSync(path.join(outside, "dangling")).isSymbolicLink()).toBe(true); // the walk stays in the copy
    expect(() => sealSnapshot(dir)).toThrow("is not a snapshot");
  } finally {
    dropSnapshot(snapshot);
  }
});

test("a baseline snapshot holding a link to its own parent compares as unchanged", () => {
  const dir = repo();

  symlinkSync("..", path.join(dir, "src", "top"));
  const baseline = snapshotTree(dir);

  try {
    expect(change(dir, null, baseline).files).toEqual([]);
  } finally {
    dropSnapshot(baseline);
  }
});
