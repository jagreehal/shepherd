// Rough reading of a test file, no parser: is an offset inside a test's own body, and is it an assertion's message? pin
// uses it to tie a failure message to one assertion. JavaScript and TypeScript, with Go and Python by indentation.
const RUNNER = /^(bun:test|vitest|@jest\/globals|node:test|mocha|@playwright\/test)$/;

/** The names a JavaScript test file calls its tests by: `test` and `it`, what it imports them as, and runner namespaces. */
const NAMED_FUNCTION = /(?:\bfunction\s+([\w$]+)\s*\([^()]*\)|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:function\b[^()]*\([^()]*\)|\([^()]*\)\s*=>|[\w$]+\s*=>))$/;

type TestNames = { names: Set<string>; spaces: Set<string>; framework: boolean };

function testNames(text: string): TestNames {
  const names = new Set(["test", "it"]);
  const spaces = new Set<string>();
  let framework = /\b(test|it|describe)(\.\w+)*\s*\(/.test(text);

  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]|\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (!RUNNER.test(m[2] ?? m[4]!)) continue;
    framework = true;

    for (const part of (m[1] ?? m[3]!).split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+|\s*:\s*/);

      if (orig === "test" || orig === "it") names.add((alias ?? orig).trim());
    }
  }

  for (const m of text.matchAll(/import\s+(\*\s+as\s+)?(\w+)\s+from\s*['"]([^'"]+)['"]|(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const from = m[3] ?? m[5]!;
    const name = m[2] ?? m[4]!;

    if (!RUNNER.test(from)) continue;
    framework = true;

    // node:test's default export is test itself; any other default or namespace import holds test as a member.
    if (from === "node:test" && !m[1]) names.add(name);
    else spaces.add(name);
  }

  return { names, spaces, framework };
}

// arrow: an `=>` seen in this frame since its last comma, so what follows is that arrow's body; before: the code before the bracket.
type Frame = { open: string; callee: string; header: string; before: string; arrow: boolean; at: number };

/** The brackets open at `offset` in JavaScript, TypeScript or Go, skipping strings and comments, each with the call it belongs to. */
function openFrames(text: string, offset: number): Frame[] {
  const frames: Frame[] = [];
  const modes: string[] = ["code"]; // code, or a template literal; ${ in one opens a "tpl" frame
  let closed = "";

  for (let i = 0; i < offset; i++) {
    const c = text[i]!;
    const mode = modes.at(-1);

    if (mode === "template") {
      if (c === "\\") i++;
      else if (c === "`") modes.pop();
      else if (c === "$" && text[i + 1] === "{") {
        frames.push({ open: "tpl", callee: "", header: "", before: "", arrow: false, at: i });
        modes.push("code");
        i++;
      }

      continue;
    }

    if (c === "/" && text[i + 1] === "/") i = text.indexOf("\n", i) < 0 ? offset : text.indexOf("\n", i);
    else if (c === "/" && text[i + 1] === "*") i = text.indexOf("*/", i) < 0 ? offset : text.indexOf("*/", i) + 1;
    else if (c === "'" || c === '"') {
      let j = i + 1;

      while (j < offset && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      i = j;
    } else if (c === "`") modes.push("template");
    else if (c === "=" && text[i + 1] === ">") {
      if (frames.length) frames.at(-1)!.arrow = true;
      i++;
    } else if (c === ",") {
      if (frames.length) frames.at(-1)!.arrow = false;
    } else if (c === "(" || c === "{" || c === "[") {
      const before = text.slice(Math.max(0, i - 200), i).trimEnd();
      const callee = c !== "(" ? "" : before.endsWith(")") ? closed : (/[\w$.]+$/.exec(before)?.[0] ?? "");

      frames.push({ open: c, callee, header: text.slice(text.lastIndexOf("\n", i) + 1, i), before, arrow: false, at: i });
    } else if (c === ")" || c === "]" || c === "}") {
      const frame = frames.pop();

      if (frame?.open === "tpl") modes.pop();

      if (c === ")") closed = frame?.callee ?? "";
    }
  }

  return frames;
}

/**
 * Is `offset` in the body of a test? Positive evidence only: inside the call of the file's own `test`/`it` (as imported,
 * aliases included), a Go `func Test...`, or a Python `def test_...`. A file that uses no test framework is one script,
 * its own body. shortcut: a scan, not a parse; a regex literal holding a bracket can misplace a frame.
 */
export function inTestBody(file: string, text: string, offset: number): boolean {
  if (file.endsWith(".py")) {
    if (!/^\s*(async\s+)?def\s+test\w*\s*\(/m.test(text)) return true;
    const lines = text.slice(0, offset).split("\n");
    let indent = /^\s*/.exec(lines.at(-1)!)![0].length;

    for (const line of lines.slice(0, -1).reverse()) {
      const own = /^\s*/.exec(line)![0].length;

      if (!line.trim() || own >= indent) continue;
      indent = own;

      if (/^\s*(async\s+)?def\s+test\w*\s*\(/.test(line)) return true;
    }

    return false;
  }

  const frames = openFrames(text, offset);

  // TestMain is Go's setup hook, run before any test: never a test body.
  // A file holding only TestMain is setup, not a plain script.
  if (file.endsWith(".go")) return !/^func\s+Test/m.test(text) || frames.some((f) => f.open === "{" && /^\s*func\s+Test(?!Main\b)\w*\s*\(/.test(f.header));
  const { names, spaces, framework } = testNames(text);

  if (!framework) return true;

  const isTest = (f: Frame) => {
    const [head, next] = f.callee.split(".");

    return f.open === "(" && !!head && (names.has(head) || (spaces.has(head) && (next === "test" || next === "it")));
  };

  // Inside the callback handed straight to the test call: a function body whose brace opens in the call's own arguments,
  // or an arrow's expression body there. An argument evaluated while the test registers runs even if the test never does.
  const inline = frames.some((f, k) => {
    if (!isTest(f)) return false;
    const inner = frames[k + 1];

    return f.arrow || (inner?.open === "{" && /(=>|\bfunction\b[^()]*\([^()]*\))$/.test(inner.before));
  });

  if (inline) return true;

  // Or inside a named function (`function checkSum() {`, `const checkSum = () => {`) that is only ever handed to a test
  // call as its callback: passed to a hook, or called from anywhere, and it is not evidence of a test body.
  const named = frames.flatMap((f) => (f.open === "{" ? [{ f, name: NAMED_FUNCTION.exec(f.before) }] : [])).find((n) => n.name);
  const name = named && (named.name![1] ?? named.name![2])!;

  if (!named || !name) return false;

  const isCalledByTest = (i: number) => {
    const top = openFrames(text, i).at(-1);

    return top !== undefined && isTest(top);
  };

  const declaredFrom = named.f.at - named.f.before.length;
  const refs = [...text.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))].flatMap((m) => (m.index < declaredFrom || m.index > named.f.at ? [m.index] : []));

  return refs.length > 0 && refs.every((i) => /^\s*[,)]/.test(text.slice(i + name.length)) && isCalledByTest(i));
}

// Calls whose failure is the runner's assertion record: jest/vitest/bun expect, node assert, chai and should, Go's
// t.Error/t.Fatal and testify.
const ASSERTION_CALL = /^(expect|assert|assert\.[\w.]+|[\w$]+\.assert\w*|chai\.[\w.]+|should\.[\w.]+|t\.(Error|Errorf|Fatal|Fatalf|Fail|FailNow)|(assert|require)\.\w+)$/;

/** The text with comments and the insides of string and template literals blanked to spaces, lines and offsets kept. */
function maskComments(text: string): string {
  const out = text.split(""); // UTF-16 units, so indexes match the string's

  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;

    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);

      blank(i, end);
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2) < 0 ? text.length : text.indexOf("*/", i + 2) + 2;

      blank(i, end);
      i = end - 1;
    } else if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;

      while (j < text.length && text[j] !== c && (c === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      blank(i + 1, j);
      i = j;
    }
  }

  return out.join("");
}

