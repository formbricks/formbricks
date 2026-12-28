import { codes, compile, lightRules, reject, run } from "./__mocks__/processor-fixtures";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { CUSTOM_CSS_MAX_SOURCE_BYTES } from "@formbricks/types/custom-css";
import { CUSTOM_CSS_LIGHTNINGCSS_VERSION } from "./constants";
import {
  BLOCK_EXTERNAL_CUSTOM_CSS_RESOURCES,
  CUSTOM_CSS_PROCESSOR_VERSION,
  getCustomCssProcessorVersion,
  processCustomCss,
} from "./index";

const darkRules = (dark: string) => {
  const { compiled } = compile(null, dark);
  return compiled.dark!.slice("@layer fb-survey-dark{".length, -1);
};

describe("API and URL policy", () => {
  test("blocks external resources by default", () => {
    expect(BLOCK_EXTERNAL_CUSTOM_CSS_RESOURCES).toBe(true);
    const result = compile(".a { background: url(https://cdn.example/a.png); color: red }");
    expect(codes(result.warnings)).toEqual(["external_resource_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{#fbjs .a{color:red!important}}");
    expect(result.processorVersion).toBe(CUSTOM_CSS_PROCESSOR_VERSION);
  });

  test("blocks relative, data and same-origin URLs too", () => {
    for (const url of ["a.png", "/a.png", "data:image/png;base64,AAAA", "//cdn.example/a.png"]) {
      expect(codes(compile(`.a { background-image: url("${url}") }`).warnings)).toEqual([
        "external_resource_removed",
      ]);
    }
  });

  test("turning the policy off only lets web and image URLs through", () => {
    const open = { blockExternalResources: false };
    const allowed = run(
      '.a { background: url(https://cdn.example/a.png) } .b { background: url("data:image/svg+xml,x") } .c { background-image: url(rel.png) }',
      null,
      "survey",
      open
    );
    expect(allowed.ok && allowed.warnings).toEqual([]);
    expect(allowed.ok && allowed.compiled.light).toContain(
      "background:url(https://cdn.example/a.png)!important"
    );

    for (const dangerous of [
      "javascript:alert(1)",
      " JaVa\tScRiPt:x",
      "vbscript:x",
      "data:text/html,x",
      "file:///etc/passwd",
    ]) {
      const result = run(`.a { background: url("${dangerous}") }`, null, "survey", open);
      expect(result.ok && codes(result.warnings)).toEqual(["unsafe_value_removed"]);
    }
    const viaString = run('.a { background-image: image("javascript:x") }', null, "survey", open);
    expect(viaString.ok && codes(viaString.warnings)).toEqual(["unsafe_value_removed"]);
  });

  test("turning the policy off cannot disable the rest of the processor", () => {
    const open = { blockExternalResources: false };
    const result = run(
      '@import url("https://fonts.example/a.css");\n@font-face { font-family: x; src: url(https://fonts.example/a.woff2) }\n' +
        ":root ~ div { color: red }\n.a { position: fixed; width: expression(1); content: attr(title) }\n@layer x { .b { color: red } }\n.c { color: red }",
      null,
      "survey",
      open
    );
    if (!result.ok) throw new Error("expected success");
    expect(codes(result.warnings)).toEqual([
      "import_removed",
      "font_face_removed",
      "unsafe_selector_removed",
      "fixed_position_removed",
      "unsafe_value_removed",
      "unsafe_value_removed",
      "unsupported_at_rule_removed",
    ]);
    expect(result.compiled.light).toBe("@layer fb-survey{#fbjs .c{color:red!important}}");
    expect(result.processorVersion).not.toBe(CUSTOM_CSS_PROCESSOR_VERSION);

    const tooLarge = run("a".repeat(CUSTOM_CSS_MAX_SOURCE_BYTES.survey + 1), null, "survey", open);
    expect(!tooLarge.ok && tooLarge.errors[0].code).toBe("source_too_large");
    const tooDeep = run(".a{".repeat(100), null, "survey", open);
    expect(!tooDeep.ok && tooDeep.errors[0].code).toBe("limit_exceeded");
  });

  test("an @import after other rules is removed with the same warning, not rejected as a syntax error", () => {
    // Concatenated stylesheets put an @import mid-file; browsers ignore it there and the rest applies.
    const result = compile(
      '.a { color: red }\n@import url("https://cdn.example/b.css");\n.b { color: red }',
      '.c { color: red }\r\n  @import "d.css" screen;\r\n.d { color: red }'
    );
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: "import_removed", appearance: "light", line: 2, column: 1 }),
      expect.objectContaining({ code: "import_removed", appearance: "dark", line: 2, column: 3 }),
    ]);
    expect(result.compiled.light).toBe("@layer fb-survey{#fbjs .a,#fbjs .b{color:red!important}}");

    // Line and column numbers after the removed rule still point at the creator's source.
    expect(reject('.a {}\n@import "b.css";\n.b { color: red } }').errors).toEqual([
      expect.objectContaining({ code: "syntax_error", line: 3, column: 20 }),
    ]);
  });

  test("the processor version changes with the URL policy", () => {
    expect(getCustomCssProcessorVersion(true)).toBe(CUSTOM_CSS_PROCESSOR_VERSION);
    expect(getCustomCssProcessorVersion(false)).not.toBe(getCustomCssProcessorVersion(true));
    const open = run(".a { color: red }", null, "survey", { blockExternalResources: false });
    expect(open.ok && open.processorVersion).toBe(getCustomCssProcessorVersion(false));
  });

  test("the installed lightningcss is the one the processor version was produced with", () => {
    // Its printer shapes the output: bump the processor revision when upgrading it.
    const require = createRequire(import.meta.url);
    const manifestPath = join(dirname(require.resolve("lightningcss")), "..", "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      version: string;
    };
    expect(manifest.version).toBe(CUSTOM_CSS_LIGHTNINGCSS_VERSION);
  });

  test("the same source and scope always produce the same output", () => {
    const source =
      ":root { --ink: #123 } .a, .b { color: var(--ink); &:hover { color: red } } @import 'x.css';";
    expect(run(source, source, "workspace")).toEqual(run(source, source, "workspace"));
    expect(run(source, null, "workspace")).not.toEqual(run(source, null, "survey"));
  });

  test("returns one layer per field and null for empty fields", () => {
    expect(compile(".a { color: red }", "  \n ").compiled).toEqual({
      light: "@layer fb-survey{#fbjs .a{color:red!important}}",
      dark: null,
    });
    expect(compile(null, ".a { color: red }", "workspace").compiled).toEqual({
      light: null,
      dark: "@layer fb-workspace-dark{#fbjs[data-appearance=dark] .a{color:red!important}}",
    });
    // A field whose every rule was removed still compiles to its (empty) layer.
    expect(compile("@import 'x.css';").compiled.light).toBe("@layer fb-survey{}");
  });

  test("rejects malformed arguments as a processing failure instead of throwing", () => {
    const result = processCustomCss({ scope: "survey", input: { light: 1, dark: null } as never });
    expect(result.ok || result.errors[0].code).toBe("processing_failed");
  });
});

