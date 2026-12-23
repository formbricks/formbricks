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

// Each reports `RULE` once.
const banned: Record<string, string> = {
  "action.ts": `declare const actionClient: any;
export const matchAction = actionClient.action(async ({ parsedInput }: any) =>
  new RegExp(parsedInput.pattern).test(parsedInput.value)
);
`,
  // A length cap is not ReDoS protection.
  "request-input-length-cap.ts": `export const validate = async ({ parsedInput: { params } }: any) => {
  const pattern: string = params.pattern;
  if (pattern.length > 512) return false;
  const matcher = new RegExp(pattern, params.flags);
  return matcher.test(params.value);
};
`,
  "template.ts": `export const handler = ({ parsedInput }: any) => {
  const { query } = parsedInput;
  return new RegExp(\`^\${query.filter.trim()}\`, "i");
};
`,
  "request-json.ts": `export async function POST(req: Request) {
  const body = await req.json();
  return Response.json({ ok: RegExp(body.pattern).test("x") });
}
`,
  "context-request-json.ts": `export async function POST(ctx: { req: Request }) {
  const { pattern } = await ctx.req.json();
  return new RegExp(pattern).test("x");
}
`,
  "search-params.ts": `export function GET(request: { nextUrl: URL }) {
  const q = request.nextUrl.searchParams.get("q") ?? "";
  return new RegExp(q.toLowerCase()).test("x");
}
`,
  "page-search-params.ts": `export default async function Page({ searchParams }: { searchParams: Promise<{ q: string }> }) {
  const { q } = await searchParams;
  return new RegExp(q).test("x");
}
`,
  "loop.ts": `export const run = ({ parsedInput }: any) => {
  for (const rule of parsedInput.rules) {
    const compiled = new RegExp(rule.pattern);
    if (!compiled.test(rule.value)) return false;
  }
  return true;
};
`,
  "callback.ts": `export const run = ({ parsedInput }: any) =>
  parsedInput.filters.map((filter: any) => new RegExp(filter.value));
`,
  "named-action-handler.ts": `declare const actionClient: any;
const handler = async (args: any) => {
  const { pattern } = args.parsedInput;
  return new RegExp(pattern).test("x");
};
export const matchAction = actionClient.action(handler);
`,
  // The helper is declared after its caller, and gets the tainted value as a plain parameter.
  "same-file-helper.ts": `export async function POST(req: Request) {
  const body = await req.json();
  return compile(body.pattern).test("x");
}
const compile = (pattern: string) => new RegExp(pattern, "i");
`,
  "named-callback.ts": `const compile = (pattern: string) => new RegExp(pattern);
export const run = ({ parsedInput }: any) => parsedInput.patterns.map(compile);
`,
  // \`var\` belongs to the function, so the block does not end it.
  "var-in-block.ts": `export async function POST(req: Request) {
  if (req.method === "POST") {
    var body = await req.json();
  }
  return new RegExp(body.pattern).test("x");
}
`,
  "string-match.ts": `export const run = ({ parsedInput }: any) => "text".match(parsedInput.pattern);
`,
  "string-match-all.ts": `export const run = ({ parsedInput }: any) => [..."text".matchAll(parsedInput.pattern)];
`,
  "string-search.ts": `export const run = ({ parsedInput }: any) => parsedInput.text.search(parsedInput.pattern);
`,
  // A class without every metacharacter leaves the others live.
  "partial-escape.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.]/g, "\\\\$&")).test("x");
`,
  // The class matches no backslash, so \\d stays a live class.
  "escape-without-backslash.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.*+?^\${}()|[\\]]/g, "\\\\$&")).test("x");
`,
  // Two classes joined by "|": the second escapes nothing it should.
  "escape-two-classes.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[d]|[^\\\\^$.*+?()[\\]{}|]/g, "\\\\$&")).test("x");
`,
  // Under the v flag, && intersects every member down to nothing, so nothing is escaped.
  "escape-set-operation.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[\\\\&&\\^&&\\$&&\\.&&\\*&&\\+&&\\?&&\\(&&\\)&&\\[&&\\]&&\\{&&\\}&&\\|]/gv, "\\\\$&")).test("x");
`,
  // The y flag stops at the first character that is not a metacharacter.
  "escape-sticky.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[\\\\^$.*+?()[\\]{}|]/gy, "\\\\$&")).test("x");
`,
  // Each escape below misses one requirement, so the metacharacters stay live: a negated class.
  "escape-negated.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[^.*+?^\${}()|[\\]\\\\]/g, "\\\\$&")).test("x");
`,
  // No g flag: only the first metacharacter is escaped.
  "escape-no-g.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.*+?^\${}()|[\\]\\\\]/, "\\\\$&")).test("x");
`,
  // "$&" puts each match back without a backslash.
  "escape-bad-replacement.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.*+?^\${}()|[\\]\\\\]/g, "$&")).test("x");
`,
  // A range in the class: its members are not guessed.
  "escape-range.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.*+?^\${}()|[\\]\\\\a-z]/g, "\\\\$&")).test("x");
`,
  // An escape class in the class: \w turns letters into word-class escapes.
  "escape-class-escape.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.*+?^\${}()|[\\]\\\\\\w]/g, "\\\\$&")).test("x");
`,
  // Pass-throughs: String(), JSON.parse, Object.values and safeParse().data keep the taint.
  "string-call.ts": `export const run = ({ parsedInput }: any) => new RegExp(String(parsedInput.pattern));
`,
  // Also tainted by the generic `.parse()` pass-through, so this pins the result, not the JSON branch.
  "json-parse.ts": `export async function POST(req: Request) {
  const raw = await req.text();
  return new RegExp(JSON.parse(raw).pattern).test("x");
}
`,
  "object-values.ts": `export const run = ({ parsedInput }: any) => Object.values(parsedInput.patterns).map((p: any) => new RegExp(p));
`,
  "safe-parse-data.ts": `declare const S: { safeParse: (v: unknown) => any };
export async function POST(req: Request) {
  const result = S.safeParse(await req.json());
  return result.success ? new RegExp(result.data.pattern).test("x") : false;
}
`,
  // searchParams held in a variable of another name is still request input.
  "search-params-alias.ts": `export function GET(req: { nextUrl: URL }) {
  const sp = req.nextUrl.searchParams;
  return new RegExp(sp.get("q") ?? "").test("x");
}
`,
  "search-params-destructure-alias.ts": `export function GET(req: Request) {
  const { searchParams: sp } = new URL(req.url);
  return new RegExp(sp.get("q") ?? "").test("x");
}
`,
  "reduce-no-initial.ts": `export const run = ({ parsedInput }: any) =>
  parsedInput.patterns.reduce((first: string) => (new RegExp(first).test("x") ? first : ""));
`,
  // The only sink is a bracket call, which the text prefilter must not skip.
  "bracket-match.ts": `export const run = ({ parsedInput }: any) => "text"["match"](parsedInput.pattern);
`,
  // A letter in the escape class turns "b" into a word boundary.
  "escape-extra-letter.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp(parsedInput.search.replace(/[.*+?^\${}()|[\\]\\\\b]/g, "\\\\$&")).test("x");
`,
  // JavaScript reads the pattern before the flags argument reassigns it.
  "argument-order.ts": `export const run = ({ parsedInput }: any) => {
  let pattern = parsedInput.pattern;
  return new RegExp(pattern, (pattern = "i")).test("x");
};
`,
  // A callback that may never run cannot clear the taint.
  "closure-reset.ts": `export const run = ({ parsedInput }: any) => {
  let pattern = parsedInput.pattern;
  const reset = () => {
    pattern = "^[a-z]+$";
  };
  void reset;
  return new RegExp(pattern).test("x");
};
`,
  // One arm keeps the request value; the other branch does not clear it.
  "branch-merge.ts": `export const run = ({ parsedInput }: any) => {
  let pattern = "";
  if (parsedInput.custom) pattern = parsedInput.pattern;
  else pattern = "^[a-z]+$";
  return new RegExp(pattern).test("x");
};
`,
  "template-key-match.ts": `export const run = ({ parsedInput }: any) => "text"[\`match\`](parsedInput.pattern);
`,
  // The right side of ??= may not run, so it cannot clear the taint.
  "logical-assignment-reset.ts": `export const run = ({ parsedInput }: any, seen?: string) => {
  let pattern = parsedInput.pattern;
  // With \`seen\` passed, the reset is skipped and the request value reaches the sink.
  seen ??= pattern = "^[a-z]+$";
  return new RegExp(pattern).test(seen);
};
`,
  // The body runs before the update expression, so the update sees the body's write.
  "for-update-after-body.ts": `export const run = ({ parsedInput }: any) => {
  for (let p = "", i = 0; i < 1; new RegExp(p).test("x"), i++) {
    p = parsedInput.pattern;
  }
};
`,
  // The result of \`||=\` can be the request value already in \`pattern\`.
  "logical-assignment-result.ts": `export const run = ({ parsedInput }: any) => {
  let pattern = parsedInput.pattern;
  return new RegExp((pattern ||= "^[a-z]+$")).test("x");
};
`,
  // A \`var\` redeclared in a branch that may not run keeps the request value.
  "var-redeclared-in-branch.ts": `export const run = ({ parsedInput }: any, reset: boolean) => {
  var pattern = parsedInput.pattern;
  if (reset) {
    var pattern = "^[a-z]+$";
  }
  return new RegExp(pattern).test("x");
};
`,
  // A bare \`var\` redeclaration changes nothing.
  "var-bare-redeclaration.ts": `export const run = ({ parsedInput }: any) => {
  var pattern = parsedInput.pattern;
  var pattern;
  return new RegExp(pattern).test("x");
};
`,
  // A computed __proto__ key is an own key, so a second call site's label on it survives the join.
  "proto-key-join.ts": `export async function POST(req: Request) {
  const body = await req.json();
  use({ other: body.a });
  use({ ["__proto__"]: body.pattern });
}
const use = (input: any) => new RegExp(input["__proto__"]).test("x");
`,
  // A for-of var that may never bind keeps the earlier request value.
  "for-of-var-redeclaration.ts": `export const run = ({ parsedInput }: any, xs: string[]) => {
  var p = parsedInput.pattern;
  for (var p of xs) {
    void p;
  }
  return new RegExp(p).test("x");
};
`,
  // A destructuring for-of target assigns each element to an existing name before the body runs.
  "for-of-destructuring-target.ts": `export const run = ({ parsedInput }: any) => {
  let p = "";
  for ({ pattern: p } of parsedInput.rules) {
    if (new RegExp(p).test("x")) return true;
  }
  return false;
};
`,
  // A var first declared in the then-arm still reaches a sink after the if.
  "var-across-arms-after.ts": `export const run = ({ parsedInput }: any, cond: boolean) => {
  if (cond) {
    var p = parsedInput.pattern;
  } else {
    p = "^[a-z]+$";
  }
  return new RegExp(p).test("x");
};
`,
  // Thirty if statements nested in each other's then-arms: the write log stays linear in the nesting.
  "deeply-nested-then-arms.ts": `export const run = ({ parsedInput }: any, c: boolean) => {
  let a = "";
  let b = "";
${Array.from({ length: 30 }, () => "  if (c) {\n    a = parsedInput.p;\n    b = a;").join("\n")}
${Array.from({ length: 30 }, () => "  }").join("\n")}
  return new RegExp(b).test("x");
};
`,
  // A var first declared in the then-arm is the binding the else arm writes request input to.
  "var-declared-in-then-written-in-else.ts": `export const run = ({ parsedInput }: any, cond: boolean) => {
  if (cond) {
    var p = "^[a-z]+$";
  } else {
    p = parsedInput.pattern;
  }
  return new RegExp(p).test("x");
};
`,
  // A request field inside an array literal survives destructuring.
  "array-partial-label.ts": `export const run = ({ parsedInput }: any) => {
  const [{ pattern }] = [{ pattern: parsedInput.pattern }];
  return new RegExp(pattern).test("x");
};
`,
  // The replacement string is copied into the result.
  "replace-replacement.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp("^TOKEN$".replace("TOKEN", parsedInput.pattern)).test("x");
`,
  "concat-argument.ts": `export const run = ({ parsedInput }: any) => new RegExp("^".concat(parsedInput.pattern)).test("x");
`,
  // A label wrapped 26 times shares one node per level: comparing and joining it stays linear.
  "shared-label-graph.ts": `export const run = ({ parsedInput }: any) => {
  const p0 = parsedInput.pattern;
${Array.from({ length: 26 }, (_, i) => `  const p${i + 1} = { l: p${i}, r: p${i} };`).join("\n")}
  use(p26);
  use(p26);
};
const use = (label: any) => new RegExp(label${".l".repeat(26)}).test("x");
`,
  // Iterating an array literal reads its elements' per-index labels.
  "array-literal-for-of.ts": `export const run = ({ parsedInput }: any) => {
  for (const rule of [{ pattern: parsedInput.pattern }]) {
    if (new RegExp(rule.pattern).test("x")) return true;
  }
  return false;
};
`,
  "array-literal-map.ts": `export const run = ({ parsedInput }: any) =>
  [{ pattern: parsedInput.pattern }].map((rule) => new RegExp(rule.pattern));
`,
  "array-computed-index.ts": `export const run = ({ parsedInput }: any, i: number) => {
  const rules = [{ pattern: parsedInput.pattern }];
  return new RegExp(rules[i].pattern).test("x");
};
`,
  "concat-spread.ts": `export const run = ({ parsedInput }: any) =>
  new RegExp("^".concat(...[parsedInput.pattern])).test("x");
`,
  "global-regexp.ts": `export const run = ({ parsedInput }: any) => new globalThis.RegExp(parsedInput.pattern).test("x");
`,
  "reduce-callback.ts": `export const run = ({ parsedInput }: any) =>
  parsedInput.patterns.reduce((ok: boolean, p: string) => ok && new RegExp(p).test("x"), true);
`,
  // Two call sites pass the value at different depths; the whole-value one still counts.
  "helper-two-call-sites.ts": `export async function POST(req: Request) {
  const body = await req.json();
  use({ p: body.pattern });
  use({ p: { x: body.other } });
}
const use = (input: { p: any }) => new RegExp(input.p).test("x");
`,
};

let results: Record<string, FixtureDiagnostic[]>;
const hits = (file: string) => results[file].filter((diagnostic) => diagnostic.ruleId === RULE);

describe(RULE, () => {
  beforeAll(() => {
    results = lintFixtures(`${root}apps/web`, banned);
  }, 120_000);

  test.each(Object.keys(banned))("reports %s", (file) => {
    expect(hits(file)).toEqual([expect.objectContaining({ severity: "error" })]);
  });
});
