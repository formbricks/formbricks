import { codes, compile, lightRules, reject, run } from "./__mocks__/processor-fixtures";
import { transform } from "lightningcss";
import { describe, expect, test, vi } from "vitest";
import { CUSTOM_CSS_MAX_SOURCE_BYTES } from "@formbricks/types/custom-css";
import {
  CUSTOM_CSS_MAX_RULES,
  CUSTOM_CSS_MAX_WARNINGS,
  type TCustomCssRoot,
  normalizeCustomCssInput,
} from "./index";

vi.mock("lightningcss", async (importOriginal) => {
  const original = await importOriginal<typeof import("lightningcss")>();
  return { ...original, transform: vi.fn(original.transform) };
});

/** `run`, with what lightningcss was made to do: the sheets it parsed, and the bytes of CSS it printed. */
const runCounted = (source: string) => {
  vi.mocked(transform).mockClear();
  const result = run(source, null, "workspace");
  const { results } = vi.mocked(transform).mock;
  return {
    result,
    parsed: results.length,
    printed: results.reduce((sum, { type, value }) => sum + (type === "return" ? value.code.length : 0), 0),
  };
};

describe("HTML style breakout", () => {
  test.each([
    [".a { content: '</style><script>alert(1)</script>' }"],
    ['.a { --x: "</STYLE >" }'],
    ['[title="</style>"] { color: red }'],
    [String.raw`.a\<\/style { color: red }`],
    [".a { --x: </style> }"],
    [".a { font-family: '</style>' }"],
    ["/*! </style> */ .a { color: red }"],
    [".a { grid-template-areas: '</style>' }"],
  ])("never emits a closing tag: %s", (source) => {
    const result = compile(source);
    const output = `${result.compiled.light}`;
    expect(output).not.toMatch(/<\/|<!--/);
    expect(output.toLowerCase()).not.toContain("</style");
  });

  test("escapes < so string values keep their meaning", () => {
    expect(lightRules(".a { content: 'a < b' }")).toBe(String.raw`#fbjs .a{content:"a \3c  b"!important}`);
  });
});

