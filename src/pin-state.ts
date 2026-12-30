// Capture a change for pin: the state a check runs on (a commit, the working tree, a --snapshot), the state before it, and
// a disposable copy of either, written as git would check it out, with its own clone of the installed dependencies.
import { execFileSync, spawnSync } from "node:child_process";
import { type Dirent, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitEnv, gitSafe } from "../gate/src/git-safe.ts";
import { git } from "./local.ts";
import { relocate } from "./pin-run.ts";

/** The empty tree in the repository's own object format (SHA-1 or SHA-256); hash-object without -w writes nothing. */
const emptyTree = (repoRoot: string) => git(repoRoot, ["hash-object", "-t", "tree", "/dev/null"]).trim();

/** One file of a captured state: a git object, or a file on disk copied byte for byte. */
export type Source = { mode: string; object: string; attrs: string } | { mode: string; from: string }; // attrs: the tree whose .gitattributes check it out

type Change = { before: string; after: State; files: string[]; old: (paths: string[]) => State };

export type State = Map<string, Source>;

const split = (out: string) => out.split("\0").filter(Boolean);

const has = (cwd: string, spec: string) => spawnSync("git", [...gitSafe(cwd), "cat-file", "-e", spec], { cwd, env: gitEnv() }).status === 0;

const SNAPSHOT_FILES = "files";

/** A tree's files, for the paths given or all of it. */
export function treeState(repoRoot: string, tree: string, paths?: string[]): State {
  if (tree === emptyTree(repoRoot)) return new Map();
  const out = split(git(repoRoot, ["ls-tree", "-r", "-z", "--full-tree", tree, ...(paths ? ["--", ...paths] : [])]));

  // ls-tree reads paths as patterns: keep only the paths asked for, so src/[id].js never brings src/i.js along.
  const wanted = paths && new Set(paths);

  return new Map(
    out.flatMap((line) => {
      const [meta, file] = [line.slice(0, line.indexOf("\t")), line.slice(line.indexOf("\t") + 1)];
      const [mode, type, object] = meta.split(" ");

      return type === "blob" && (!wanted || wanted.has(file)) ? [[file, { mode: mode!, object: object!, attrs: tree }] as const] : []; // submodules have no content here
    }),
  );
}

/** A file on disk as a source, or null for a directory or nothing. */
function diskSource(from: string): Source | null {
  if (!existsSync(from) && !isLink(from)) return null;
  const stat = lstatSync(from);

  if (stat.isDirectory()) return null; // a submodule

  return { mode: stat.isSymbolicLink() ? "120000" : stat.mode & 0o111 ? "100755" : "100644", from };
}

/** The working tree's files git would list (tracked and untracked, ignored ones left out), read from disk. */
function workingState(repoRoot: string): State {
  return new Map(
    split(git(repoRoot, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"])).flatMap((f) => {
      // A tracked path whose directory is now a symlink is gone, as git sees it: reading it would read the link's target.
      const src = beyondLink(repoRoot, f) ? null : diskSource(path.join(repoRoot, f));

      return src ? [[f, src] as const] : []; // deleted in the working tree
    }),
  );
}

/** Every file and link under `dir`. A link is listed, never entered: Bun's recursive readdir follows it. */
const walk = (dir: string): Dirent[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [e]));

/** The files of a snapshot directory. */
function snapshotState(dir: string): State {
  const root = path.join(dir, SNAPSHOT_FILES);

  return new Map(
    walk(root).flatMap((e) => {
      const src = diskSource(path.join(e.parentPath, e.name));

      return src && "from" in src ? [[path.relative(root, src.from), src] as const] : [];
    }),
  );
}

const sameBytes = (a: Source, b: Source): boolean => {
  if (!("from" in a) || !("from" in b) || a.mode !== b.mode) return false;

  if (a.mode === "120000") return readlinkSync(a.from) === readlinkSync(b.from);

  return statSync(a.from).size === statSync(b.from).size && readFileSync(a.from).equals(readFileSync(b.from));
};

