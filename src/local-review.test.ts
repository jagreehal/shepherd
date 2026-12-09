import { afterAll, describe, expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { failure, findings, localReview } from "./local-review.ts";

const dirs: string[] = [];

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const usage = { inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 50, text: 50, reasoning: 0 } };

const refusal = {
  verdict: "REFUSE",
  reasoning: "One house rule broken.",
  risk: "low",
  issues: ["sub/a.ts:1 off by one: add(1) returns 3, should return 2. Fix: add 1."],
  standards: [{ source: "sub/REVIEW.md", finding: "sub/a.ts:1 no var: `Use const.` Fix: const." }],
  next_steps: "",
  change_summary: "Adds add().",
};

type ToolInput = Partial<typeof refusal> | { pattern: string } | { path: string };

const calls = (...each: [toolName: string, input: ToolInput][]) => ({
  content: each.map(([toolName, input], i) => ({ type: "tool-call" as const, toolCallId: String(i), toolName, input: JSON.stringify(input) })),
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage,
  warnings: [],
});

const submit = (input: ToolInput) => calls(["submit_verdict", input]);

const approval = { ...refusal, verdict: "APPROVE", issues: [], standards: [] };

/** A repository with REVIEW.md at the root, in sub/ and in tests/ (a directory whose REVIEW.md never applies), all committed. */
const repo = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "shepherd-local-review-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });

  dirs.push(dir);
  mkdirSync(path.join(dir, "sub", "tests"), { recursive: true });
  writeFileSync(path.join(dir, "REVIEW.md"), "- Root rule: results, not throws.\n");
  writeFileSync(path.join(dir, "sub", "REVIEW.md"), "- Sub rule: use const.\n");
  writeFileSync(path.join(dir, "sub", "tests", "REVIEW.md"), "- Tests rule: never applies.\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "rules");

  return dir;
};