describe("selector scoping", () => {
  test("a leading byte order mark (a file saved with one) stays out of the first selector", () => {
    expect(lightRules("\uFEFF.a { color: red }")).toBe("#fbjs .a{color:red!important}");
    expect(lightRules("\uFEFF:root { --a: 1 }")).toBe("#fbjs{--a:1!important}");
  });

  test.each([
    [":root { --a: 1 }", "#fbjs{--a:1!important}"],
    ["html { color: red }", "#fbjs{color:red!important}"],
    ["BODY { color: red }", "#fbjs{color:red!important}"],
    ["#fbjs { color: red }", "#fbjs{color:red!important}"],
    [String.raw`#\66 bjs .x { color: red }`, "#fbjs .x{color:red!important}"],
    ["html.x .y { color: red }", "#fbjs.x .y{color:red!important}"],
    ["body > * { margin: 0 }", "#fbjs>*{margin:0!important}"],
    [":root::before { content: 'x' }", '#fbjs:before{content:"x"!important}'],
    [
      '.a, body, [data-fb-part="card"] { color: red }',
      "#fbjs .a,#fbjs,#fbjs [data-fb-part=card]{color:red!important}",
    ],
    [
      ".a + .b, .a ~ .b, #fbjs .c + .d { color: red }",
      "#fbjs .a+.b,#fbjs .a~.b,#fbjs .c+.d{color:red!important}",
    ],
    [":is(html, body) .x { color: red }", "#fbjs :is(#fbjs,#fbjs) .x{color:red!important}"],
    [
      '#fbjs[data-appearance="dark"] .a { color: red }',
      "#fbjs[data-appearance=dark] .a{color:red!important}",
    ],
  ])("light: %s", (source, expected) => {
    expect(lightRules(source)).toBe(expected);
  });

  test("supports the documented hooks, states and pseudo-classes", () => {
    const source = [
      '[data-fb-part="option"]:has(:checked) [data-fb-part="option-control"] { border-color: green }',
      '[data-fb-part="option"][aria-checked="true"] { border-color: green }',
      '[data-fb-part="input"][aria-invalid="true"] { border-color: red }',
      '[data-fb-part="button-primary"]:hover:not(:disabled), [data-fb-part="button-back"]:active { opacity: .8 }',
      '[data-fb-part="input"]:focus-visible { outline: 2px solid transparent }',
      ":where(.a, .b) :is(.c, .d) input:checked { color: red }",
    ].join("\n");
    const result = compile(source);
    expect(result.warnings).toEqual([]);
    // The minifier merges neighbouring rules with the same declarations into one list.
    expect(result.compiled.light).toContain(
      "#fbjs [data-fb-part=option]:has(:checked) [data-fb-part=option-control],#fbjs [data-fb-part=option][aria-checked=true]{border-color:green!important}"
    );
    expect(result.compiled.light).toContain(
      "#fbjs [data-fb-part=input][aria-invalid=true]{border-color:red!important}"
    );
    expect(result.compiled.light).toContain("#fbjs [data-fb-part=button-primary]:hover:not(:disabled)");
    expect(result.compiled.light).toContain("#fbjs [data-fb-part=input]:focus-visible");
    expect(result.compiled.light).toContain("#fbjs :where(.a,.b) :is(.c,.d) input:checked");
  });

  test.each([
    [":root { --ink: #fff }", "#fbjs[data-appearance=dark]{--ink:#fff!important}"],
    [
      "html, body, #fbjs { color: red }",
      "#fbjs[data-appearance=dark],#fbjs[data-appearance=dark],#fbjs[data-appearance=dark]{color:red!important}",
    ],
    [".a { color: red }", "#fbjs[data-appearance=dark] .a{color:red!important}"],
    [
      '#fbjs[data-appearance="dark"] .a { color: red }',
      "#fbjs[data-appearance=dark] .a{color:red!important}",
    ],
    ["html.x { color: red }", "#fbjs[data-appearance=dark].x{color:red!important}"],
  ])("dark: %s", (source, expected) => {
    expect(darkRules(source)).toBe(expected);
  });

  test.each([
    [":root ~ div { color: red }"],
    ["html + x { color: red }"],
    ["#fbjs ~ * { color: red }"],
    ["body + * { color: red }"],
    [":root:hover ~ .x { color: red }"],
    [".host-page :root .x { color: red }"],
    [".host-page #fbjs { color: red }"],
    ["div body { color: red }"],
    [":host { color: red }"],
    [":host(.x) .y { color: red }"],
    ["::backdrop { background: red }"],
    [".a::part(x) { color: red }"],
    ["::slotted(p) { color: red }"],
    ["::view-transition-old(root) { color: red }"],
    [":is(.a, :host) { color: red }"],
    ["*|div { color: red }"],
    ["& { color: red }"],
    ["& + div { color: red }"],
    [".a:not(&) { color: red }"],
  ])("removes a selector that could reach outside the survey: %s", (source) => {
    const result = compile(source);
    expect(codes(result.warnings)).toEqual(["unsafe_selector_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test("removes only the unsafe selectors of a list", () => {
    const result = compile(".a, :root ~ div, body > .b { color: red }");
    expect(codes(result.warnings)).toEqual(["unsafe_selector_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{#fbjs .a,#fbjs>.b{color:red!important}}");
  });

  test.each([
    [":root { & + div { color: red } }"],
    [":root { & ~ * { color: red } }"],
    ["body { .a & { color: red } }"],
    [".a { :not(&) { color: red } }"],
    [".a { :has(&) { color: red } }"],
    [".a { .b & { color: red } }"],
    [":root { .a, & + div { color: red } }"],
  ])("keeps nested selectors inside their parent: %s", (source) => {
    const result = compile(source);
    expect(codes(result.warnings)).toContain("unsafe_selector_removed");
    expect(result.compiled.light).not.toMatch(/\+div|~\*|:not\(\.a\)|:has\(\.a\)|\.b #fbjs/);
  });

  test("flattens nesting for the M2.01 targets", () => {
    expect(lightRules(".a { color: red; &:hover { color: blue } > .b { color: green } .c & {} }")).toBe(
      "#fbjs .a{color:red!important}#fbjs .a:hover{color:#00f!important}#fbjs .a>.b{color:green!important}"
    );
    expect(lightRules(":root { --a: 1; .b { --c: 2 } & > .d { --e: 3 } }")).toBe(
      "#fbjs{--a:1!important}#fbjs .b{--c:2!important}#fbjs>.d{--e:3!important}"
    );
    expect(lightRules(".a, .b { .c { color: red } }")).toBe(":is(#fbjs .a,#fbjs .b) .c{color:red!important}");
    expect(lightRules(".a { @media (width >= 600px) { color: red } }")).toBe(
      "@media (min-width:600px){#fbjs .a{color:red!important}}"
    );
    expect(lightRules(".a { :root & { color: red } }")).toBe("");
  });

  test.each([
    [".a:has(> .b) { color: red }", "#fbjs .a:has(>.b){color:red!important}"],
    [
      '[data-fb-part="option"]:has(+ .x) { color: red }',
      "#fbjs [data-fb-part=option]:has(+.x){color:red!important}",
    ],
    [".a:has(~ .b, .c) { color: red }", "#fbjs .a:has(~.b,.c){color:red!important}"],
    [":root:has(> .a) { color: red }", "#fbjs:has(>.a){color:red!important}"],
    [":root:has(.a ~ .b) { color: red }", "#fbjs:has(.a~.b){color:red!important}"],
    [".a { &:has(> .b) { color: red } }", "#fbjs .a:has(>.b){color:red!important}"],
    [".a { &:has(+ .b) { color: red } }", "#fbjs .a:has(+.b){color:red!important}"],
  ])("keeps a relative :has() and scopes it: %s", (source, expected) => {
    const result = compile(source);
    expect(result.warnings).toEqual([]);
    expect(result.compiled.light).toBe(`@layer fb-survey{${expected}}`);
  });

  test("relative :has() arguments do not count towards the universal-step limit", () => {
    expect(compile(".a:has(> .b) .c:has(> .d) .e:has(+ .f) { color: red }").warnings).toEqual([]);
  });

  test.each([
    ["#fbjs:has(~ .host) { color: red }"],
    [":root:has(+ x) { color: red }"],
    ["body:has(~ x) { color: red }"],
    ["html:has(> .a, + .b) { color: red }"],
    [":root:not(:has(~ .host)) { color: red }"],
    [":root:is(.x:has(+ .host)) { color: red }"],
    [":root { &:has(~ .host) { color: red } }"],
    [".a, :root { &:has(+ .host) { color: red } }"],
    [":scope .a { color: red }"],
    [".a:has(:scope) { color: red }"],
    [".a:has(:scope .b) { color: red }"],
    [".a:has(.b :scope) { color: red }"],
    [".a:has(:scope.x > .b) { color: red }"],
    [".a:has(:is(:scope) > .b) { color: red }"],
    [".a:has(> :scope) { color: red }"],
  ])("removes a :has() that reads the root's siblings, and written-out :scope: %s", (source) => {
    const result = compile(source);
    expect(codes(result.warnings)).toEqual(["unsafe_selector_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test("a sibling :has() stays valid once the subject is below the root", () => {
    expect(lightRules(":root > .a:has(~ .b) { color: red }")).toBe("#fbjs>.a:has(~.b){color:red!important}");
    expect(darkRules(".a:has(+ .b) { color: red }")).toBe(
      "#fbjs[data-appearance=dark] .a:has(+.b){color:red!important}"
    );
    expect(codes(compile(null, ":root:has(~ .host) { color: red }").warnings)).toEqual([
      "unsafe_selector_removed",
    ]);
  });

  test("sibling steps below the root stay inside it", () => {
    expect(lightRules(".a { & + .b { color: red } }")).toBe("#fbjs .a+.b{color:red!important}");
    expect(lightRules(":root { > .a { & ~ .b { color: red } } }")).toBe("#fbjs>.a~.b{color:red!important}");
  });
});
