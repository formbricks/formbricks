import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `formbricks/no-request-regexp` (ENG-7450, ENG-7109's class): a regular expression compiled from
 * request input. It follows a value inside one file; a rule that fires on safe code gets disabled, so the
 * safe shapes below matter as much as the banned ones. The rule sits in `base.mjs`, which every tier
 * shares, so one workspace (apps/web, the `next` tier) is enough.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const RULE = "formbricks/no-request-regexp";

const allowed: Record<string, string> = {
  "escaped-helper.ts": `declare const escapeRegExp: (value: string) => string;
export const run = ({ parsedInput }: any) => new RegExp(escapeRegExp(parsedInput.search), "gi");
`,
  "escaped-inline.ts": `export const run = ({ parsedInput }: any) => {
  const escaped = parsedInput.search.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
  return new RegExp(escaped, "i").test(parsedInput.text);
};
`,
  "regexp-escape-builtin.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp((RegExp as any).escape(parsedInput.search)).test("x");
`,
  // A two-argument search() is not the String method (a query-key factory, a search client).
  "two-argument-search.ts": `declare const keys: { search: (q: string, page: number) => unknown };
export const run = ({ parsedInput }: any) => keys.search(parsedInput.q, 1);
`,
  "length-only.ts": `export const run = ({ parsedInput }: any) => new RegExp(\`^.{\${parsedInput.name.length}}$\`);
`,
  // Compiling only checks the syntax and runs nothing.
  "syntax-check.ts": `export const isValid = ({ parsedInput }: any) => {
  try {
    new RegExp(parsedInput.pattern);
    return true;
  } catch {
    return false;
  }
};
`,
  "constant.ts": `const ID = "[a-z0-9]+";
export const run = ({ parsedInput }: any) => new RegExp(\`#recall:(\${ID})\`, "g").test(parsedInput.text);
`,
  // The pattern is a literal; only the text comes from the request. \`split\` and \`replace\` take a
  // string as text, not as a pattern.
  "constant-pattern-on-input.ts": `export const run = ({ parsedInput }: any) => [
  parsedInput.text.match(/^[a-z]+$/),
  parsedInput.text.split(parsedInput.separator),
  parsedInput.text.replace(parsedInput.from, "x"),
];
`,
  // A plain parameter is not request input when no caller in the file passes it any.
  "plain-parameter.ts": `export const compile = (pattern: string) => new RegExp(pattern);
export const fixed = () => compile("^[a-z]+$");
`,
  "response-json.ts": `export const load = async (res: Response) => new RegExp((await res.json()).pattern);
`,
  // Parsing a function's first argument is not request input unless it holds \`parsedInput\`.
  "parsed-parameter.ts": `declare const S: { parse: (v: unknown) => any; safeParse: (v: unknown) => any };
export const one = (input: unknown) => new RegExp(S.parse(input).pattern);
export const many = (rows: unknown[]) => rows.map((row) => new RegExp(S.parse(row).pattern));
export function checked(config: unknown) {
  const result = S.safeParse(config);
  return result.success ? new RegExp(result.data.pattern) : null;
}
export const json = (text: string) => new RegExp(JSON.parse(text).pattern);
export const inherited = (o: object) => new RegExp(S.parse(o.constructor).pattern);
`,
  // A catch parameter, or a destructuring assignment, rebinds the name it shares with request input.
  "rebound.ts": `export async function POST(req: Request) {
  let e = await req.json();
  let pattern = e.pattern;
  ({ pattern } = { pattern: "^[a-z]+$" });
  try {
    return new RegExp(pattern).test("x");
  } catch (e) {
    return new RegExp((e as Error).message).test("x");
  }
}
`,
  // \`let\` stays in its block: the outer \`body\` is not request input.
  "let-in-block.ts": `export async function POST(req: Request) {
  const body = { pattern: "^[a-z]+$" };
  {
    const body = await req.json();
    void body;
  }
  return new RegExp(body.pattern).test("x");
}
`,
  // Escaped in place inside the block that declares it, as a try-wrapped route handler does.
  "escaped-in-try.ts": `export async function GET(req: Request) {
  try {
    let q = new URL(req.url).searchParams.get("q") ?? "";
    q = q.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
    return new RegExp(q).test("x");
  } catch {
    return false;
  }
}
`,
  "escaped-in-switch-case.ts": `declare const escapeRegExp: (value: string) => string;
export const run = ({ parsedInput }: any) => {
  switch (parsedInput.mode) {
    case "text": {
      let q = parsedInput.q;
      q = escapeRegExp(q);
      return new RegExp(q).test("x");
    }
    default:
      return false;
  }
};
`,
  "escaped-loop-variable.ts": `declare const escapeRegExp: (value: string) => string;
export const run = ({ parsedInput }: any) => {
  for (let term of parsedInput.terms) {
    term = escapeRegExp(term);
    if (new RegExp(term).test("x")) return true;
  }
  return false;
};
`,
  // Compound assignments on clean values stay clean.
  "clean-compound-assignment.ts": `export const run = ({ parsedInput }: any) => {
  let n = 0;
  let s = "^";
  n += 1;
  s += "[a-z]+";
  return new RegExp((s += "$")).test(parsedInput.text) && n > 0;
};
`,
  // A straight-line var redeclaration replaces the request value.
  "var-straight-line-redeclaration.ts": `export const run = ({ parsedInput }: any) => {
  var pattern = parsedInput.pattern;
  var pattern = "^[a-z]+$";
  return new RegExp(pattern).test("x");
};
`,
  // -= yields a number, not the request string it started from.
  "numeric-compound-assignment.ts": `export const run = ({ parsedInput }: any) => {
  let n = parsedInput.count;
  return new RegExp(String((n -= 1))).test("x");
};
`,
  // Only one arm runs: the else arm sees the value from before the if.
  "else-arm-before-state.ts": `export const run = ({ parsedInput }: any, cond: boolean) => {
  let p = "^[a-z]+$";
  if (cond) {
    p = parsedInput.pattern;
  } else {
    return new RegExp(p).test("x");
  }
  return p.length > 0;
};
`,
  // Nested arms: the inner if's undo still leaves the outer else arm at the state before the outer if.
  "nested-if-else-arm.ts": `export const run = ({ parsedInput }: any, a: boolean, b: boolean) => {
  let p = "^[a-z]+$";
  if (a) {
    if (b) {
      p = parsedInput.pattern;
    } else {
      p = "^x$";
    }
  } else {
    return new RegExp(p).test("x");
  }
  return p.length > 0;
};
`,
  // A var declared in the then-arm is not yet request input in the else arm.
  "var-across-arms-else.ts": `export const run = ({ parsedInput }: any, cond: boolean) => {
  if (cond) {
    var p = parsedInput.pattern;
  } else {
    return new RegExp(p ?? "^x$").test("x");
  }
  return p.length > 0;
};
`,
  // A fixed element next to a request one keeps its own clean label.
  "array-fixed-element.ts": `export const run = ({ parsedInput }: any) => {
  const [first] = ["^[a-z]+$", { pattern: parsedInput.pattern }];
  return new RegExp(first).test("x");
};
`,
  "disable-comment.ts": `export const run = ({ parsedInput }: any) =>
  // oxlint-disable-next-line formbricks/no-request-regexp -- fixture: a disable comment with its reason
  new RegExp(parsedInput.pattern).test("x");
`,
};

let results: Record<string, FixtureDiagnostic[]>;
const hits = (file: string) => results[file].filter((diagnostic) => diagnostic.ruleId === RULE);

describe(RULE, () => {
  beforeAll(() => {
    results = lintFixtures(`${root}apps/web`, allowed);
  }, 120_000);

  test.each(Object.keys(allowed))("allows %s", (file) => {
    expect(hits(file)).toEqual([]);
  });
});
