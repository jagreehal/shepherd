// What whoever fixes a finding works from, the same for a CI review and a local one. It posts inside the finding's own
// comment, which is all `/fix`, triage and the next review read.
import { z } from "zod";

export const Brief = z.object({
  also_at: z.array(z.string()).default([]).describe("Every other place in the change with the same mistake and the same fix, each as file:line and nothing more. Grep for them. Leave out a place that has a finding of its own. Empty array if none."),
  outcome: z.string().default("").describe("One sentence giving the correct behaviour once this is fixed, as a result a reader can check, such as 'an empty cart totals 0'. Never the current wrong behaviour, and not how to write the fix."),
  keep: z.array(z.string()).default([]).describe("Code you read that the obvious fix would break and must not: its file:line, and what it relies on. Empty array unless you can name the line."),
  test: z.string().default("").describe("The test that fails now and passes once this is fixed: its input and the correct result only. Never a working exploit. Empty if no test can show it."),
});

export type Brief = z.infer<typeof Brief>;

/** The brief's parts that say something, one labelled line each. `clean` makes model text safe where it lands. */
export function briefLines(b: Partial<Brief>, clean: (text: string) => string = (text) => text): string[] {
  const parts = [["Also at", b.also_at?.join(", ")], ["Done when", b.outcome], ["Keep", b.keep?.join("; ")], ["Test", b.test]] as const;

  return parts.flatMap(([label, text]) => (text?.trim() ? [`**${label}:** ${clean(text.trim())}`] : []));
}

/** Text as one list item: later lines stay inside it. */
export const listItem = (marker: string, text: string) => `${marker} ${text.replace(/\n(?=[^\n])/g, `\n${" ".repeat(marker.length + 1)}`)}`;
