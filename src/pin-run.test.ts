import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { childEnv, relocate } from "./pin-run.ts";

const put = (dir: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

describe("pin's path relocation", () => {
  test("pin relocates paths when the checkout name contains spaces", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd pin checkout-"));
    const to = path.join(tmpdir(), "pin", "green");

    try {
      const env = childEnv({ PATH: `${from}/node_modules/.bin${path.delimiter}/usr/bin` }, from, to);

      expect(env.PATH).toBe(`${to}/node_modules/.bin${path.delimiter}/usr/bin`);
      expect(relocate(from, to)(path.join(from, "test/sum.test.js"))).toBe(path.join(to, "test/sum.test.js"));
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });

  test("a copy path with a space stays one NODE_OPTIONS word", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd-pin-opts-"));
    const to = path.join(tmpdir(), "pin copy", "green");

    try {
      const env = childEnv({ NODE_OPTIONS: `--require=${from}/preload.cjs --inspect "--title=a \\"b\\""` }, from, to);

      expect(env.NODE_OPTIONS).toBe(`"--require=${to}/preload.cjs" --inspect "--title=a \\"b\\""`);
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });

  test("pin relocates a checkout alias whose name contains spaces", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-alias-"));
    const from = path.join(dir, "checkout");
    const alias = path.join(dir, "checkout alias");
    const to = path.join(dir, "copy");

    try {
      mkdirSync(from);
      symlinkSync(from, alias);

      const env = childEnv({ PATH: `${alias}/node_modules/.bin${path.delimiter}/usr/bin` }, from, to);

      expect(env.PATH).toBe(`${to}/node_modules/.bin${path.delimiter}/usr/bin`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin does not relocate an unrelated sibling whose name starts with the checkout name", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-sibling-"));
    const from = path.join(dir, "checkout");
    const sibling = path.join(dir, "checkout fixtures");
    const to = path.join(dir, "copy");

    try {
      mkdirSync(from);
      put(sibling, "config.mjs", "export default {};\n");
      const config = path.join(sibling, "config.mjs");

      expect(relocate(from, to)(config)).toBe(config);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin relocates an absolute checkout path with a dot segment in its prefix", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-dot-"));
    const from = path.join(dir, "checkout");
    const to = path.join(dir, "copy");

    try {
      put(from, "test.js", "// test entry\n");

      expect(relocate(from, to)(`${dir}/./checkout/test.js`)).toBe(path.join(to, "test.js"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin relocates a direct test path when the checkout name contains a comma", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd,pin,"));
    const to = path.join(tmpdir(), "pin", "green");

    try {
      const file = "test/sum.test.js";

      put(from, file, "// test entry\n");
      expect(relocate(from, to)(path.join(from, file))).toBe(path.join(to, file));
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });

  test("pin preserves an internal symlink that points at the live checkout root", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-root-link-"));
    const from = path.join(dir, "live");
    const to = path.join(dir, "copy");

    try {
      mkdirSync(from);
      put(to, "check.txt", "wrong target");
      put(to, "nested/check.txt", "selected target");
      symlinkSync(".", path.join(from, "link"));
      symlinkSync("nested", path.join(to, "link"));

      const relocated = relocate(from, to)(path.join(from, "link/check.txt"));

      expect(readFileSync(relocated, "utf8")).toBe("selected target");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin leaves symlink resolution to the selected checkout", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd-pin-path-"));
    const to = path.join(tmpdir(), "pin", "green");

    try {
      put(from, "current.js", "// working tree target\n");
      symlinkSync("current.js", path.join(from, "test-entry.js"));

      expect(relocate(from, to)(path.join(from, "test-entry.js"))).toBe(path.join(to, "test-entry.js"));
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });

  test("pin resolves a parent segment after following the copied symlink", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-symlink-"));
    const from = path.join(dir, "live");
    const to = path.join(dir, "copy");

    try {
      mkdirSync(from);
      put(to, "nested/child/placeholder", "");
      put(to, "nested/check.txt", "selected target");
      put(to, "check.txt", "wrong target");
      symlinkSync("nested/child", path.join(to, "link"));

      const relocated = relocate(from, to)(`${from}/link/../check.txt`);

      expect(readFileSync(relocated, "utf8")).toBe("selected target");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin leaves an absolute path outside the checkout at its original location", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd-pin-path-"));
    const to = path.join(tmpdir(), "pin", "green");
    const external = `${from}/../shared/config.mjs`;

    try {
      expect(path.resolve(relocate(from, to)(external))).toBe(path.resolve(external));
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });

  test("pin relocates a file URL used as a Node preload", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-url-"));
    const from = path.join(dir, "checkout");
    const to = path.join(dir, "copy");

    try {
      put(from, "preload.mjs", "export {};\n");
      const option = (root: string) => `--import=${pathToFileURL(path.join(root, "preload.mjs"))}`;

      expect(childEnv({ NODE_OPTIONS: option(from) }, from, to).NODE_OPTIONS).toBe(option(to));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin keeps a preload URL's query and fragment when relocating it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-url-"));
    const from = path.join(dir, "checkout");
    const to = path.join(dir, "copy");

    try {
      put(from, "preload.mjs", "export {};\n");
      const option = (root: string) => `--import=${pathToFileURL(path.join(root, "preload.mjs"))}?profile=test#setup`;

      expect(childEnv({ NODE_OPTIONS: option(from) }, from, to).NODE_OPTIONS).toBe(option(to));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pin preserves a tab within an unquoted Node option value", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-pin-options-"));

    try {
      const env = childEnv({ NODE_OPTIONS: "--title=a\tb" }, dir, path.join(dir, "copy"));

      expect(env.NODE_OPTIONS).toContain("a\tb");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the environment's paths into the checkout name the copy, wherever they sit in a value", () => {
    const from = mkdtempSync(path.join(tmpdir(), "shepherd-pin-env-"));
    const to = path.join(tmpdir(), "pin", "green");

    try {
      const env = childEnv({ NODE_OPTIONS: `--require=${from}/preload.cjs --import ${from}/hook.mjs`, PATH: `${from}/node_modules/.bin:/usr/bin`, OTHER: `${from}/../shared` }, from, to);

      expect(env.NODE_OPTIONS).toBe(`--require=${to}/preload.cjs --import ${to}/hook.mjs`);
      expect(env.PATH).toBe(`${to}/node_modules/.bin:/usr/bin`);
      expect(env.OTHER).toBe(`${from}/../shared`);
    } finally {
      rmSync(from, { recursive: true, force: true });
    }
  });
});
