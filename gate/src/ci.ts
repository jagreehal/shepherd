// What CI says about the head: each check's result and, for a failed Actions job, the part of its log around the error.
// Judgment only: a check can be flaky, still running, or already broken on the base branch.
import { analyzeLog } from "../../src/cilog.ts";
import { isRed } from "../../src/status.ts";
import { headChecks, jobLog, type HeadCheck } from "./github.ts";
import { scrub } from "./redact.ts";

/** `log`: the lines around a failed job's last error. */
export type CiCheck = { name: string; result: string; failed: boolean; log?: string };

const MAX_LOGS = 3;

const LOG_CHARS = 6000;

/** Failed checks first. `skip` names checks whose findings reach the review another way, such as a reviewer's own. */
export function ciChecks(rows: HeadCheck[], skip: string[], log: (id: number) => string): CiCheck[] {
  let logs = 0;

  return rows
    .flatMap((r) => (skip.includes(r.name) ? [] : [{ ...r, failed: isRed({ status: r.status, conclusion: r.conclusion ?? "" }) }]))
    .sort((a, b) => Number(b.failed) - Number(a.failed))
    .map((r) => {
      const check = { name: r.name, result: r.conclusion ?? r.status, failed: r.failed };

      if (!r.failed || r.app?.slug !== "github-actions" || logs >= MAX_LOGS) return check;
      logs += 1;

      try {
        return { ...check, log: scrub(analyzeLog(log(r.id)).excerpt.content).slice(-LOG_CHARS) };
      } catch (e) {
        console.error(`log of ${JSON.stringify(r.name)} unavailable: ${e instanceof Error ? e.message.split("\n")[0] : e}`);

        return check;
      }
    });
}

/** CI's checks on a commit; none when GitHub does not serve them, since a review goes ahead without. */
export function readCi(repo: string, sha: string, skip: string[], cwd: string): CiCheck[] {
  try {
    return ciChecks(headChecks(repo, sha, cwd), skip, (id) => jobLog(repo, id, cwd));
  } catch (e) {
    console.error(`CI results unavailable: ${e instanceof Error ? e.message.split("\n")[0] : e}`);

    return [];
  }
}
