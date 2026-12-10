import { expect, test } from "bun:test";
import path from "node:path";
import { inheritRules, loadPolicy, ruleFlags } from "./policy.ts";
import { heldForRules } from "./reviewer.ts";

const bundled = loadPolicy(path.resolve(import.meta.dir, ".."), "no-such-ref"); // no such ref: the bundled defaults

const read = (files: Record<string, string>) => (rel: string) => files[rel] ?? null;

const unread = (files: Record<string, string>) => {
  const own = inheritRules({ ...bundled, rules: {}, rules_from: { shepherd: { on_break: "escalate" } } }, read(files));

  return [...own.unread, ...ruleFlags(own.policy, ["a.ts"], read(files)).unread];
};

test("unread holds packs that failed to load or hold no rules, and leaves out ones the gate skips by design", () => {
  const lens = (skill: string, rest = "") => ({ ".shepherd/config.yml": `lenses:\n  house: { skill: ${skill}${rest} }\n` });

  expect(unread({ ".shepherd/config.yml": "extends: [gone.yml]\n" })).toEqual([expect.stringContaining("gone.yml: pack not found")]);
  expect(unread(lens("lenses/house"))).toEqual(["house: lenses/house/SKILL.md"]);
  expect(unread(lens("github:acme/policy/house@main"))).toEqual([expect.stringContaining("house: shepherd lens github:acme/policy/house@main")]);

  expect(unread({})).toEqual([]);
  expect(unread(lens("installed-skill"))).toEqual([]);
  expect(unread(lens("lenses/house", ", applies_to: ['docs/**']"))).toEqual([]);

  // No heading, an empty section, and lines that are not rules: none of the pack's rules reached the review.
  for (const pack of ["prose", "## Review\n", "## Review\n- **No Id Here**: x\n- use hooks\n"])
    for (const rest of ["", ", disable: [x]"]) expect(unread({ ...lens("lenses/house", rest), "lenses/house/SKILL.md": pack })).toEqual(['house: lenses/house/SKILL.md: no "- **<id>**: <rule>" lines under "## Review"']);

  // The team's own only and disable drop every rule: nothing is broken.
  for (const rest of [", disable: ['*']", ", only: [other]"]) expect(unread({ ...lens("lenses/house", rest), "lenses/house/SKILL.md": "## Review\n- **x**: y\n" })).toEqual([]);
});

test("a line that is nearly a rule, or a rule past the pack's limit, holds an approval and is named without quoting the pack", () => {
  const run = (pack: string, rest = {}) => ruleFlags({ ...bundled, rules: { r: { skill: "r.md", on_break: "escalate", ...rest } } }, ["a.ts"], () => pack);

  const typo = run("---\nname: r\n---\n\n## Review\r\n\n- **good**: a.\n- **Bad** [refues]: secret\n* **other** [refuse]: b\n  - **sub-point**: c\n- plain prose\n\n## Fix\n\n- **Prefer** this\n");

  expect(typo.unread).toEqual([expect.stringMatching(/^r: r\.md: not read as a rule: line 8, 9;/)]);
  expect(typo.missing).toEqual(typo.unread);
  expect(typo.flags[0]!.instruction).toContain("- **good**: a."); // the rest still applies
  expect(run("## Review\n- **good**: a.\n- **bad** [refues]: b.\n", { disable: ["bad"] }).unread).toEqual([]);

  // The only rule `only` selects is the mistyped one, so no valid rule is left either.
  const selected = run("## Review\n- **other**: A valid rule.\n- **security** [refues]: Reject unsafe changes.\n", { only: ["security"] });

  expect(selected.unread).toEqual([expect.stringMatching(/line 3;/)]);
  expect(selected.flags).toEqual([]);
  expect(heldForRules({ verdict: "APPROVED", body: "ok" }, selected.unread).verdict).toBe("ESCALATE");

  // The strictest rules go first and each goes whole, so what is cut is the least strict.
  const long = (tag: string) => `- **${tag}**${tag === "plain" ? "" : ` [${tag}]`}: ${"x".repeat(2500)}.\n`;
  const cut = run(`## Review\n${long("note")}${long("plain")}${long("escalate")}${long("refuse")}`);

  expect(cut.unread).toEqual([expect.stringMatching(/left out: escalate, note$/)]);
  expect(cut.flags[0]!.instruction).toMatch(/\*\*refuse\*\*[\s\S]*\*\*plain\*\*: x+\.$/);

  const notes = run(`## Review\n${long("refuse")}${long("plain")}${long("note")}`);

  expect([notes.missing.length, notes.unread.length]).toEqual([1, 0]); // a note never holds a verdict
});

test("an approval waits for a person when a rule pack did not load, naming it without quoting the file", () => {
  const held = heldForRules({ verdict: "APPROVED", body: "ok" }, ["react: lenses/react/SKILL.md", "rules_from.shepherd: bad yaml\nprivate: line"]);

  expect(held.verdict).toBe("ESCALATE");
  expect(held.body).toContain("react: lenses/react/SKILL.md; rules_from.shepherd: bad yaml.");
  expect(held.body).not.toContain("private");
  expect(heldForRules({ verdict: "APPROVED", body: "ok" }, [])).toEqual({ verdict: "APPROVED", body: "ok" });
  expect(heldForRules({ verdict: "REFUSED", body: "why" }, ["x"])).toEqual({ verdict: "REFUSED", body: "why" });
});
