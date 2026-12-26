// Run one test command so that nothing it starts outlives it: its own process group, killed whole when it exits, times
// out, prints too much or is interrupted, and every process carrying its tag killed after. pin's runs go through here.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// cleanup: why the run's leftover subprocesses may not have been stopped, or null.
export type PinRun = { exit: number | null; signal: string | null; timed_out: boolean; overflow: boolean; launch_error: string | null; cleanup: string | null; tail: string };

export type Run = PinRun & { output: string };

// More output than this is a runaway command: stop it rather than hold it in memory.
export const CAPTURE_LIMIT = 64 * 1024 * 1024;

// How long to wait for output pipes once the command has exited and its group is dead: only a subprocess that left the
// group (its own session) can still hold them, and pin does not wait on it.
const PIPE_GRACE_MS = 200;

/** The test command running now and its run's tag, so an interrupt can kill what it started. */
export type Active = { child: ChildProcess | null; tag: string };

const TAG_VAR = "SHEPHERD_PIN_RUN";

/**
 * Kill every process carrying this run's tag in its environment: a subprocess that left the process group (its own
 * session, a daemon) still inherited the tag. shortcut: one that clears its environment escapes; upgrade to a cgroup or
 * a sandbox if a test runner does that.
 */
export function killTagged(tag: string): string | null {
  if (!tag) return null;
  const r = spawnSync("ps", ["eww", "-A", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

  // Without a process list nothing proves the run's subprocesses are gone: say so rather than report a clean stop.
  if (r.error || r.status !== 0) return `could not list processes to stop the run's subprocesses (ps: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}): some may still be running`;

  for (const line of (r.stdout ?? "").split("\n")) {
    const pid = Number(line.trim().split(/\s+/)[0]);

    if (!line.includes(`${TAG_VAR}=${tag}`) || !pid || pid === process.pid) continue;

    try {
      process.kill(pid, "SIGKILL");
    } catch {} // already gone
  }

  return null;
}

/**
 * Maps one value naming a path into `from` to the same path inside `to`: a whole absolute path, or the value of
 * `--flag=<path>`. Commas, spaces and any other character are part of the path. The checkout part is the shortest
 * prefix that resolves to `from` (so /var for /private/var counts, and a link inside the checkout that points back at
 * it stays in the tail). The tail is kept as written and followed inside `to`, whose links are the selected commit's;
 * a `..` that climbs out of the checkout itself (repo/../shared) leaves the value as it was.
 */
export function relocate(from: string, to: string) {
  const checkout = statSync(from, { bigint: true });

  let top: string;

  try {
    top = realpathSync.native(to);
  } catch {
    top = path.resolve(to);
  }

  const resolves = (p: string) => {
    try {
      // By identity, not realpath: Bun's collapses `link/..` by spelling, and the kernel follows the link first.
      const at = statSync(p, { bigint: true });

      return at.ino === checkout.ino && at.dev === checkout.dev;
    } catch {
      return false;
    }
  };

  // Walk the tail inside `to` as the kernel would: a link is followed before a later `..` applies.
  const stays = (tail: string) => {
    let cur = top;

    for (const part of tail.split("/")) {
      if (part === "" || part === ".") continue;

      if (part === "..") {
        if (cur === top) return false; // above the checkout: not a path into it
        cur = path.dirname(cur);
        continue;
      }

      cur = path.join(cur, part);

      try {
        if (lstatSync(cur).isSymbolicLink()) cur = realpathSync.native(cur);
      } catch {} // missing: the rest is read by its spelling

      if (cur !== top && !cur.startsWith(top + path.sep)) return true; // the copy's own link leads out: follow it
    }

    return true;
  };

  const mapPath = (p: string) => {
    if (!p.startsWith("/")) return p;

    for (let e = 1; e <= p.length; e++) {
      if (e < p.length && p[e] !== "/") continue;

      if (!resolves(p.slice(0, e))) continue;

      const tail = p.slice(e);

      if (stays(tail)) return to + tail;
      // The tail climbs out of this spelling (live/../live): a longer prefix may still be the checkout.
    }

    return p;
  };

  // A file: URL (node's --import takes one) maps as the path it names.
  const mapOne = (v: string) => {
    if (!v.startsWith("file:")) return mapPath(v);

    let p: string;
    let url: URL;

    try {
      url = new URL(v);
      p = fileURLToPath(url);
    } catch {
      return v; // not a local file URL
    }

    const moved = mapPath(p);

    // The query and fragment reach the module as import.meta.url: keep them.
    return moved === p ? v : pathToFileURL(moved).href + url.search + url.hash;
  };

  return (value: string) => {
    const flag = /^(-[^=\s]*=)(.*)$/s.exec(value);

    return flag ? flag[1]! + mapOne(flag[2]!) : mapOne(value);
  };
}

/**
 * The test's environment: every value that names the original checkout names the copy instead. NODE_OPTIONS is read
 * as node reads it, words with "quoted" ones whole; every other value as a list split at the path delimiter (one entry
 * when it holds none). PWD and OLDPWD are the copy whatever they held.
 */
export function childEnv(env: NodeJS.ProcessEnv, from: string, to: string) {
  const moved = relocate(from, to);

  // Node's own NODE_OPTIONS rules: words split at a space (only a space: a tab is part of the word) outside "quotes", and
  // a backslash in quotes escapes the next character. A word that changed is written back quoted when it needs to be, so a copy path with a space
  // stays one word.
  const words = (v: string) => {
    const parsed: string[] = [];
    let word: string | null = null;
    let quoted = false;

    for (let i = 0; i < v.length; i++) {
      const c = v[i]!;

      if (!quoted && c === " ") {
        if (word !== null) parsed.push(word);
        word = null;
        continue;
      }

      // A quote only toggles: `""` alone makes no word, as in node.
      if (c === '"') quoted = !quoted;
      else if (quoted && c === "\\" && i + 1 < v.length) word = (word ?? "") + v[++i];
      else word = (word ?? "") + c;
    }

    if (word !== null) parsed.push(word);

    if (quoted) return v; // unbalanced: node refuses it anyway, leave it for node to report

    const quote = (w: string) => (/[ "\\]/.test(w) ? `"${w.replace(/["\\]/g, "\\$&")}"` : w);
    const mapped = parsed.map(moved);

    // Nothing moved: hand node the value exactly as it was.
    return mapped.every((w, i) => w === parsed[i]) ? v : mapped.map(quote).join(" ");
  };

  const mapped = (k: string, v: string) => (k === "NODE_OPTIONS" ? words(v) : v.split(path.delimiter).map(moved).join(path.delimiter));
  const out = Object.fromEntries<string>(Object.entries(env).flatMap(([k, v]) => (v === undefined ? [] : [[k, mapped(k, v)] as const])));

  return Object.assign(out, { PWD: to, OLDPWD: to });
}

/**
 * Run the command in its own process group and kill the whole group when the command exits, times out, prints past
 * CAPTURE_LIMIT, or the user interrupts: none of a test's subprocesses outlives the run or writes after it. `active`
 * holds the running child, so an interrupt can kill its group.
 */
export function run(root: string, cmd: string[], timeoutMs: number, active: Active, from: string, subdir = ""): Promise<Run> {
  return new Promise((resolve) => {
    const tag = Math.random().toString(36).slice(2, 14);
    // The copy's own subdirectory where the command was launched from one (a package in a monorepo).
    const cwd = path.join(root, subdir);
    const env = { ...childEnv(process.env, from, root), PWD: cwd, OLDPWD: cwd, [TAG_VAR]: tag };
    const moved = relocate(from, root);
    // An argument naming the checkout (a test file, --config=<path>) names the copy, or both runs test the original.
    const args = cmd.map(moved);
    const child = spawn(args[0]!, args.slice(1), { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let overflow = false;
    let exit: number | null = null;
    let signal: string | null = null;

    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {} // the group already exited
    };

    const take = (b: Buffer) => {
      size += b.length;

      if (size <= CAPTURE_LIMIT) chunks.push(b);
      else if (!overflow) {
        overflow = true;
        killGroup();
      }
    };

    let settled = false;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const done = (launchError: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      const cleanup = killTagged(tag);

      active.child = null;
      active.tag = "";
      const output = Buffer.concat(chunks).toString("utf8").trimEnd();

      resolve({ exit, signal, timed_out: timedOut, overflow, launch_error: launchError, cleanup, tail: output.split("\n").slice(-20).join("\n"), output });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);

    active.child = child;
    active.tag = tag;
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.once("error", (e) => done(e.message)); // never started: no exit or close follows
    // Kill what the command left behind before waiting for its pipes, which a leftover subprocess could hold open.
    child.once("exit", (code, sig) => {
      exit = code;
      signal = sig;
      killGroup();
      grace = setTimeout(() => done(null), PIPE_GRACE_MS);
    });
    child.once("close", () => done(null));
  });
}