describe("limits and failures", () => {
  test("rejects syntax errors with a location and a reason that does not echo the source", () => {
    const result = reject(".a { color: red }\n.b { background: url(SECRET'VALUE) }");
    expect(result.errors).toEqual([
      expect.objectContaining({ code: "syntax_error", appearance: "light", line: 2, column: 18 }),
    ]);
    expect(result.errors[0].reason).not.toMatch(/SECRET|VALUE/);
    expect(reject(".a { color: red } }").errors[0].code).toBe("syntax_error");
  });

  test("rejects a block left open at the end, at its brace, rather than nesting what follows", () => {
    // Browsers and lightningcss both close it at the end of the input, so `.b` would become `.a .b`.
    const result = reject(".a { color: red\n.b { color: blue }", ".c { color: red");
    expect(result.errors).toEqual([
      expect.objectContaining({ code: "syntax_error", appearance: "light", line: 1, column: 4 }),
      expect.objectContaining({ code: "syntax_error", appearance: "dark", line: 1, column: 4 }),
    ]);
    expect(result.errors[0].reason).toBe("This block is never closed; a } is probably missing.");
  });

  test("reports errors from both fields and never returns partial output", () => {
    const result = reject(".a { color: red } }", ".b { color: red } }");
    expect(result.errors.map((error) => error.appearance)).toEqual(["light", "dark"]);
  });

  test("checks the combined UTF-8 size before parsing", () => {
    const half = "€".repeat(Math.ceil(CUSTOM_CSS_MAX_SOURCE_BYTES.survey / 6) + 1);
    const result = reject(`/*${half}*/`, `/*${half}*/`);
    expect(result.errors).toEqual([
      expect.objectContaining({ code: "source_too_large", appearance: null, line: null, column: null }),
    ]);
    expect(compile(`/*${half}*/`, `/*${half}*/`, "workspace").ok).toBe(true);
  });

  test("rejects output that grows past the budget", () => {
    // Each declaration gains `!important` and each selector `#fbjs `: the source fits, the output does not.
    let source = "";
    for (let i = 0; source.length < CUSTOM_CSS_MAX_SOURCE_BYTES.survey - 30; i++)
      source += `.a${i}{--x:${i};--y:2}\n`;
    expect(reject(source).errors).toEqual([
      expect.objectContaining({ code: "output_too_large", appearance: "light" }),
    ]);

    // Each field fits on its own; together they do not.
    let half = "";
    for (let i = 0; half.length < CUSTOM_CSS_MAX_SOURCE_BYTES.survey / 4; i++) half += `.a${i}{--x:${i}}\n`;
    expect(reject(half, half).errors).toEqual([
      expect.objectContaining({ code: "output_too_large", appearance: null, line: null }),
    ]);
  });

  // Refused by the pre-scan, which is linear (`prescan.test.ts`), before the native parser sees the source.
  test.each([
    ["deep nesting", ".a{".repeat(10_000) + "}".repeat(10_000)],
    ["deep functions", `.a{width:${"calc(".repeat(10_000)}1px${")".repeat(10_000)}}`],
    ["deep :is()", `${":is(".repeat(10_000)}.a${")".repeat(10_000)}{color:red}`],
    ["deep brackets in a custom property", `.a{--x:${"[{(".repeat(5_000)}}`],
    ["deep nesting hidden behind url(/*)", `.a{b:url(/*)}${".a{".repeat(10_000)}`],
    ["many rules", `.a{b:c}`.repeat(CUSTOM_CSS_MAX_RULES + 1)],
  ])("rejects %s with limit_exceeded before parsing it", (_, source) => {
    const { result, ...work } = runCounted(source);
    expect(work).toEqual({ parsed: 0, printed: 0 });
    expect(result.ok || result.errors[0].code).toBe("limit_exceeded");
    expect(result.ok).toBe(false);
  });

  test.each([
    ["a huge selector list", `${Array.from({ length: 5_000 }, (_, i) => `.s${i}`).join(",")}{color:red}`],
    ["a huge :is() list", `:is(${Array.from({ length: 1_000 }, (_, i) => `.s${i}`).join(",")}){color:red}`],
    ["a long selector", `${Array.from({ length: 40 }, (_, i) => `.s${i}`).join(" ")}{color:red}`],
    ["a universal chain", "#fbjs * * * *:not(.x) { outline: 0 }"],
    ["a universal chain built by nesting", "* { * { * { color: red } } }"],
  ])("rejects %s with limit_exceeded after one parse, before printing it", (_, source) => {
    const { result, ...work } = runCounted(source);
    expect(work).toEqual({ parsed: 1, printed: 0 });
    expect(result.ok || result.errors[0].code).toBe("limit_exceeded");
    expect(result.ok).toBe(false);
  });

  test("bounds nesting expansion before printing it", () => {
    // Each level's `&` repeats the whole parent list: 8 levels of 8 selectors would print 8^8 copies.
    const list = Array.from({ length: 8 }, (_, i) => `.s${i}`).join(",");
    const source = `${list}{`.repeat(8) + "color:red" + "}".repeat(8);
    const { result, ...work } = runCounted(source);
    expect(work).toEqual({ parsed: 1, printed: 0 });
    expect(result.ok || result.errors[0].code).toBe("output_too_large");
  });

  test("accepts `.question *` and other single universal steps", () => {
    expect(compile(".question * { font-family: Inter } #fbjs > * + * { margin-top: 4px }").warnings).toEqual(
      []
    );
  });

  // The property is the processor's running time on user CSS, and a count of lightningcss calls would
  // miss a quadratic loop in the processor's own code. A wall-clock budget, though, fails whenever other
  // test files share the CPU (ENG-7837), so this compares the processor against itself: SCALE times the
  // rules takes about SCALE times as long when linear, SCALE² when quadratic. CPU contention slows both
  // sizes alike, and the median of interleaved samples drops one-off stalls. The timeout only catches a
  // hang: on a loaded CPU the samples alone can outlast the 5 s default.
  test("processes a full-size stylesheet in time linear in its rules", { timeout: 60_000 }, () => {
    const SCALE = 4;
    const SAMPLES = 5;
    const stylesheet = (ruleCount: number) =>
      Array.from(
        { length: ruleCount },
        (_, i) =>
          `[data-fb-part="option"].o${i}:hover { color: #123456; background: linear-gradient(red, blue); border-radius: ${i}px }\n`
      ).join("");
    const sheets = { small: stylesheet(400 / SCALE), large: stylesheet(400) };
    // About half the workspace budget, as large as a real stylesheet gets.
    expect(sheets.large.length).toBeGreaterThan(CUSTOM_CSS_MAX_SOURCE_BYTES.workspace / 3);
    expect(sheets.large.length).toBeLessThan(CUSTOM_CSS_MAX_SOURCE_BYTES.workspace);
    const samples = { small: [] as number[], large: [] as number[] };
    for (let sample = 0; sample < SAMPLES; sample++) {
      for (const size of ["small", "large"] as const) {
        const start = performance.now();
        const result = run(sheets[size], null, "workspace");
        samples[size].push(performance.now() - start);
        expect(result.ok).toBe(true);
      }
    }
    const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
    // Halfway, on a log scale, between linear (SCALE) and quadratic (SCALE²).
    expect(median(samples.large) / median(samples.small)).toBeLessThan(SCALE * Math.sqrt(SCALE));
  });
});

