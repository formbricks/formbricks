import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { INVENTORY_FILE, renderInventory } from "./internal-route-inventory";
import {
  countServerActions,
  listClientActionImporters,
  listRouteFiles,
  normalizePathParams,
  readHandlers,
  readPublicBundlePaths,
  readServerActions,
  stripComments,
} from "./scan";

/**
 * The API boundary guard (ENG-1668, ENG-3984). The dashboard talks to the backend over HTTP: public routes
 * under `/api/v3` (documented, API-key capable), internal ones under `/api/internal` (session or pre-login
 * only, never documented). These checks keep new code on that side of the line. The last server actions
 * moved onto internal routes with the 2FA settings (ENG-1825), so none may come back.
 */

/** Server actions, inline ones included. None are left; keep it at 0. */
const SERVER_ACTION_BASELINE = 0;

/** Client modules that call a server action directly. None are left; keep it at 0. */
const CLIENT_ACTION_IMPORTER_BASELINE = 0;

const INTERNAL_AUTH_MODES = new Set(["session", "none"]);

describe("internal routes", () => {
  // By the URL a route answers on, not its file: a route group (`app/api/(x)/internal/…`) serves the same
  // `/api/internal/…` path from a file the prefix would miss.
  const internalRoutes = listRouteFiles().filter(
    (route) => route.path === "/api/internal" || route.path.startsWith("/api/internal/")
  );

  test("is not empty, so the checks below are checking something", () => {
    expect(internalRoutes.length).toBeGreaterThan(0);
  });

  test.each(internalRoutes.map((route) => [route.path, route] as const))(
    "%s: every method goes through withV3ApiWrapper and never accepts an API key",
    (_path, route) => {
      expect(route.handlers.length, `${route.file} exports no method handler`).toBeGreaterThan(0);
      for (const { method, usesWrapper, authMode } of route.handlers) {
        expect(usesWrapper, `${route.file} ${method} must be withV3ApiWrapper({ … })`).toBe(true);
        // The default mode is "both", so a handler that omits `auth` would accept API keys.
        expect(INTERNAL_AUTH_MODES.has(authMode), `${route.file} ${method} uses auth "${authMode}"`).toBe(
          true
        );
      }
    }
  );

  test("none of them is published in the public v3 OpenAPI bundle", () => {
    const publicPaths = readPublicBundlePaths();
    // An unparsed bundle would make the check below pass on nothing.
    expect(publicPaths.size).toBeGreaterThan(0);
    const published = internalRoutes.filter((route) => publicPaths.has(normalizePathParams(route.path)));
    expect(published.map((route) => route.path)).toEqual([]);
  });
});

describe("the route scan", () => {
  const route = (source: string) => readHandlers(source);

  test("reads each method's own wrapper and auth mode", () => {
    expect(
      route(`export const GET = withV3ApiWrapper({ auth: "session", handler });
export const POST = withV3ApiWrapper({ handler });`)
    ).toEqual([
      { method: "GET", usesWrapper: true, authMode: "session" },
      { method: "POST", usesWrapper: true, authMode: "both" },
    ]);
  });

  test("does not let one wrapped method vouch for a raw one beside it", () => {
    expect(
      route(`export const GET = withV3ApiWrapper({ auth: "session", handler });
export async function DELETE() { return new Response(null); }`)
    ).toContainEqual({ method: "DELETE", usesWrapper: false, authMode: "custom" });
  });

  test("ignores a wrapper or an auth mode that only appears in a comment", () => {
    expect(
      route(`// export const GET = withV3ApiWrapper({ auth: "session" })
/* auth: "session" */
export const GET = withV3ApiWrapper({ handler });`)
    ).toEqual([{ method: "GET", usesWrapper: true, authMode: "both" }]);
  });

  test("treats a re-exported handler as unverified", () => {
    expect(route(`const handler = () => new Response();\nexport { handler as POST };`)).toEqual([
      { method: "POST", usesWrapper: false, authMode: "custom" },
    ]);
  });

  test("strips comments without touching strings or line numbers", () => {
    const source = `const url = "https://example.com"; // trailing\n/* a\nb */ const x = '/*';`;
    const stripped = stripComments(source);
    expect(stripped).toContain(`"https://example.com"`);
    expect(stripped).toContain(`'/*'`);
    expect(stripped).not.toContain("trailing");
    expect(stripped.split("\n")).toHaveLength(source.split("\n").length);
  });
});

