// Local: reviewing a change on the developer's machine.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildDemo, captureChange, demoBugs, finish, receiptStatus } from "../local.ts";
import { failure, findings, localReview } from "../local-review.ts";
import { withDeadline } from "../../gate/src/github.ts";
import { useSettings } from "../../gate/src/config.ts";
import { loadPolicy as reviewerPolicy, readTrusted, shepherdModel } from "../../gate/src/policy.ts";
import { opts, positionals, timeLeft, repoRoot, orExit , timeoutProblem } from "../cli-context.ts";

/** `shepherd local`: false for any other command. */
export async function runLocal(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, sub, skillRef] = positionals;

  if (command === "local" && sub === "change") {
    console.log(JSON.stringify(orExit(() => captureChange(repoRoot, opts.base)), null, 2));
  } else if (command === "local" && sub === "finish" && skillRef) {
    const result = orExit(() => finish(repoRoot, readFileSync(skillRef, "utf8"), opts.base));

    console.log(JSON.stringify(result, null, 2));

    if (result.status !== "complete") process.exitCode = 2;
  } else if (command === "local" && sub === "status") {
    const result = orExit(() => receiptStatus(repoRoot, opts.base));

    console.log(JSON.stringify(result, null, 2));

    if (result.status !== "reviewed") process.exitCode = 1;
  } else if (command === "local" && sub === "review") {
    try {
      if (timeoutProblem) throw new Error(timeoutProblem);

      const verdict = await withDeadline(timeLeft(), async () => {
        const policy = reviewerPolicy(repoRoot);

        useSettings(policy.model ? policy : shepherdModel(policy, (rel) => readTrusted(repoRoot, rel)));

        return localReview(repoRoot, { base: opts.base });
      });

      const found = verdict ? findings(verdict) : [];

      const notes = verdict ? [...verdict.notes.map((n) => `- ${n} (not blocking)`), ...verdict.waived.map((w) => `- ${w.finding} (not blocking, by ${w.source})`)] : [];

      console.log(opts.json ? JSON.stringify(verdict, null, 2) : [...(found.length ? found : [verdict ? "no findings" : "no change to review"]), ...notes].join("\n"));

      if (found.length) process.exitCode = 1;
    } catch (error) {
      console.error(`local review did not run: ${error instanceof Error ? failure(error) : String(error)}`);
      process.exit(2); // ends a request still in flight
    }
  } else if (command === "local" && sub === "demo") {
    const dir = skillRef ? path.resolve(skillRef) : mkdtempSync(path.join(tmpdir(), "shepherd-demo-"));
    const app = orExit(() => buildDemo(dir));

    console.log(`demo repository: ${app}\n\nplanted bugs:`);

    for (const b of demoBugs()) console.log(`  ${`${b.file}:${b.lines[0]}`.padEnd(18)} ${b.class} (${b.enters_as})`);

    console.log(`\nNext: cd ${app}, open your coding agent there, and run /shepherd --local.`);
  } else return false;

  return true;
}
