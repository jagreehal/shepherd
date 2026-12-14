// Eval, garden: measuring reviews and learning from their outcomes.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { collect, collectEscapes, score } from "../garden.ts";
import { collectTraces, tempoHeaders, traceLimits, traceScores } from "../garden-traces.ts";
import { exportCase, importRun, loadCases, PostedComments, loadRuns, pick, prepare, runCase, scoreRuns, treeHash } from "../eval.ts";
import { BUNDLE_ROOT, bundleVersion, opts, positionals, repoRoot, orExit } from "../cli-context.ts";

/** `shepherd eval`, `garden`: false for any other command. */
export async function runEval(): Promise<boolean> {
  // Local, so a check in a branch's condition narrows them inside its callbacks too.
  const [command, sub, skillRef, ...rest] = positionals;

  if (command === "garden" && sub) {
    // Default window: the last seven days, which the weekly gardener covers exactly.
    const since = opts.since ?? new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const repos = [sub, ...(skillRef ? [skillRef] : []), ...rest];
    const files = opts.traces ?? orExit(() => z.array(z.string()).parse(JSON.parse(process.env.GARDEN_TRACE_FILES || "[]")));
    const endpoint = opts["tempo-url"] ?? process.env.GARDEN_TEMPO_URL;
    const headers = orExit(() => tempoHeaders(endpoint, process.env.GARDEN_TEMPO_URL, process.env.GARDEN_TEMPO_HEADERS));
    const { GARDEN_DATADOG_SITE: site, GARDEN_DATADOG_API_KEY: apiKey, GARDEN_DATADOG_APP_KEY: appKey } = process.env;
    const datadog = site && apiKey && appKey ? { site, apiKey, appKey } : undefined;
    const positive = (v: string | undefined, fallback: number) => orExit(() => z.coerce.number().finite().positive().parse(v ?? fallback));
    const limits = { retries: positive(opts["trace-retries"], traceLimits.retries), waitMs: positive(opts["trace-wait-ms"], traceLimits.waitMs), costUsd: positive(opts["trace-cost-usd"], traceLimits.costUsd) };
    const reports = [];

    orExit(() => z.iso.date().parse(since));

    for (const repo of repos) {
      const records = orExit(() => collect(repo, since));
      const report = { repo, since, ...score(records, Number(opts["min-prs"])), escapes: orExit(() => collectEscapes(repo, since)) };

      if (!files.length && !endpoint && !datadog) {
        reports.push(report);
        continue;
      }

      const traces = traceScores(await collectTraces(files, endpoint, headers, repo, since, datadog), repo, records, since, limits);
      reports.push({ ...report, prs: report.prs.map((pr) => ({ ...pr, signals: [...pr.signals, ...(traces.summaries.get(pr.number)?.signals ?? [])], telemetry: traces.summaries.get(pr.number) ?? null })), telemetry: { coverage: { ...traces.coverage, untouchedPrs: [...traces.summaries.keys()].filter((n) => !report.prs.some((pr) => pr.number === n)).length }, limits: traces.limits } });
    }

    console.log(JSON.stringify(reports, null, 2));
  } else if (command === "eval" && sub === "run" && skillRef && rest.length && opts.config) {
    // Each case reviewed in a fresh copy of its head, so no PR comment can reach the reviewer; one file per run, in a
    // directory of this invocation's own, so a later run never overwrites an earlier one.
    const casesDir = path.resolve(skillRef);
    const cases = orExit(() => loadCases(casesDir));
    const caseRoot = execFileSync("git", ["-C", casesDir, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    const out = path.resolve(opts.out ?? path.join(repoRoot, "evals", "runs"), opts.config.replace(/[^\w.-]/g, "_"), new Date().toISOString().replace(/[:.]/g, "-"));

    const commit = (() => {
      try {
        return execFileSync("git", ["-C", BUNDLE_ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return "unknown";
      }
    })();

    mkdirSync(out, { recursive: true });

    for (const c of cases) {
      for (let n = 0; n < Number(opts.repeat); n++) {
        const scratch = mkdtempSync(path.join(tmpdir(), `shepherd-eval-${c.id}-`));
        const run = orExit(() => runCase(c, prepare(c, caseRoot, scratch), rest, { config: opts.config!, run: n, shepherd: `${bundleVersion()}@${commit} skills:${treeHash(path.join(BUNDLE_ROOT, "skills"))}` }));

        writeFileSync(path.join(out, `${c.id}-${n}.json`), `${JSON.stringify(run, null, 2)}\n`);
        console.log(`${run.status.padEnd(10)} ${c.id} #${n}  ${run.findings.length} finding(s)  ${(run.duration_ms / 1000).toFixed(0)}s${run.cost_usd === null ? "" : `  $${run.cost_usd.toFixed(2)}`}${run.reason ? `  ${run.reason}` : ""}`);
      }
    }
  } else if (command === "eval" && sub === "export" && skillRef && rest[0]) {
    // One case as a repository another reviewer can review as a PR: main at its base, pr at its head.
    const casesDir = path.resolve(opts.cases ?? path.join(repoRoot, "evals", "cases"));
    const c = orExit(() => loadCases(casesDir).find((x) => x.id === skillRef) ?? (() => { throw new Error(`no case ${skillRef} under ${casesDir}`); })());
    const caseRoot = execFileSync("git", ["-C", casesDir, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    const done = orExit(() => exportCase(c, caseRoot, path.resolve(rest[0]!)));

    console.log(`${done.tree}: main at ${done.base.slice(0, 7)}, pr at ${done.head.slice(0, 7)}. Push both, open pr against main, then: shepherd eval import ${c.id} <comments.json> --config <label> --login <reviewer-login>`);
  } else if (command === "eval" && sub === "import" && skillRef && rest[0] && opts.config && opts.login) {
    // Another reviewer's inline comments on an exported case PR, scored by eval score beside shepherd's runs.
    const cases = orExit(() => loadCases(path.resolve(opts.cases ?? path.join(repoRoot, "evals", "cases"))));
    const c = cases.find((x) => x.id === skillRef) ?? orExit(() => { throw new Error(`no case ${skillRef}`); });
    const out = path.resolve(opts.out ?? path.join(repoRoot, "evals", "runs"), opts.config.replace(/[^\w.-]/g, "_"), "imported");
    // Each import is the next run of this case: one more review, never a replacement for an earlier one.
    const n = existsSync(out) ? readdirSync(out).filter((f) => f.startsWith(`${c.id}-`) && /^\d+\.json$/.test(f.slice(c.id.length + 1))).length : 0;

    const run = orExit(() =>
      importRun(c, PostedComments.parse(JSON.parse(readFileSync(rest[0]!, "utf8"))), { config: opts.config!, run: n, login: opts.login!, cost_usd: opts.cost === undefined ? null : Number(opts.cost), duration_ms: Number(opts["duration-ms"] ?? 0) }),
    );

    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, `${c.id}-${n}.json`), `${JSON.stringify(run, null, 2)}\n`);
    console.log(`imported ${run.findings.length} finding(s) by ${opts.login} as ${path.join(out, `${c.id}-${n}.json`)}`);
  } else if (command === "eval" && sub === "score" && skillRef) {
    const cases = orExit(() => loadCases(path.resolve(opts.cases ?? path.join(repoRoot, "evals", "cases"))));
    const rows = orExit(() => scoreRuns(cases, loadRuns(path.resolve(skillRef))));
    const choice = pick(rows);
    const pct = (x: number | null) => (x === null ? "-" : `${(x * 100).toFixed(0)}%`);
    const range = (ci: [number, number] | null) => (ci ? `${(ci[0] * 100).toFixed(0)}-${(ci[1] * 100).toFixed(0)}` : "-");

    if (opts.json) console.log(JSON.stringify({ rows, pick: choice }, null, 2));
    else {
      console.log(`${"split".padEnd(8)} ${"config".padEnd(24)} ${"runs".padStart(4)} ${"incomplete".padStart(10)} ${"recall".padStart(6)} ${"95%".padStart(7)} ${"precision".padStart(9)} ${"95%".padStart(7)} ${"fp".padStart(4)} ${"clean".padStart(5)} ${"near".padStart(4)} ${"dup".padStart(4)} ${"cost".padStart(7)} ${"time".padStart(6)}`);

      for (const r of rows) console.log(`${r.split.padEnd(8)} ${r.config.padEnd(24)} ${String(r.runs).padStart(4)} ${String(r.not_complete).padStart(10)} ${pct(r.recall).padStart(6)} ${range(r.recall_ci).padStart(7)} ${pct(r.precision).padStart(9)} ${range(r.precision_ci).padStart(7)} ${String(r.false_positives).padStart(4)} ${String(r.clean_false_positives).padStart(5)} ${String(r.near_misses).padStart(4)} ${String(r.duplicates).padStart(4)} ${(r.cost_usd === null ? "-" : `$${r.cost_usd.toFixed(2)}`).padStart(7)} ${(r.duration_ms === null ? "-" : `${(r.duration_ms / 1000).toFixed(0)}s`).padStart(6)}`);

      console.log(`\npick: ${choice.config ?? "none"} (${choice.reason})`);
    }
  } else return false;

  return true;
}