describe("the server action scan", () => {
  test('counts every export of a "use server" module, whatever builds it', () => {
    const source = `"use server";
// export const commented = async () => {};
export const viaClient = authenticatedActionClient.action(async () => {});
export const arrow = async () => {};
export async function declared() {}
export default async function fallback() {}
export { listed, original as renamed };`;
    expect(readServerActions(source)).toEqual([
      "viaClient",
      "arrow",
      "declared",
      "fallback",
      "listed",
      "renamed",
    ]);
  });

  test("counts anonymous default exports, and sees the directive under a header comment", () => {
    expect(readServerActions(`"use server";\nexport default async () => {};`)).toEqual(["default"]);
    expect(readServerActions(`"use server";\nexport default async function () {}`)).toEqual(["default"]);
    expect(
      readServerActions(`/**\n * Header.\n */\n"use server";\nexport const save = async () => {};`)
    ).toEqual(["save"]);
  });

  test("counts exports that are indented", () => {
    expect(
      readServerActions(
        `"use server";\n  export async function save() {}\n\texport default async () => {};\n  export { listed as renamed };`
      )
    ).toEqual(["save", "default", "renamed"]);
  });

  test("counts actions whose names start with $", () => {
    expect(readServerActions(`"use server";\nexport const $save = async () => {};`)).toEqual(["$save"]);
    expect(readServerActions(`"use server";\nexport default async function $go() {}`)).toEqual(["$go"]);
  });

  test("a regular expression holding /* or // doesn't hide the exports after it", () => {
    const source = `"use server";
const punctuation = /[/*]/;
const slashes = /\\/\\//g;
export async function save(value: string) {
  return punctuation.test(value) || slashes.test(value);
}`;
    expect(readServerActions(source)).toEqual(["save"]);
  });

  test("a comment between an operator and a regular expression doesn't hide it", () => {
    expect(
      readServerActions(`"use server";\nconst p = /* c */ /[/*]/;\nexport async function save() {}`)
    ).toEqual(["save"]);
    expect(
      readServerActions(`"use server";\nconst p = // c\n  /[/*]/;\nexport async function save() {}`)
    ).toEqual(["save"]);
  });

  test.each([
    ["a JSX closing tag", `<b>x</b> {/* note */}`, `<b>x</b> { }`],
    ["a non-null assertion", `total! / 2 // c`, `total! / 2  `],
    ["a postfix increment", `i++ / 2 // c`, `i++ / 2  `],
    ["a postfix decrement", `i-- / 2 // c`, `i-- / 2  `],
    ["a property named like a keyword", `a.in / 2 // c`, `a.in / 2  `],
  ])("%s is not a regular expression: the comment after it is still stripped", (_name, source, stripped) => {
    expect(stripComments(source)).toBe(stripped);
  });

  test("a regular expression after a keyword or a negation is read as one", () => {
    expect(stripComments(`return /[/*]/.test(x); // c`)).toBe(`return /[/*]/.test(x);  `);
    expect(stripComments(`if (!/[/*]/.test(x)) {} // c`)).toBe(`if (!/[/*]/.test(x)) {}  `);
    expect(stripComments(`return!/[/*]/.test(x); // c`)).toBe(`return!/[/*]/.test(x);  `);
  });

  test("a division is not a regular expression: a comment after it is still stripped", () => {
    expect(stripComments(`const half = total / 2; // /* not a comment opener\nexport const x = 1;`)).toBe(
      `const half = total / 2;  \nexport const x = 1;`
    );
  });

  test("`of` is a keyword only after a for-of binding; as a name it divides", () => {
    expect(
      readServerActions(
        `"use server";\nconst of = 8;\nconst half = of / 2; const punctuation = /[/*]/; export async function save() {}`
      )
    ).toEqual(["save"]);
    expect(stripComments(`for (const x of /[/*]/.exec(s)) {} // c`)).toBe(
      `for (const x of /[/*]/.exec(s)) {}  `
    );
    expect(stripComments(`for (const [a] of /[/*]/.exec(s)) {} // c`)).toBe(
      `for (const [a] of /[/*]/.exec(s)) {}  `
    );
  });

  test("counts exports that follow another statement on the same line", () => {
    expect(readServerActions(`"use server"; export const save = async () => {};`)).toEqual(["save"]);
    expect(
      readServerActions(
        `"use server";\nconst a = 1; export default async () => {};\nfunction b() {} export { b as renamed };`
      )
    ).toEqual(["default", "renamed"]);
  });

  test("counts inline actions in other modules, and nothing else", () => {
    const source = `export const helper = () => 1;
export async function Page() {
  async function save() {
    "use server";
  }
}`;
    expect(readServerActions(source)).toEqual(["inline action at line 4"]);
  });

  test("counts an inline action whose directive shares a line with the function's opening brace", () => {
    expect(
      readServerActions(`export async function Page() { async function save() { "use server"; } }`)
    ).toEqual(["inline action at line 1"]);
    expect(readServerActions(`const save = async () => {'use server'\n  return 1;\n};`)).toEqual([
      "inline action at line 1",
    ]);
  });

  test("counts an inline action whose directive follows another directive", () => {
    expect(readServerActions(`async function save() {\n  "use no memo";\n  "use server";\n}`)).toEqual([
      "inline action at line 3",
    ]);
  });

  test("doesn't count an inline action quoted inside a string or a template", () => {
    expect(readServerActions(`const example = 'async function save() { "use server"; }';`)).toEqual([]);
    expect(
      readServerActions('const doc = `\nasync function save() {\n  "use server";\n}\n`;\nexport const x = 1;')
    ).toEqual([]);
  });

  test("counts an inline action inside a template's interpolation, and none in the template's text", () => {
    expect(readServerActions('const value = `${async () => {\n  "use server";\n  return 1;\n}}`;')).toEqual([
      "inline action at line 2",
    ]);
    expect(
      readServerActions(
        'const value = `a ${`b ${{ c: 1 }.c}`} "use server" ${x}`;\nasync function save() {\n  "use server";\n}'
      )
    ).toEqual(["inline action at line 3"]);
  });

  test("keeps a template's text, interpolations and the code after it intact when stripping comments", () => {
    const source = "const a = `x ${b /* c */ ? `y` : '}'} // z`; // c\nconst d = e / 2;";
    expect(stripComments(source)).toBe("const a = `x ${b   ? `y` : '}'} // z`;  \nconst d = e / 2;");
  });

  test('doesn\'t count an export quoted inside a template in a "use server" module', () => {
    expect(
      readServerActions(
        '"use server";\nconst sample = `\nexport const sample = 1;\nexport { a as b };\n`;\nexport async function save() {}'
      )
    ).toEqual(["save"]);
  });

  test("an apostrophe in JSX text doesn't hide an inline action on a later line", () => {
    expect(
      readServerActions(`<p>Don't</p>;\nasync function save() {\n  "use server";\n}\n<p>It's</p>`)
    ).toEqual(["inline action at line 3"]);
  });

  test("still reads a directive after another directive, and the line it sits on", () => {
    expect(
      readServerActions(`const doc = "a\\nb";\nasync function save() {\n  'use no memo';\n  "use server";\n}`)
    ).toEqual(["inline action at line 4"]);
  });

  test("doesn't count a \"use server\" string that isn't a directive", () => {
    expect(readServerActions(`const flags = { "use server": true };\nconst label = "use server";`)).toEqual(
      []
    );
  });
});

