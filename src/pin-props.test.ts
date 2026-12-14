// Properties of pin's path handling, over generated inputs: the cases nobody thought to write down.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { subdirOf } from "./pin.ts";
import { childEnv, relocate } from "./pin-run.ts";

/**
 * NODE_OPTIONS as node splits it (checked against node 24): at a space outside "quotes"; in quotes a backslash escapes
 * the next character; a quote only toggles, so `""` alone makes no word and `a""b` is `ab`.
 */
function nodeWords(v: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quoted = false;

  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;

    if (c === " " && !quoted) {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }

    if (c === '"') quoted = !quoted;
    else if (quoted && c === "\\" && i + 1 < v.length) word = (word ?? "") + v[++i];
    else word = (word ?? "") + c;
  }

  if (word !== null) words.push(word);

  return words;
}

describe("pin's path handling, over generated inputs", () => {
  test("NODE_OPTIONS keeps its words; only paths into the checkout change", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd-prop-opts-"));
    const to = path.join(tmpdir(), "pin copy", "green");

    try {
      const plain = fc.stringMatching(/^[a-z=\-\t ."\\,/]{0,12}$/);
      const word = fc.oneof(plain, plain.map((s) => `${from}/${s}`), plain.map((s) => `--require=${from}/${s}`));
      // A value node accepts: words written back by quoting each one that needs it.
      const quote = (w: string) => (/[ "\\]/.test(w) || w === "" ? `"${w.replace(/["\\]/g, "\\$&")}"` : w);

      fc.assert(
        fc.property(fc.array(word, { maxLength: 5 }), (words) => {
          const value = words.map(quote).join(" ");
          const moved = relocate(from, to);
          const out = childEnv({ NODE_OPTIONS: value }, from, to).NODE_OPTIONS!;

          expect(nodeWords(out)).toEqual(nodeWords(value).map(moved));

          if (nodeWords(value).every((w) => moved(w) === w)) expect(out).toBe(value);
        }),
        { numRuns: 500 },
      );

      // Raw values, quotes unbalanced or not: one that names no path comes back byte for byte.
      fc.assert(
        fc.property(plain, (value) => {
          expect(childEnv({ NODE_OPTIONS: value }, from, to).NODE_OPTIONS).toBe(value);
        }),
        { numRuns: 500 },
      );
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });

  test("the launch directory is inside the checkout exactly when it resolves there", () => {
    const sandbox = mkdtempSync(path.join(tmpdir(), "shepherd-prop-sub-"));
    const root = path.join(sandbox, "a", "b", "root");

    try {
      mkdirSync(root, { recursive: true });
      const part = fc.constantFrom("..", ".", "x", "..x", ".x", "x y", "x,y");

      fc.assert(
        fc.property(fc.array(part, { maxLength: 3 }), (parts) => {
          const target = path.resolve(root, ...parts);

          mkdirSync(target, { recursive: true });
          const rel = path.relative(root, target);
          const inside = rel !== ".." && !rel.startsWith(`..${path.sep}`);

          expect(subdirOf(root, target)).toBe(inside ? rel : "");
        }),
        { numRuns: 300 },
      );
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("a mapped path reaches in the copy the file the original reaches in the checkout", () => {
    const sandbox = mkdtempSync(path.join(tmpdir(), "shepherd-prop-map-"));
    const from = path.join(sandbox, "live");
    const to = path.join(sandbox, "copy");

    try {
      // Odd names, a link to a sibling, one that climbs back up, and one to the root itself.
      for (const dir of ["a", "a b,c", "..d"]) {
        mkdirSync(path.join(from, dir), { recursive: true });
        writeFileSync(path.join(from, dir, "file.txt"), dir);
      }

      symlinkSync("a", path.join(from, "link"));
      symlinkSync("..", path.join(from, "a", "up"));
      symlinkSync(".", path.join(from, "self"));
      execFileSync("cp", ["-RP", from, to]);
      symlinkSync(from, path.join(sandbox, "alias")); // another spelling of the checkout

      const realFrom = realpathSync.native(from);
      const realTo = realpathSync.native(to);
      const roots = [from, realFrom, path.join(sandbox, "alias"), `${from}/../live`, `${sandbox}/./live`];
      const part = fc.constantFrom("a", "a b,c", "..d", "link", "up", "self", ".", "..", "file.txt", "nope");
      const moved = relocate(from, to);

      fc.assert(
        fc.property(fc.constantFrom(...roots), fc.array(part, { maxLength: 5 }), (root, parts) => {
          const original = [root, ...parts].join("/");
          let real: string;

          try {
            real = realpathSync.native(original);
          } catch {
            return; // reaches nothing: nothing to compare
          }

          const mapped = moved(original);
          const inside = real === realFrom || real.startsWith(realFrom + path.sep);

          if (inside) expect(realpathSync.native(mapped)).toBe(realTo + real.slice(realFrom.length));
          else expect(mapped).toBe(original);
        }),
        { numRuns: 1000 },
      );
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
