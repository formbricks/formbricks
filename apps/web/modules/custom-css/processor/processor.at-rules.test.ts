import { codes, compile, lightRules, reject } from "./__mocks__/processor-fixtures";
import type { Declaration } from "lightningcss";
import { describe, expect, test } from "vitest";
import { checkDeclaration } from "./declarations";

describe("at-rules", () => {
  test("keeps @media, @supports and @container with their rules scoped and important", () => {
    expect(
      lightRules(
        "@media (max-width: 600px) { .a { color: red } }\n@supports (display: grid) { :root { --g: 1 } }\n@container card (min-width: 20rem) { .b { color: red } }"
      )
    ).toBe(
      "@media (max-width:600px){#fbjs .a{color:red!important}}@supports (display:grid){#fbjs{--g:1!important}}@container card (min-width:20rem){#fbjs .b{color:red!important}}"
    );
  });

  test("namespaces keyframes and their references per scope and appearance", () => {
    const result = compile(
      '@keyframes pulse { from { opacity: 1 !important } to { opacity: 0 } }\n@keyframes "two words" { to { color: red } }\n.a { animation: pulse 1s infinite }\n.a2 { animation-name: pulse, "two words", spin }\n.b { animation: var(--d) pulse }',
      "@keyframes glow { to { opacity: .5 } }\n.c { animation-name: glow, pulse }",
      "workspace"
    );
    const light = result.compiled.light!;
    expect(light).toContain("@keyframes fb-workspace--pulse{0%{opacity:1}to{opacity:0}}");
    expect(light).toContain("@keyframes fb-workspace--two\\ words{");
    expect(light).toContain("animation:1s infinite fb-workspace--pulse!important");
    // Names the CSS does not define (built-in or host keyframes) are referenced, never redefined.
    expect(light).toContain("animation-name:fb-workspace--pulse,fb-workspace--two\\ words,spin!important");
    expect(light).toContain("animation:var(--d) fb-workspace--pulse!important");
    expect(light).not.toMatch(/@keyframes (pulse|spin)/);
    // Dark CSS can use its own keyframes and those of the light CSS it builds on.
    expect(result.compiled.dark).toContain("@keyframes fb-workspace-dark--glow{");
    expect(result.compiled.dark).toContain(
      "animation-name:fb-workspace-dark--glow,fb-workspace--pulse!important"
    );
  });

  test.each([
    ['@import url("https://fonts.googleapis.com/css2?family=Inter");', "import_removed"],
    ["@import 'a.css' layer(x) supports(display: grid) screen;", "import_removed"],
    ["@font-face { font-family: x; src: url(a.woff2) }", "font_face_removed"],
    ["@layer a, b;", "unsupported_at_rule_removed"],
    ["@layer a { .x { color: red } }", "unsupported_at_rule_removed"],
    ["@scope (.a) to (.b) { .x { color: red } }", "unsupported_at_rule_removed"],
    [
      '@property --x { syntax: "<length>"; inherits: false; initial-value: 0px }',
      "unsupported_at_rule_removed",
    ],
    ["@namespace svg url(http://www.w3.org/2000/svg);", "unsupported_at_rule_removed"],
    ["@page { margin: 1cm }", "unsupported_at_rule_removed"],
    ["@counter-style x { system: cyclic; symbols: a }", "unsupported_at_rule_removed"],
    ["@font-feature-values Font { @styleset { nice: 1 } }", "unsupported_at_rule_removed"],
    ["@starting-style { .x { opacity: 0 } }", "unsupported_at_rule_removed"],
    ["@view-transition { navigation: auto }", "unsupported_at_rule_removed"],
    ["@-moz-document url-prefix() { .x { color: red } }", "unsupported_at_rule_removed"],
    ["@custom-media --small (max-width: 30em);", "unsupported_at_rule_removed"],
    ["@secret-token-123 x { .x { color: red } }", "unsupported_at_rule_removed"],
    [".a { @layer x { color: red } }", "unsupported_at_rule_removed"],
  ])("removes %s", (source, code) => {
    const result = compile(source);
    expect(codes(result.warnings)).toEqual([code]);
    expect(result.warnings[0]).toMatchObject({ line: 1, column: expect.any(Number) });
    expect(result.warnings[0].reason).not.toContain("secret");
    expect(result.compiled.light).not.toMatch(/@(import|font-face|layer x|scope|property|namespace|page)/);
  });

  test("drops @charset silently", () => {
    expect(compile('@charset "utf-8"; .a { color: red }').warnings).toEqual([]);
  });

  test.each([
    ["@supports (background: url(https://cdn.example/a.png)) { .a { color: red } }"],
    [String.raw`@supports (background: u\72 l(https://cdn.example/a.png)) { .a { color: red } }`],
    [String.raw`@supports (background: \75 \72 \6c (a.png)) { .a { color: red } }`],
    ["@supports (display: grid) and (background: IMAGE-SET('a.png' 1x)) { .a { color: red } }"],
    ["@supports not (background: -webkit-cross-fade(url(a.png), url(b.png), 50%)) { .a { color: red } }"],
    ["@supports (content: src('a.png')) or (display: flex) { .a { color: red } }"],
    [".a { @supports (background: image('a.png')) { color: red } }"],
  ])("removes @supports whose condition names a resource function: %s", (source) => {
    const result = compile(source);
    expect(codes(result.warnings)).toEqual(["unsupported_at_rule_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test("keeps @supports conditions without resource functions", () => {
    expect(lightRules("@supports selector(:has(a)) and (not (display: grid)) { .a { color: red } }")).toBe(
      "@supports selector(:has(a)) and (not (display:grid)){#fbjs .a{color:red!important}}"
    );
  });

  test("removes a group rule whose condition loads a resource", () => {
    const result = compile("@container style(--bg: url(x.png)) { .a { color: red } }");
    expect(codes(result.warnings)).toEqual(["external_resource_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });
});

describe("declaration values", () => {
  test.each([
    [".a { background: url(https://evil.example/q1=yes) }", "external_resource_removed"],
    [String.raw`.a { background: u\72 l(https://evil.example/x) }`, "external_resource_removed"],
    [String.raw`.a { background: \75 \72 \6c (https://evil.example/x) }`, "external_resource_removed"],
    [".a { background: URL(https://evil.example/x) }", "external_resource_removed"],
    [".a { --img: url(https://evil.example/x) }", "external_resource_removed"],
    [String.raw`.a { --img: u\72 l(https://evil.example/x) }`, "external_resource_removed"],
    [".a { background: var(--missing, url(https://evil.example/x)) }", "external_resource_removed"],
    [".a { --x: 1px var(--y, image-set('a.png' 1x)) }", "external_resource_removed"],
    [".a { background-image: image-set('a.png' 1x, url(b.png) 2x) }", "external_resource_removed"],
    [".a { background-image: -webkit-image-set('a.png' 1x) }", "external_resource_removed"],
    [".a { background-image: image('a.png') }", "external_resource_removed"],
    [".a { background-image: cross-fade(url(a.png), url(b.png), 50%) }", "external_resource_removed"],
    [".a { background-image: src('a.png') }", "external_resource_removed"],
    [".a { cursor: url(a.cur), auto }", "external_resource_removed"],
    [".a { filter: url(#f) }", "external_resource_removed"],
    [".a { mask-image: url(m.svg) }", "external_resource_removed"],
    [".a { list-style: url(dot.png) }", "external_resource_removed"],
    [".a { content: url(x.png) }", "external_resource_removed"],
    [".a { background-image: element(#host-logo) }", "unsafe_value_removed"],
    [".a { background-image: -moz-element(#host-logo) }", "unsafe_value_removed"],
    [".a { content: attr(data-secret) }", "unsafe_value_removed"],
    [".a { --x: attr(value) }", "unsafe_value_removed"],
    [".a { width: expression(alert(1)) }", "unsafe_value_removed"],
    [".a { --x: <!-- }", "unsafe_value_removed"],
    [".a { behavior: url(x.htc) }", "unsafe_property_removed"],
    [String.raw`.a { beh\61 vior: x }`, "unsafe_property_removed"],
    [".a { -moz-binding: url(x.xml#y) }", "unsafe_property_removed"],
    [".a { view-transition-name: header }", "unsafe_property_removed"],
    [".a { position: fixed; inset: 0; z-index: 2147483647 }", "fixed_position_removed"],
    [".a { POSITION: FIXED }", "fixed_position_removed"],
    [".a { position: fixed !important }", "fixed_position_removed"],
    [".a { position: var(--p) }", "unsafe_value_removed"],
    [".a { position: var(--p, fixed) }", "unsafe_value_removed"],
    [".a { position: env(--p) }", "unsafe_value_removed"],
    [".a { position: inherit }", "unsafe_value_removed"],
    [".a { position: absolute fixed }", "unsafe_value_removed"],
  ])("%s → %s", (source, code) => {
    const result = compile(source);
    expect(codes(result.warnings)).toEqual([code]);
    expect(result.compiled.light).not.toMatch(
      /url\(|image-set|image\(|cross-fade|src\(|element\(|attr\(|expression|behavior|binding|fixed|view-transition|<!--/i
    );
  });

  test.each([
    ["anchor-name: --menu"],
    ["anchor-scope: all"],
    ["position-anchor: --host-logo"],
    ["position-area: top"],
    ["inset-area: top"],
    ["position-try: --flip"],
    ["position-try-fallbacks: flip-block"],
    ["position-try-options: flip-block"],
    ["scroll-timeline-name: --page"],
    ["scroll-timeline: --page y"],
    ["view-timeline-name: --card"],
    ["view-timeline: --card block"],
    ["timeline-scope: --page"],
    [String.raw`anch\6f r-name: --menu`],
  ])("removes properties that register or use page-wide names: %s", (declaration) => {
    const result = compile(`.a { ${declaration} }`);
    expect(codes(result.warnings)).toEqual(["unsafe_property_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test.each([
    ["pointer-events: auto"],
    ["pointer-events: auto !important"],
    ["POINTER-EVENTS: all"],
    [String.raw`pointer-ev\65 nts: auto`],
  ])("removes pointer-events, which would let a corner survey take the page's clicks: %s", (declaration) => {
    const result = compile(`#fbjs * { ${declaration} }`);
    expect(codes(result.warnings)).toEqual(["unsafe_property_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test.each([
    ["top: anchor(--host-logo bottom)"],
    ["width: anchor-size(--host-logo width)"],
    ["--gap: calc(anchor(--x top) + 1px)"],
    ["margin-top: max(1px, ANCHOR(--x top))"],
  ])("removes anchor functions: %s", (declaration) => {
    const result = compile(`.a { ${declaration} }`);
    expect(codes(result.warnings)).toEqual(["unsafe_value_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test("keeps ordinary values, gradients, math, variables and text content", () => {
    const source = [
      ".a { content: 'Required *'; quotes: none }",
      ".b { background: linear-gradient(90deg, #fff 0%, rgb(0 0 0 / .5) 100%), radial-gradient(circle, red, blue) }",
      ".c { width: calc(100% - 2 * var(--gap, 4px)); height: min(10px, 2vh); margin: max(1px, 2px) clamp(1rem, 2vw, 3rem) }",
      ":root { --ring: 0 0 0 3px var(--a), 0 0 4px 6px var(--b); --font: 'Inter', Arial, sans-serif }",
      ".d { position: sticky; top: 0 } .e { position: absolute } .f { position: relative } .g { position: revert-layer }",
      ".h { box-shadow: inset 0 1px 2px rgba(0, 0, 0, .1), 0 0 0 3px var(--ring); transition: background-color .15s ease }",
      ".i { display: none; visibility: hidden; height: 0; color: light-dark(#000, #fff) }",
    ].join("\n");
    const result = compile(source);
    expect(result.warnings).toEqual([]);
    const light = result.compiled.light!;
    expect(light).toContain('content:"Required *"!important');
    expect(light).toContain("linear-gradient(90deg,#fff 0%,#00000080 100%)");
    expect(light).toMatch(/width:calc\(100(\.0)?% - 2 \* var\(--gap,4px\)\)!important/);
    expect(light).toContain("height:min(10px,2vh)!important");
    expect(light).toContain("--ring:0 0 0 3px var(--a), 0 0 4px 6px var(--b)!important");
    expect(light).toContain('--font:"Inter", Arial, sans-serif!important');
    expect(light).toContain("position:sticky!important");
    expect(light).toContain("position:revert-layer!important");
    expect(light).toContain("light-dark(#000,#fff)");
  });

  test.each([
    ["#fbjs { all: inherit }"],
    [".a { ALL: INHERIT }"],
    [String.raw`.a { \61ll: inherit }`],
    [String.raw`.a { all: inh\65 rit }`],
    [".a { all: inherit !important }"],
  ])("removes `all` values that could inherit position from the page: %s", (source) => {
    const result = compile(source);
    expect(codes(result.warnings)).toEqual(["unsafe_value_removed"]);
    expect(result.compiled.light).toBe("@layer fb-survey{}");
  });

  test.each([[".a { all: var(--x) }"], [".a { all: env(x) }"]])(
    "`all` taken from a function is a syntax error, so nothing is compiled: %s",
    (source) => {
      expect(reject(source).errors[0].code).toBe("syntax_error");
    }
  );

  test("keeps `all` keywords that reset instead of inheriting", () => {
    const result = compile(
      ".a { all: revert } .b { ALL: Initial } .c { all: unset } .d { all: revert-layer }"
    );
    expect(result.warnings).toEqual([]);
    expect(result.compiled.light).toBe(
      "@layer fb-survey{#fbjs .a{all:revert!important}#fbjs .b{all:initial!important}#fbjs .c{all:unset!important}#fbjs .d{all:revert-layer!important}}"
    );
  });

  test.each([
    [[{ type: "token", value: { type: "ident", value: "inherit" } }], false],
    [[{ type: "var", value: { name: { ident: "--x" } } }], false],
    [[{ type: "env", value: { name: { type: "ua", value: "safe-area-inset-top" } } }], false],
    [[{ type: "token", value: { type: "ident", value: "REVERT" } }], true],
  ])("holds an unparsed `all` to one allowed keyword: %j → %s", (value, ok) => {
    const declaration = { property: "unparsed", value: { propertyId: { property: "all" }, value } };
    expect(checkDeclaration(declaration as Declaration, { blockExternalResources: true }).ok).toBe(ok);
  });

  test("a custom property may hold `fixed`, but position never reads a custom property", () => {
    const result = compile(
      ":root { --p: fixed } .a { position: var(--p) } .b { --p: fixed; position: absolute }"
    );
    expect(codes(result.warnings)).toEqual(["unsafe_value_removed"]);
    expect(result.compiled.light).toBe(
      "@layer fb-survey{#fbjs{--p:fixed!important}#fbjs .b{--p:fixed!important;position:absolute!important}}"
    );
  });

  test("makes every accepted declaration important, keeping explicit importance on top", () => {
    // Both become important; the one the creator marked important comes last, so it still wins.
    expect(lightRules(".a { color: red !important; color: blue }")).toBe("#fbjs .a{color:red!important}");
  });
});