describe("server action ratchet", () => {
  test("no new server actions: new UI data flows go through the internal API", () => {
    const { total, actionsByFile } = countServerActions();
    expect(
      total,
      `Found ${total} server actions, more than the baseline of ${SERVER_ACTION_BASELINE}. New UI ` +
        "data flows go through an /api/internal route consumed with TanStack Query (see CODING_STANDARDS.md, " +
        `"API Design"). Files: ${[...actionsByFile.keys()].join(", ")}`
    ).toBeLessThanOrEqual(SERVER_ACTION_BASELINE);
  });

  test("no new client modules calling server actions directly", () => {
    const importers = listClientActionImporters();
    expect(
      importers.length,
      `Found ${importers.length} client modules importing a server action module, more than the baseline ` +
        `of ${CLIENT_ACTION_IMPORTER_BASELINE}. Call the backend through its API client instead: ` +
        importers.join(", ")
    ).toBeLessThanOrEqual(CLIENT_ACTION_IMPORTER_BASELINE);
  });
});

describe("internal route inventory", () => {
  test("app/api/INTERNAL_ROUTES.md is up to date (regenerate with `pnpm api:internal:inventory`)", () => {
    expect(readFileSync(INVENTORY_FILE, "utf8")).toBe(renderInventory());
  });
});