const ASSERTION_MODULE = /^((node:)?assert(\/strict)?|chai|bun:test|vitest|@jest\/globals)$/;

/** What a JavaScript file imports from an assertion module, under the names it uses: `strictEqual as equal` is `equal`. */
function assertionNames(text: string): Set<string> {
  const names = new Set<string>();

  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]|\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (!ASSERTION_MODULE.test(m[2] ?? m[4]!)) continue;

    for (const part of (m[1] ?? m[3]!).split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+|\s*:\s*/);
      const name = (alias ?? orig)?.trim();

      // From a test runner only expect asserts; test, describe and the hooks do not.
      if (name && (!/^(bun:test|vitest|@jest\/globals)$/.test(m[2] ?? m[4]!) || orig?.trim() === "expect")) names.add(name);
    }
  }

  for (const m of text.matchAll(/import\s+(?:\*\s+as\s+)?(\w+)\s+from\s*['"]([^'"]+)['"]|(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g))
    if (/^((node:)?assert(\/strict)?|chai)$/.test(m[2] ?? m[4]!)) names.add((m[1] ?? m[3])!);

  return names;
}

/**
 * Is `offset` where a failure is reported? Inside an assertion call (as imported, aliases included), or, in a plain script,
 * a line followed in its block by a failing exit. A log line alone is not: it changes with its text whether or not
 * anything checks it.
 */
