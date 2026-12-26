// Text other people wrote, made safe to put in a prompt or a posted page.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFootnoteFromMarkdown } from "mdast-util-gfm-footnote";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmTable } from "micromark-extension-gfm-table";

// Strip control characters and cap length; the sentinel can't be forged from inside untrusted text.
export function sanitize(s: string | null | undefined, max: number): string {
  if (!s) return "";

  return s
    .replace(/[^\P{C}\n\t]/gu, "")
    // Any whitespace but a line break (Unicode spaces included): a match never spans lines, so the text keeps its
    // lines one for one and every line number counted on the raw diff (`DiffCut.shown`, read_diff offsets) holds.
    .replace(/---[^\S\r\n]*(BEGIN|END)[^\S\r\n]+UNTRUSTED[^\S\r\n]+CONTENT[^\S\r\n]*---/giu, "[sentinel removed]")
    .slice(0, max);
}

// Characters that display as nothing yet reach a model as text. U+FE0F only styles the emoji before it.
const INVISIBLE = /(?!\uFE0F)\p{Default_Ignorable_Code_Point}/gu;

// Markdown and HTML whose text the page does not show, each with what is left of it. The first to match wins.
const UNSHOWN: [pattern: RegExp, shown: (match: string) => string][] = [
  [/<!--[\s\S]*?-->|^ {0,3}<!--[\s\S]*/, () => ""],
  [/!\[(?:[^[\]\\]|\\.|\[[^[\]]*\])*(?=\][([])/, () => "!["], // an image's alt text
  [/\]\([^\s()]+\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)/, (link) => `${/^\S+/.exec(link)?.[0]})`], // a link's title
  [/^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*\S+(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/, () => ""], // a link definition, `[//]: # (…)` too
  [/<[a-z][\w-]*(?:"[^"]*"|'[^']*'|[^'"<>])*>/, (tag) => tag.replace(/\s+(?!(?:href|src)\s*=)[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "")], // every attribute but where a tag points
  [/&#(?:\d{1,7}|x[\da-f]{1,6});/, (entity) => {
    const code = Number(entity.slice(2, -1).replace(/^x/i, "0x"));

    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  }],
];

const UNSHOWN_RE = new RegExp(UNSHOWN.map(([re], i) => `(?<unshown${i}>${re.source})`).join("|"), "gim");

// The parts of GitHub's Markdown that decide what is code. Emphasis plays no part in that and is the slowest to parse, so it is off.
const MARKDOWN = { extensions: [gfmTable(), gfmFootnote(), { disable: { null: ["attention"] } }], mdastExtensions: [gfmTableFromMarkdown(), gfmFootnoteFromMarkdown()] };

/** Where each code block and code span sits, by GitHub's Markdown rules. */
function codeRanges(text: string): [start: number, end: number][] {
  const ranges: [number, number][] = [];

  const visit = (node: Nodes) => {
    if (node.type === "code" || node.type === "inlineCode") ranges.push([node.position!.start.offset!, node.position!.end.offset!]); // SAFETY: a parsed node always has its position
    else if ("children" in node) node.children.forEach(visit);
  };

  // Parse time grows with the square of the nesting on one line. Past 50 levels nothing counts as code.
  if (/^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t])){50}/m.test(text)) return [];
  visit(fromMarkdown(text, MARKDOWN));

  return ranges;
}

/** The text with each piece of code swapped for a numbered mark, and the code by number. The two mark characters are dropped from the text first, so none can be forged. */
function withoutCode(s: string) {
  const clean = s.replace(/^\uFEFF|[\uE000\uE001]/g, "");
  const code: string[] = [];
  let text = "";
  let at = 0;

  for (const [start, end] of codeRanges(clean)) {
    text += `${clean.slice(at, start)}\uE000${code.push(clean.slice(start, end)) - 1}\uE001`;
    at = end;
  }

  return { text: text + clean.slice(at), code };
}

/**
 * A description or comment as GitHub shows it, without the text and characters the page leaves out, so the reviewer
 * reads no instruction a person looking at it would miss.
 */
export function prose(s: string | null | undefined, max: number): string {
  const { text, code } = withoutCode(s ?? "");
  const shown = text.replace(UNSHOWN_RE, (match, ...args) => UNSHOWN.find((_, i) => args.at(-1)[`unshown${i}`] !== undefined)![1](match)); // SAFETY: the last argument holds the named groups, one per entry, and one of them matched

  return sanitize(shown.replace(/\uE000(\d+)\uE001/g, (_, i) => code[Number(i)] ?? "").replace(INVISIBLE, ""), max);
}

/**
 * Untrusted Markdown made inert for a page that renders Markdown and HTML (a posted review, the Actions step summary).
 * A zero-width space goes after every `<` that could open a tag and between `!` and `[`: HTML needs a letter, `/`,
 * `!` or `?` straight after `<`, and an image needs `![`, so nothing on the page fetches a URL (an auto-fetched image
 * is an exfil channel: its URL can carry what the model read). No parsing decides what is code, so no escaped backtick
 * or unclosed span can make the renderer and this function disagree, and code still reads `Map<K, V>`. A zero-width
 * space after an `@` that could start a mention (`@returns`, `@types/node`) keeps model text from notifying a real
 * account; an email address reads as before.
 */
export const inert = (s: string) =>
  s
    .replace(/<(?=[A-Za-z/!?])/g, "<\u200B")
    .replace(/!\[/g, "!\u200B[")
    .replace(/(^|[^\w@])@(?=[A-Za-z0-9])/g, "$1@\u200B");

/** A Markdown fence longer than any backtick run in `text`, so the text cannot close it early. */
export const fenceFor = (text: string) => "`".repeat(Math.max(5, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

/** Untrusted text that must stay on one line: file names can hold newlines, which would forge lines of their own. */
// Sanitized again after joining: a sentinel split across lines only forms once the lines meet.
export const oneLine = (s: string | null | undefined, max: number) => sanitize(sanitize(s, max).replace(/[\n\t\r]+/g, " "), max);