describe("warnings", () => {
  test("point at the removed construct in its own field, 1-based", () => {
    const result = compile(
      '@import url("https://fonts.example/inter.css");\n.a { color: red }\n\n  :root ~ .x { color: red }',
      ".b { color: red }\n.c {\n  color: red;\n  background: url(https://evil.example/?token=SECRET123);\n}\n.d { & { position: fixed } }"
    );
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: "import_removed", appearance: "light", line: 1, column: 1 }),
      expect.objectContaining({ code: "unsafe_selector_removed", appearance: "light", line: 4, column: 3 }),
      expect.objectContaining({ code: "external_resource_removed", appearance: "dark", line: 4, column: 15 }),
      expect.objectContaining({ code: "fixed_position_removed", appearance: "dark", line: 6, column: 6 }),
    ]);
    expect(result.warnings.every((warning) => warning.scope === "survey")).toBe(true);
    expect(JSON.stringify(result.warnings)).not.toMatch(/SECRET|evil|fonts\.example/);
  });

  test(`lists at most ${CUSTOM_CSS_MAX_WARNINGS} warnings and still removes everything`, () => {
    const source = Array.from({ length: 150 }, (_, i) => `.a${i} { background: url(x${i}.png) }`).join("\n");
    const result = compile(source, null, "workspace");
    expect(result.warnings).toHaveLength(CUSTOM_CSS_MAX_WARNINGS);
    expect(result.compiled.light).toBe("@layer fb-workspace{}");
  });
});

describe("declarations that do nothing", () => {
  test("a misspelled property and an unreadable value stay, each with a located note", () => {
    const { compiled, warnings } = compile(".a {\n  colr: red;\n  color: notacolor;\n  width: 10px;\n}");
    expect(warnings.map(({ code, line, column }) => ({ code, line, column }))).toEqual([
      { code: "unknown_property", line: 2, column: 3 },
      { code: "invalid_value", line: 3, column: 3 },
    ]);
    expect(compiled.light).toContain("colr:red");
    expect(compiled.light).toContain("width:10px");
  });

  test("valid modern CSS, custom properties, vendor prefixes and var() values get no note", () => {
    const { warnings } = compile(
      ".a{--x:1;-webkit-foo:bar;color:var(--x);margin:env(safe-area-inset-top);box-shadow:none;" +
        "quotes:none;content:'x';text-wrap:balance;field-sizing:content;color:light-dark(#000,#fff)}"
    );
    expect(warnings).toEqual([]);
  });

  test("removals come first, so a file full of notes cannot push one out of the capped list", () => {
    const { warnings } = compile(
      `${".a{colr:red}".repeat(120)}\n.b{position:fixed}`,
      '@import "x.css";\n.c{colr:red}'
    );
    expect(codes(warnings).slice(0, 2)).toEqual(["import_removed", "fixed_position_removed"]);
    expect(warnings).toHaveLength(CUSTOM_CSS_MAX_WARNINGS);
  });
});

