import { describe, expect, test } from "bun:test";
import { environmentLock, type Gh, githubSetup, pickModel } from "./setup.ts";

describe("first-run setup", () => {
  test("the flag wins, then the policy's model, so a rerun never moves it; then SHEPHERD_MODEL; then the first key present", () => {
    expect(pickModel("bedrock/eu.amazon.nova-pro-v1:0", { value: "openai/gpt-5.5", source: ".shepherd/config.yml" }, {})).toEqual({ model: "bedrock/eu.amazon.nova-pro-v1:0", key: "AWS_BEARER_TOKEN_BEDROCK", why: "--model", chosen: true });
    expect(pickModel(undefined, { value: "openai/gpt-5.5", source: ".shepherd/packs/team.yml" }, { ANTHROPIC_API_KEY: "a", SHEPHERD_MODEL: "opencode-go/beam-free" })).toEqual({ model: "openai/gpt-5.5", key: "OPENAI_API_KEY", why: "models.loop from .shepherd/packs/team.yml", chosen: false });
    expect(pickModel(undefined, undefined, { SHEPHERD_MODEL: "opencode-go/beam-free", ANTHROPIC_API_KEY: "a" })).toMatchObject({ model: "opencode-go/beam-free", key: "OPENCODE_API_KEY", chosen: true });
    expect(pickModel(undefined, undefined, { ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" })).toMatchObject({ model: "anthropic/claude-opus-5", key: "ANTHROPIC_API_KEY", chosen: true });
    expect(pickModel(undefined, undefined, { OPENCODE_API_KEY: "  " })).toBeNull(); // what a workflow passes for an unset secret
  });

  test("sets each secret on stdin, and a secret it cannot set becomes a todo", () => {
    const calls: { args: string[]; input?: string }[] = [];

    const gh: Gh = (args, input) => {
      calls.push({ args, input });

      return { ok: true, out: "" };
    };

    const done = githubSetup(gh, { repo: "o/r", branch: "main", allowRepositorySecrets: true, secrets: [{ name: "OPENCODE_API_KEY", value: "secret-value" }, { name: "ANTHROPIC_API_KEY", value: undefined }] });
    const secret = calls.find((c) => c.args[0] === "secret")!;

    expect(secret.input).toBe("secret-value");
    expect(secret.args).not.toContain("secret-value"); // never in arguments, where ps can read it
    expect(done.todo).toEqual(["gh secret set ANTHROPIC_API_KEY --repo o/r"]);
    // The review posts as a comment, so setup changes no Actions setting; it never commits, pushes or opens PRs.
    expect(calls.every((c) => c.args[0] === "secret")).toBe(true);
  });

  describe("the key's environment", () => {
    /** A GitHub holding one environment: none (null), or one with its policy and the branches it names. */
    const github = (env: { policy: object | null; rules?: object[]; branches?: string[]; type?: string } | null, canWrite = true) => {
      const calls: string[] = [];
      let now = env;

      const gh: Gh = (args) => {
        const call = args.join(" ");

        calls.push(call);

        if (call.startsWith("secret set")) return { ok: true, out: "" };

        if (args.includes("PUT") || args.includes("POST")) {
          if (canWrite) now = args.includes("PUT") ? { policy: { protected_branches: false }, branches: [] } : { ...now!, branches: [call.split("name=")[1]!] };

          return { ok: canWrite, out: "" };
        }

        if (!now) return { ok: false, out: '{"message":"Not Found"}' };

        return { ok: true, out: JSON.stringify(call.endsWith("policies") ? { branch_policies: (now.branches ?? []).map((name) => ({ name, type: now!.type ?? "branch" })) } : { protection_rules: now.rules ?? [], deployment_branch_policy: now.policy }) };
      };

      return { gh, calls };
    };

    const setup = (gh: Gh, allowRepositorySecrets = false) => githubSetup(gh, { repo: "o/r", environment: "shepherd", branch: "main", secrets: [{ name: "K", value: "v" }], allowRepositorySecrets });

    test("is created, or an open one closed, so only the default branch reads it, and the key goes there", () => {
      for (const env of [null, { policy: null }]) {
        const { gh, calls } = github(env);

        expect(setup(gh).todo).toEqual([]);
        expect(environmentLock(gh, "o/r", "shepherd", "main")).toBe("locked");
        expect(calls).toContain("secret set K --repo o/r --env shepherd");
      }
    });

    test("keeps rules a person set, and says what they leave open", () => {
      const loose = { protected_branches: false };

      // Any protected branch, a wildcard, a second branch, a tag named main, and reviewers without a branch rule.
      for (const env of [{ policy: { protected_branches: true } }, { policy: loose, branches: ["*"] }, { policy: loose, branches: ["main", "dev"] }, { policy: loose, branches: ["main"], type: "tag" }, { policy: null, rules: [{ type: "required_reviewers" }] }]) {
        const { gh, calls } = github(env);
        const done = setup(gh);

        expect(environmentLock(gh, "o/r", "shepherd", "main")).toBe("guarded");
        expect(done.todo[0]).toContain('limit the "shepherd" environment to main alone');
        expect(done.lines.join()).not.toContain("only main");
        expect(calls.some((c) => /PUT|POST/.test(c))).toBe(false);
      }
    });

    test("that cannot be limited gets no key, unless asked to; one that cannot be read sets nothing", () => {
      // GitHub refused to create it, or keeps it open to every branch.
      for (const [env, target] of [[null, ""], [{ policy: null }, " --env shepherd"]] as const) {
        const { calls, gh } = github(env, false);

        expect(setup(gh).todo.join()).toContain("--allow-repository-secrets");
        expect(calls.some((c) => c.startsWith("secret"))).toBe(false);
        expect(setup(gh, true).lines.join()).toContain("secret    K");
        expect(calls).toContain(`secret set K --repo o/r${target}`);
      }

      expect(githubSetup(github(null).gh, { repo: "o/r", branch: "main", secrets: [{ name: "K", value: "v" }] }).todo.join()).toContain("--allow-repository-secrets");

      const calls: string[] = [];
      const down = setup((args) => (calls.push(args.join(" ")), { ok: false, out: "" }));

      expect(down.todo).toEqual(["run shepherd init again"]);
      expect(calls.some((c) => c.startsWith("secret"))).toBe(false);
    });
  });
});