describe("local review", () => {
  test("reviews the uncommitted change under the root and nearer REVIEW.md, skipping one under tests/, and lists its findings", async () => {
    const dir = repo();
    const model = new MockLanguageModelV4({ doGenerate: [submit(refusal)] });

    writeFileSync(path.join(dir, "sub", "a.ts"), "var add = (x: number) => x + 2;\n");
    const verdict = await localReview(dir, { base: "HEAD", model });
    const sent = JSON.stringify(model.doGenerateCalls[0]?.prompt);

    expect(sent).toContain("Root rule: results, not throws.");
    expect(sent).toContain("Sub rule: use const.");
    expect(sent).not.toContain("Tests rule");
    expect(sent).toContain("var add = (x: number) => x + 2;");
    expect(findings(verdict!)).toEqual(["- sub/a.ts:1 off by one: add(1) returns 3, should return 2. Fix: add 1.", "- sub/a.ts:1 no var: `Use const.` Fix: const. (sub/REVIEW.md)"]);
  });

  test("a verdict that is no approval is never clean, even with no issue listed", async () => {
    const dir = repo();

    writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
    const review = async (verdict: string) => findings((await localReview(dir, { base: "HEAD", model: new MockLanguageModelV4({ doGenerate: [submit({ ...approval, verdict, reasoning: "Could not rule out a race." })] }) }))!);

    expect(await review("ESCALATE")).toEqual(["- not cleared: Could not rule out a race."]);
    expect(await review("REFUSE")).toEqual(["- not cleared: Could not rule out a race."]);
    expect(await review("APPROVE")).toEqual([]);
  });

  test("an approval that never read the part of the diff the prompt cut is not clean", async () => {
    const dir = repo();

    writeFileSync(path.join(dir, "a.ts"), "// filler\n".repeat(45_000));
    writeFileSync(path.join(dir, "z.ts"), "export const z = 1;\n");
    const model = new MockLanguageModelV4({ doGenerate: [submit(approval), submit(approval)] });

    expect(findings((await localReview(dir, { base: "HEAD", model }))!).join()).toContain("z.ts");
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("The diff below is cut");
  });

  test("names the callers and tests of what the change rewrites", async () => {
    const dir = repo();
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });

    writeFileSync(path.join(dir, "price.ts"), "export const price = (n: number) => n;\n");
    writeFileSync(path.join(dir, "price.test.ts"), "// covers price\n");
    writeFileSync(path.join(dir, "cart.ts"), 'import { price } from "./price.ts";\n\nprice(1);\n');
    git("add", ".");
    git("commit", "-qm", "price");
    writeFileSync(path.join(dir, "price.ts"), "export const price = (n: string) => n;\n");
    const model = new MockLanguageModelV4({ doGenerate: [submit(approval)] });

    await localReview(dir, { base: "HEAD", model });
    const sent = JSON.stringify(model.doGenerateCalls[0]?.prompt);

    expect(sent).toMatch(/price: named in [^\\]*cart\.ts/);
    expect(sent).toContain("price.ts: tests in price.test.ts");
  });

  test("files that change while the model reads them hold an approval back", async () => {
    const dir = repo();

    writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");

    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        writeFileSync(path.join(dir, "a.ts"), "export const a = 2;\n");

        return submit(approval);
      },
    });

    expect(findings((await localReview(dir, { base: "HEAD", model }))!)).toEqual(["- not cleared: The files changed while the review ran. Review again."]);
  });

  test("a credential in the change is a finding and reaches no model", async () => {
    const dir = repo();
    const model = new MockLanguageModelV4({ doGenerate: [] });

    writeFileSync(path.join(dir, "config.ts"), `export const key = "sk_live_${"a1B2".repeat(6)}";\n`);

    expect(findings((await localReview(dir, { base: "HEAD", model }))!).join()).toContain("config.ts");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  test("the model can search new untracked files, and cannot read gitignored ones", async () => {
    const dir = repo();

    writeFileSync(path.join(dir, ".gitignore"), ".env\n");
    writeFileSync(path.join(dir, ".env"), "TOKEN=hunter2\n");
    symlinkSync(".env", path.join(dir, "link"));
    writeFileSync(path.join(dir, "new.ts"), "export const fresh = 1;\n");

    const model = new MockLanguageModelV4({
      doGenerate: [calls(["grep", { pattern: "fresh|hunter" }], ["glob", { pattern: "*" }], ["read_file", { path: ".env" }], ["read_file", { path: "link" }], ["read_file", { path: "new.ts" }]), submit(approval)],
    });

    await localReview(dir, { base: "HEAD", model });
    const seen = JSON.stringify(model.doGenerateCalls[1]?.prompt);

    expect(seen).toContain("new.ts:1:export const fresh = 1;");
    expect(seen).toContain("1\\texport const fresh = 1;");
    expect(seen).toContain("path is gitignored");
    expect(seen).not.toContain("hunter2");
  });

  test("no tool the model calls runs a command the repository configures", async () => {
    const dir = repo();
    const marker = path.join(dir, ".git", "ran");

    writeFileSync(path.join(dir, ".gitattributes"), "*.ts filter=evil\n");
    writeFileSync(path.join(dir, "new.ts"), "export const fresh = 1;\n");

    for (const [key, cmd] of [["core.fsmonitor", `echo fsmonitor >> '${marker}'`], ["filter.evil.clean", `echo filter >> '${marker}'; cat`]] as const) execFileSync("git", ["config", key, cmd], { cwd: dir });
    const model = new MockLanguageModelV4({ doGenerate: [calls(["grep", { pattern: "fresh" }], ["glob", { pattern: "*" }], ["read_file", { path: "new.ts" }]), submit(approval)] });

    await localReview(dir, { base: "HEAD", model });
    expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain("new.ts:1:export const fresh = 1;");
    expect(existsSync(marker)).toBe(false);
  });

  test("no change reaches no model", async () => {
    const model = new MockLanguageModelV4({ doGenerate: [] });

    expect(await localReview(repo(), { base: "HEAD", model })).toBeNull();
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe("shepherd local review", () => {
  const review = async (dir: string, url: string, timeout: string, bin = "") => {
    const started = Date.now();

    const child = Bun.spawn(["bun", path.join(import.meta.dir, "cli.ts"), "local", "review", "--base", "HEAD", "--timeout", timeout], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SHEPHERD_MODEL: "openai-compatible/m", OPENAI_COMPATIBLE_BASE_URL: url, OPENAI_COMPATIBLE_API_KEY: "k" },
      stdout: "pipe",
      stderr: "pipe",
    });

    const stderr = await new Response(child.stderr).text();

    return { code: await child.exited, stderr, ms: Date.now() - started };
  };

  const changed = () => {
    const dir = repo();

    writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");

    return dir;
  };

  test("a model that never answers ends at the time limit with exit 2 and what to do", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });

    try {
      const r = await review(changed(), `${server.url}v1`, "3");

      expect(r.code).toBe(2);
      expect(r.stderr).toContain("the time limit ran out before a verdict");
      expect(r.ms).toBeLessThan(10_000);
    } finally {
      await server.stop(true);
    }
  });

  test.each([["repository discovery", " rev-parse --show-toplevel "], ["the capture", " diff "]])("the time limit covers %s", async (_, call) => {
    const bin = mkdtempSync(path.join(tmpdir(), "shepherd-slow-git-"));

    dirs.push(bin);
    writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *"${call}"*) exec sleep 12;; esac\nexec '${Bun.which("git")}' "$@"\n`, { mode: 0o755 });
    const r = await review(changed(), "http://127.0.0.1:1/v1", "3", bin);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain("the time limit ran out before a verdict");
    expect(r.ms).toBeLessThan(10_000);
  });

  test("a refused key names the model, the key's variable and the local fix", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ error: { message: "Forbidden" } }, { status: 403 }) });

    try {
      const r = await review(changed(), `${server.url}v1`, "15");

      expect(r.code).toBe(2);
      expect(r.stderr).toContain("openai-compatible/m, key from OPENAI_COMPATIBLE_API_KEY");
      expect(r.stderr).toContain("The provider refused the key: `shepherd gate config` shows which key is set.");
    } finally {
      await server.stop(true);
    }
  });

  test("outside a repository it gives git's own reason", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shepherd-no-repo-"));

    dirs.push(dir);
    const r = await review(dir, "http://127.0.0.1:1/v1", "15");

    expect(r.code).toBe(2);
    expect(r.stderr).toContain("local review did not run: fatal: not a git repository");
  });

  test("a rate limit and an outage word their fix without a PR", () => {
    const at = (statusCode: number) => failure(Object.assign(new Error("x"), { statusCode }));

    for (const text of [at(429), at(503)]) {
      expect(text).toContain("review again");
      expect(text).not.toContain("/gate");
    }
  });
});