describe("scoping root", () => {
  // One stylesheet through every rewrite the root takes part in: aliases, anchoring, dark anchoring,
  // nesting, arguments, at-rules — plus the third-party loads stripped on the way.
  const CORPUS_LIGHT = `@import url("https://fonts.googleapis.com/css2?family=Inter");
@font-face { font-family: "Acme"; src: url(https://cdn.example/acme.woff2); }
:root { --brand: #1f5f8b; }
html.page, body > * { color: var(--brand); }
#fbjs [data-fb-part="headline"] { font-weight: 600; background: url(https://cdn.example/a.png); }
.card { padding: 4px; &:hover { color: red } & + .card { margin: 0 } :root & { color: blue } }
:is(html, body) .x, .y:has(> input:checked) { color: blue }
@media (max-width: 600px) { .a { font-size: 12px } }
@keyframes pulse { from { opacity: 0 } to { opacity: 1 } }
.pulse { animation: pulse 1s }
.host-page :root .x { color: red }`;
  const CORPUS_DARK = `:root { --brand: #7ab8e0; }
html.x, .card { color: white; animation: pulse 2s }`;

  test("with no root, survey CSS compiles byte-for-byte as before the root option existed", () => {
    const result = compile(CORPUS_LIGHT, CORPUS_DARK);
    expect(codes(result.warnings)).toEqual([
      "import_removed",
      "font_face_removed",
      "external_resource_removed",
      "unsafe_selector_removed",
      "unsafe_selector_removed",
    ]);
    // Captured from the processor before the root option existed; it must never move.
    expect(result.compiled.light).toBe(
      "@layer fb-survey{#fbjs{--brand:#1f5f8b!important}#fbjs.page,#fbjs>*{color:var(--brand)!important}" +
        "#fbjs [data-fb-part=headline]{font-weight:600!important}#fbjs .card{padding:4px!important}" +
        "#fbjs .card:hover{color:red!important}#fbjs .card+.card{margin:0!important}" +
        "#fbjs :is(#fbjs,#fbjs) .x,#fbjs .y:has(>input:checked){color:#00f!important}" +
        "@media (max-width:600px){#fbjs .a{font-size:12px!important}}" +
        "@keyframes fb-survey--pulse{0%{opacity:0}to{opacity:1}}" +
        "#fbjs .pulse{animation:1s fb-survey--pulse!important}}"
    );
    expect(result.compiled.dark).toBe(
      "@layer fb-survey-dark{#fbjs[data-appearance=dark]{--brand:#7ab8e0!important}" +
        "#fbjs[data-appearance=dark].x,#fbjs[data-appearance=dark] .card{color:#fff!important;animation:2s fb-survey--pulse!important}}"
    );
  });

  const CREATIVE_ROOT: TCustomCssRoot = { type: "class", name: "fb-creative" };
  const compileInRoot = (light: string | null, dark: string | null, root: TCustomCssRoot) => {
    const result = run(light, dark, "survey", { root });
    if (!result.ok) throw new Error(`expected success, got ${JSON.stringify(result.errors)}`);
    return result;
  };

  test("scopes to a given root, stripping the same third-party loads", () => {
    const result = compileInRoot(CORPUS_LIGHT, CORPUS_DARK, CREATIVE_ROOT);
    expect(codes(result.warnings)).toEqual([
      "import_removed",
      "font_face_removed",
      "external_resource_removed",
      "unsafe_selector_removed",
      "unsafe_selector_removed",
    ]);
    // `#fbjs` is no root alias here: it is an element like any other, looked for inside the root.
    expect(result.compiled.light).toBe(
      "@layer fb-survey{.fb-creative{--brand:#1f5f8b!important}.fb-creative.page,.fb-creative>*{color:var(--brand)!important}" +
        ".fb-creative #fbjs [data-fb-part=headline]{font-weight:600!important}.fb-creative .card{padding:4px!important}" +
        ".fb-creative .card:hover{color:red!important}.fb-creative .card+.card{margin:0!important}" +
        ".fb-creative :is(.fb-creative,.fb-creative) .x,.fb-creative .y:has(>input:checked){color:#00f!important}" +
        "@media (max-width:600px){.fb-creative .a{font-size:12px!important}}" +
        "@keyframes fb-survey--pulse{0%{opacity:0}to{opacity:1}}" +
        ".fb-creative .pulse{animation:1s fb-survey--pulse!important}}"
    );
    expect(result.compiled.dark).toBe(
      "@layer fb-survey-dark{.fb-creative[data-appearance=dark]{--brand:#7ab8e0!important}" +
        ".fb-creative[data-appearance=dark].x,.fb-creative[data-appearance=dark] .card{color:#fff!important;animation:2s fb-survey--pulse!important}}"
    );
  });

  test.each([
    [
      CREATIVE_ROOT,
      ".fb-creative:hover .b { color: red }",
      "@layer fb-survey{.fb-creative:hover .b{color:red!important}}",
    ],
    [
      CREATIVE_ROOT,
      "div.fb-creative { color: red }",
      "@layer fb-survey{div.fb-creative{color:red!important}}",
    ],
    [
      { type: "id", name: "creative" },
      ".a, #creative > .b { color: red }",
      "@layer fb-survey{#creative .a,#creative>.b{color:red!important}}",
    ],
  ] satisfies [TCustomCssRoot, string, string][])(
    "the root itself anchors a selector: %o %s",
    (root, source, expected) => {
      expect(compileInRoot(source, null, root).compiled.light).toBe(expected);
    }
  );

  test.each([".page .fb-creative { color: red }", ".fb-creative ~ .x { color: red }"])(
    "removes a selector that reaches outside a given root: %s",
    (source) => {
      const result = compileInRoot(source, null, CREATIVE_ROOT);
      expect(codes(result.warnings)).toEqual(["unsafe_selector_removed"]);
      expect(result.compiled.light).toBe("@layer fb-survey{}");
    }
  );
});

describe("normalizeCustomCssInput", () => {
  test("trims fields, maps empty fields to null and no CSS at all to null", () => {
    expect(normalizeCustomCssInput(null)).toBeNull();
    expect(normalizeCustomCssInput(undefined)).toBeNull();
    expect(normalizeCustomCssInput({ light: "  ", dark: null })).toBeNull();
    expect(normalizeCustomCssInput({ light: "\n.a{}\n", dark: " " })).toEqual({ light: ".a{}", dark: null });
    expect(normalizeCustomCssInput({ light: null, dark: ".b{}" })).toEqual({ light: null, dark: ".b{}" });
  });
});