/** The full SHA a ref names now. Resolve a ref once and pass this on: HEAD can move between two reads. */
export const commitSha = (repoRoot: string, ref: string): string => git(repoRoot, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();

/** A new snapshot directory holding what `fill` writes, gone again when it fails. */
function newSnapshot(fill: (files: string, dir: string) => void): string {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "shepherd-pin-snapshot-"));
  const files = path.join(dir, SNAPSHOT_FILES);

  try {
    mkdirSync(files); // an empty working tree is still a snapshot
    fill(files, dir);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  return dir;
}

/**
 * Copy the working tree's files, byte for byte, into a disposable directory and return its path: a baseline to pass
 * as `--before` for the next uncommitted fix. Nothing enters the repository; delete the directory when done.
 */
export const snapshotTree = (repoRoot: string): string =>
  newSnapshot((files) => {
    for (const [f, src] of workingState(repoRoot)) writeEntry(repoRoot, files, f, src);
  });

/** Copy a commit's files the same way, running no hook or filter: a Git LFS file stays a pointer. */
export const snapshotCommit = (repoRoot: string, sha: string): string =>
  newSnapshot((files, dir) => {
    // An index of its own: one checkout for the whole commit, and the developer's index stays as it is.
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };

    git(repoRoot, ["read-tree", sha], env);
    git(repoRoot, [`--attr-source=${sha}`, "checkout-index", "--all", `--prefix=${files}/`], env);
  });

/**
 * The repositories inside this one that a snapshot leaves out: submodules, of which git holds only a commit, and in the
 * working tree a nested repository not staged yet, which git lists as an untracked directory (`vendor/`).
 */
export function leftOut(repoRoot: string, commit?: string): string[] {
  const entries = split(git(repoRoot, commit === undefined ? ["ls-files", "-z", "--stage"] : ["ls-tree", "-r", "-z", "--full-tree", commit]));
  const staged = entries.filter((e) => e.startsWith("160000 ")).map((e) => e.slice(e.indexOf("\t") + 1));
  const untracked = commit === undefined ? split(git(repoRoot, ["ls-files", "-z", "--others", "--exclude-standard"])) : [];

  return [...staged, ...untracked.filter((f) => f.endsWith("/")).map((f) => f.slice(0, -1))];
}

/** Only a directory --snapshot made: --drop deletes what this accepts. */
const isSnapshot = (dir: string) => path.isAbsolute(dir) && path.dirname(dir) === realpathSync(tmpdir()) && path.basename(dir).startsWith("shepherd-pin-snapshot-") && existsSync(path.join(dir, SNAPSHOT_FILES));

/**
 * Delete every link in a snapshot that leads outside it, dangling ones included, and return their paths. Code run in the
 * copy then loads and writes only the copy's own files.
 */
export function sealSnapshot(dir: string): string[] {
  if (!isSnapshot(dir)) throw new Error(`${dir} is not a snapshot shepherd pin --snapshot made`);
  const files = path.join(dir, SNAPSHOT_FILES);

  const inside = (link: string) => {
    try {
      return !path.relative(files, realpathSync(link)).split(path.sep).includes("..");
    } catch {
      return false; // it leads nowhere
    }
  };

  const links = walk(files).filter((e) => e.isSymbolicLink()).map((e) => path.join(e.parentPath, e.name));
  const leaving = links.filter((link) => !inside(link));

  for (const link of leaving) unlinkSync(link);

  return leaving.map((link) => path.relative(files, link)).sort();
}

/** Delete a snapshot directory, whether its fix pinned or not. */
export function dropSnapshot(dir: string): void {
  if (!isSnapshot(dir)) throw new Error(`${dir} is not a snapshot shepherd pin --snapshot made`);
  rmSync(dir, { recursive: true, force: true });
}