export function inAssertion(file: string, text: string, offset: number, length: number): boolean {
  const lineEnd = text.indexOf("\n", offset) < 0 ? text.length : text.indexOf("\n", offset);
  const line = text.slice(text.lastIndexOf("\n", offset - 1) + 1, lineEnd);

  if (file.endsWith(".py")) {
    // The whole logical line: walk back to the line that starts with no bracket open, where the statement begins.
    // shortcut: brackets counted by the JavaScript scan, so a # comment or a triple-quoted string holding one can misplace it.
    let start = text.lastIndexOf("\n", offset - 1) + 1;

    while (start > 0 && openFrames(text, start).length) start = text.lastIndexOf("\n", start - 2) + 1;
    const statement = text.slice(start, lineEnd);

    return /^\s*assert\b|\bpytest\.fail\s*\(|\bself\.(assert\w*|fail)\s*\(/.test(statement) || /\b(sys\.exit|exit|raise\s+SystemExit)\s*\(\s*[1-9]/.test(statement);
  }

  const frames = openFrames(text, offset);
  const call = frames.filter((f) => f.open === "(").at(-1);
  const names = file.endsWith(".go") ? new Set<string>() : assertionNames(text);

  if (call && (ASSERTION_CALL.test(call.callee) || names.has(call.callee) || names.has(call.callee.split(".")[0]!))) return true;

  // An explicit failure path: the message's statement and a failing exit, one after the other in the same block, with no
  // branch guarding either. `if (x) log('m'); if (y) process.exit(1);` is two paths, and the exit is not the message's.
  // shortcut: statements split at ; { } and the block ends at the next "}", not a parse; a brace in a string can cut it short.
  // Read code only: comments and string contents blanked, so "// process.exit(1)" or a quoted "if" is not code. Outside any
  // block, module scope is the block, and the file's end is its end.
  const code = maskComments(text);
  const statementStart = Math.max(code.lastIndexOf(";", offset), code.lastIndexOf("{", offset), code.lastIndexOf("}", offset)) + 1;
  const close = frames.some((f) => f.open === "{") ? code.indexOf("}", offset + length) : -1;
  const rest = code.slice(offset + length, close < 0 ? code.length : close);
  const exit = /process\.exit\(\s*[1-9]|process\.exitCode\s*=\s*[1-9]|os\.Exit\(\s*[1-9]/.exec(rest);
  const BRANCH = /\b(if|else|for|while|switch|case|return|break|continue)\b|&&|\|\||\?/;

  return !!exit && !BRANCH.test(code.slice(statementStart, offset)) && !BRANCH.test(rest.slice(0, exit.index));
}