/** The state a check runs on, the files that differ from the state before, and a reader for that earlier state. */
export function change(repoRoot: string, commit: string | null, beforeArg?: string): Change {
  const tree = (ref: string) => git(repoRoot, ["rev-parse", "--verify", `${ref}^{tree}`]).trim();

  if (commit) {
    const before = beforeArg ? tree(beforeArg) : has(repoRoot, `${commit}^`) ? tree(`${commit}^`) : emptyTree(repoRoot);
    const files = split(git(repoRoot, ["diff-tree", "-r", "--no-renames", "--name-only", "-z", before, commit]));

    return { before, after: treeState(repoRoot, commit), files, old: (paths) => treeState(repoRoot, before, paths) };
  }

  const after = workingState(repoRoot);

  if (beforeArg && isSnapshot(beforeArg)) {
    // A baseline taken just before a fix (`--snapshot`) keeps earlier uncommitted fixes out of this one.
    const was = snapshotState(beforeArg);
    const files = [...new Set([...after.keys(), ...was.keys()])].filter((f) => !after.has(f) || !was.has(f) || !sameBytes(after.get(f)!, was.get(f)!)).sort();

    return { before: beforeArg, after, files, old: (paths) => new Map(paths.flatMap((p) => (was.has(p) ? [[p, was.get(p)!] as const] : []))) };
  }

  const before = beforeArg ? tree(beforeArg) : has(repoRoot, "HEAD") ? tree("HEAD") : emptyTree(repoRoot);
  // git diff reads the working tree as git would store it, so a line-ending conversion is no change.
  const tracked = split(git(repoRoot, ["diff", "--no-renames", "--no-textconv", "--no-ext-diff", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/", "--name-only", "-z", before]));
  const files = [...new Set([...tracked, ...split(git(repoRoot, ["ls-files", "-z", "--others", "--exclude-standard"]))])].sort();

  return { before, after, files, old: (paths) => treeState(repoRoot, before, paths) };
}

class GitFailed extends Error {}

type Reversed = { text: string; mode: string };

type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number; removed: string[]; added: string[] };

/** The hunks of a zero-context diff, or null when a line has no final newline (the line-by-line path does not handle it). */
function hunks(diff: string): Hunk[] | null {
  if (diff.includes("\n\\ ")) return null;
  const out: Hunk[] = [];
  // Lines still owed to the open hunk: a removed "-- old query" reads "--- old query", which is content, not a header.
  let owed = 0;

  for (const line of diff.split("\n")) {
    const hunk = out.at(-1);

    if (owed > 0 && hunk && (line.startsWith("-") || line.startsWith("+"))) {
      (line.startsWith("-") ? hunk.removed : hunk.added).push(line.slice(1));
      owed--;
      continue;
    }

    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);

    if (h) {
      if (owed) return null; // the previous hunk ended short
      out.push({ oldStart: Number(h[1]), oldCount: Number(h[2] ?? 1), newStart: Number(h[3]), newCount: Number(h[4] ?? 1), removed: [], added: [] });
      owed = out.at(-1)!.oldCount + out.at(-1)!.newCount;
    } else if (owed) return null; // a context line or anything else inside a zero-context hunk: not what this reads
  }

  return owed || out.some((h) => h.removed.length !== h.oldCount || h.added.length !== h.newCount) ? null : out;
}

/**
 * One file of `commit` with `fix`'s change to it taken out at the fix's own place, in git's stored form; null when that
 * place cannot be shown: the file is new, gone or binary, later work touched the fix's lines, or the text there differs.
 * Each fix hunk is carried to `commit` through the fix-to-commit diff, never matched by text, so an identical line
 * elsewhere is never the one changed.
 */
function reverseInPlace(g: (args: string[]) => Buffer, commit: string, fix: string, file: string): Reversed | null {
  const modeAt = (rev: string) => g(["ls-tree", rev, "--", file]).toString().split(" ")[0] || null;
  const [before, fixed, head] = [modeAt(`${fix}^`), modeAt(fix), modeAt(commit)];

  if (!before || !fixed || !head) return null;

  // A mode the fix changed goes back only if the head still has the fix's mode; a later change to it is not ours to undo.
  if (before !== fixed && head !== fixed) return null;
  const mode = before !== fixed ? before : head;
  // The stored bytes in the canonical form, whatever the repository's config: no textconv or external diff driver, no
  // relative paths, a/ and b/ prefixes even under diff.noprefix.
  // latin1 maps each byte to one character and back, so bytes that are not UTF-8 come through untouched.
  const own = g(["diff", "-U0", "--no-renames", "--no-color", "--no-textconv", "--no-ext-diff", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/", `${fix}^`, fix, "--", file]).toString("latin1");
  const later = g(["diff", "-U0", "--no-renames", "--no-color", "--no-textconv", "--no-ext-diff", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/", fix, commit, "--", file]).toString("latin1");

  if (own.includes("Binary files") || later.includes("Binary files")) return null;

  // One file per diff, or the hunks belong to more than this file.
  if ([own, later].some((d) => (d.match(/^diff --git /gm) ?? []).length > 1)) return null;
  const fixHunks = hunks(own);
  const laterHunks = hunks(later);

  if (!fixHunks || !laterHunks) return null;
  const lines = g(["cat-file", "blob", `${commit}:${file}`]).toString("latin1").split("\n");

  // Bottom up, so earlier hunks keep their line numbers.
  for (const h of [...fixHunks].reverse()) {
    // The fix's lines in its own version: [from, to). An insertion of nothing still has a place, between two lines.
    const from = h.newCount ? h.newStart : h.newStart + 1;
    const to = from + h.newCount;
    let shift = 0;

    for (const l of laterHunks) {
      const lFrom = l.oldCount ? l.oldStart : l.oldStart + 1;
      const lTo = lFrom + l.oldCount;

      // Later work that touches the fix's lines, or edits right at an empty one's place: no line-by-line answer.
      if (lFrom < to && lTo > from) return null;

      if (!h.newCount && lFrom === from) return null;

      if (lTo <= from) shift += l.newCount - l.oldCount;
    }

    const at = from - 1 + shift;

    if (lines.slice(at, at + h.newCount).join("\n") !== h.added.join("\n")) return null;
    lines.splice(at, h.newCount, ...h.removed);
  }

  return { text: lines.join("\n"), mode };
}

/**
 * Take one fix's diff out of a later commit, in git's stored form, then check the result out into `dir` with that commit's
 * attributes. It works in a throwaway index and object store beside `scratch`, reading the repository's objects
 * through an alternate, so nothing is written to the repository. Returns the conflict, or null.
 */
export function revertInto(repoRoot: string, dir: string, commit: string, fix: string, code: string[], scratch: string): string | null {
  const objects = path.join(scratch, "objects");

  mkdirSync(objects);

  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(scratch, "index"),
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: path.resolve(repoRoot, git(repoRoot, ["rev-parse", "--git-path", "objects"]).trim()),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_LITERAL_PATHSPECS: "1", // a path is a path: src/[id].js must not match src/i.js
  };

  // Every git call must succeed: a failed lookup would read as a deletion, a failed read as an empty file.
  const g = (args: string[], input?: Buffer): Buffer => {
    const r = spawnSync("git", [...gitSafe(repoRoot), ...args], { cwd: repoRoot, env: gitEnv(env), input, maxBuffer: 256 * 1024 * 1024 });

    if (r.status !== 0) throw new GitFailed(`git ${args[0] === "--attr-source=" + commit ? args[1] : args[0]} failed: ${(r.stderr?.toString().trim().split("\n")[0] || r.error?.message) ?? `exit ${r.status}`}`);

    return r.stdout;
  };

  try {
    g(["read-tree", commit]);

    // First line by line at the fix's own place, so a later edit on the next line keeps; then three-way, which fails when
    // later work changed the fix's own lines.
    const exact = code.map((f) => [f, reverseInPlace(g, commit, fix, f)] as const);

    if (exact.every(([, r]) => r !== null))
      for (const [f, r] of exact) {
        const object = g(["hash-object", "-w", "--stdin", "--no-filters"], Buffer.from(r!.text, "latin1")).toString().trim();

        g(["update-index", "--cacheinfo", `${r!.mode},${object},${f}`]);
      }
    else g(["apply", "--cached", "--3way", "-R", "--whitespace=nowarn"], g(["diff", "--binary", "--no-color", "--no-renames", "--no-textconv", "--no-ext-diff", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/", `${fix}^`, fix, "--", ...code]));

    // Exact entries only: `ls-files -- dir` lists what is under a directory too.
    const entries = new Map(
      split(g(["ls-files", "-s", "-z", "--", ...code]).toString()).map((line) => {
        const [meta, file] = [line.slice(0, line.indexOf("\t")), line.slice(line.indexOf("\t") + 1)];
        const [mode, object] = meta.split(" ");

        return [file, { mode: mode!, object: object! }] as const;
      }),
    );

    // Clear every path first: a file and a directory can swap places.
    for (const f of code) rmSync(path.join(dir, f), { recursive: true, force: true });

    for (const f of code) {
      const entry = entries.get(f);

      if (!entry) continue; // the fix added it
      const dest = path.join(dir, f);

      mkdirSync(path.dirname(dest), { recursive: true });

      if (entry.mode === "120000") symlinkSync(g(["cat-file", "blob", entry.object]).toString(), dest);
      else {
        writeFileSync(dest, g([`--attr-source=${commit}`, "cat-file", "--filters", `--path=${f}`, entry.object]));
        chmodSync(dest, entry.mode === "100755" ? 0o755 : 0o644);
      }
    }

    return null;
  } catch (error) {
    if (error instanceof GitFailed) return error.message;
    throw error;
  }
}

/** Does a directory on the way to `file` under `root` resolve through a symlink? */
const beyondLink = (root: string, file: string) => file.split("/").slice(0, -1).some((_, i, parts) => isLink(path.join(root, ...parts.slice(0, i + 1))));

/** Write one file into a copy: a symlink stays a symlink, an executable stays executable, a blob is checked out as git would write it. */
export function writeEntry(repoRoot: string, dir: string, file: string, src: Source): void {
  const dest = path.join(dir, file);

  // Never clear or write through a symlink the copy already holds: it can point at the developer's own files.
  if (beyondLink(dir, file)) throw new Error(`${file} sits under a symlink in the copy; refusing to write through it`);
  rmSync(dest, { recursive: true, force: true }); // a directory where the old file was
  mkdirSync(path.dirname(dest), { recursive: true });

  if ("from" in src) {
    if (src.mode === "120000") symlinkSync(readlinkSync(src.from), dest);
    else copyFileSync(src.from, dest);
  } else if (src.mode === "120000") symlinkSync(execFileSync("git", [...gitSafe(repoRoot), "cat-file", "blob", src.object], { cwd: repoRoot, env: gitEnv() }).toString(), dest);
  // The state's own attributes, not the checkout's: a later commit can change a file's line endings.
  else writeFileSync(dest, execFileSync("git", [...gitSafe(repoRoot), `--attr-source=${src.attrs}`, "cat-file", "--filters", `--path=${file}`, src.object], { cwd: repoRoot, env: gitEnv(), maxBuffer: 256 * 1024 * 1024 }));

  if (src.mode !== "120000") chmodSync(dest, src.mode === "100755" ? 0o755 : 0o644);
}

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** A copy-on-write clone where the filesystem has one (APFS, btrfs, XFS), else a plain copy: never a link back. */
export function cloneTree(from: string, to: string): void {
  const args = process.platform === "darwin" ? ["-cR", from, to] : ["-a", "--reflink=auto", from, to];
  const r = spawnSync("cp", args, { stdio: "ignore" });

  // macOS cp -c fails across volumes; copy instead.
  if (r.status !== 0 && process.platform === "darwin" && spawnSync("cp", ["-R", from, to], { stdio: "ignore" }).status === 0) return;

  if (r.status !== 0) throw new Error(`could not copy ${from}: cp exited ${r.status}`);
}

/** Installed dependencies are ignored by git: give the copy its own clone of each node_modules, so a test that writes there writes the copy. */
export function cloneDependencies(repoRoot: string, dir: string): void {
  for (const entry of split(git(repoRoot, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]))) {
    // git names the outermost ignored directory, so node_modules can sit anywhere beneath it.
    for (const rel of nodeModulesIn(repoRoot, entry.replace(/\/$/, ""))) {
      // The copy is another state's tree: where it has a symlink, copying would write wherever the link points.
      if (beyondLink(dir, rel) || isLink(path.join(dir, rel))) continue;
      const live = path.join(repoRoot, rel);

      // A package linked inside node_modules (a workspace package): keep the link, so each run reaches its own copy of
      // the package, not the live checkout's. keepLinksInside re-points an absolute one.
      if (isLink(live) && path.basename(rel) !== "node_modules") {
        if (!existsSync(path.join(dir, rel)) && !isLink(path.join(dir, rel))) {
          mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
          symlinkSync(readlinkSync(live), path.join(dir, rel));
          keepLinksInside(repoRoot, dir, path.join(dir, rel));
        }

        continue;
      }

      let source: string;

      try {
        source = realpathSync(path.join(repoRoot, rel)); // a linked node_modules: clone what it holds
      } catch {
        source = path.join(repoRoot, rel); // a dangling link: copy the link as it is, for whatever needs it to dangle
      }

      // The state already has this directory (it tracked node_modules/.keep): add what is installed around its files.
      if (existsSync(path.join(dir, rel))) {
        // Merge only directory into directory: otherwise the state's entry stands as it is.
        if (lstatSync(path.join(dir, rel)).isDirectory() && lstatSync(source).isDirectory()) addMissing(source, path.join(dir, rel));
        keepLinksInside(repoRoot, dir, path.join(dir, rel));
        continue;
      }

      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      cloneTree(source, path.join(dir, rel));
      keepLinksInside(repoRoot, dir, path.join(dir, rel));
    }
  }
}

/**
 * Re-point every absolute link at or under `at` (never following one) that leads into the checkout, so it leads to the
 * same place in the copy `dir`: a workspace install can link a package by absolute path, and the run would read the
 * live package instead of its own state's. The target maps as pin maps any path (`relocate`): any spelling of the
 * checkout counts, and the rest is kept as written, so `alias/../dep` follows the copy's own `alias`.
 */
function keepLinksInside(repoRoot: string, dir: string, at: string, moved = relocate(repoRoot, dir)): void {
  let stat: ReturnType<typeof lstatSync>;

  try {
    stat = lstatSync(at);
  } catch {
    return;
  }

  if (stat.isSymbolicLink()) {
    const to = readlinkSync(at);
    const there = path.isAbsolute(to) ? moved(to) : to;

    if (there !== to) {
      rmSync(at);
      symlinkSync(there, at); // absolute, as it was: a relative form would collapse `..` before the link is followed
    }

    return;
  }

  if (stat.isDirectory()) for (const name of readdirSync(at)) keepLinksInside(repoRoot, dir, path.join(at, name), moved);
}

/** Clone each entry of `from` that `to` lacks; what `to` has wins, and a symlink in `to` is never entered. */
function addMissing(from: string, to: string): void {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const target = path.join(to, e.name);
    let there: ReturnType<typeof lstatSync> | null = null;

    try {
      there = lstatSync(target);
    } catch {} // missing: clone it whole

    if (!there) cloneTree(path.join(from, e.name), target);
    else if (there.isDirectory() && e.isDirectory()) addMissing(path.join(from, e.name), target);
  }
}

/** Every node_modules at or under an ignored path, never looking inside one or following a symlink. */
function nodeModulesIn(repoRoot: string, rel: string): string[] {
  // A node_modules holding a tracked file is listed package by package: an ignored path inside one is a dependency.
  if (rel.split("/").includes("node_modules")) return [rel];

  const abs = path.join(repoRoot, rel);

  if (isLink(abs) || !existsSync(abs) || !lstatSync(abs).isDirectory()) return [];

  return readdirSync(abs, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? nodeModulesIn(repoRoot, path.join(rel, e.name)) : []));
}
