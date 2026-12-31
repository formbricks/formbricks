import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { checkRemovalOverrides, parseOverrideKey, reachablePackages } from "./check-removal-overrides.mjs";

// A parent whose runtime entry (exports) reaches `runtime-dep` through a relative import, and whose CLI (bin)
// is the only thing importing `cli-dep`.
let root: string;
const write = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "removal-overrides-"));
  const parent = join(root, "parent");
  write(
    join(parent, "package.json"),
    JSON.stringify({
      name: "parent",
      bin: { parent: "./dist/cli.mjs" },
      imports: { "#internal": "./dist/internal.mjs", "#dep": { node: "subpath-dep" } },
      exports: {
        import: { types: "./dist/index.d.mts", default: "./dist/index.mjs" },
        require: { default: "./dist/index.cjs" },
      },
    })
  );
  write(join(parent, "dist/index.mjs"), 'export { render } from "./render.mjs";\nimport "node:fs";\n');
  write(
    join(parent, "dist/render.mjs"),
    [
      'import { x } from "runtime-dep/sub";',
      'const bundled = __require("bundled-dep");',
      'const path = require.resolve("resolved-dep");',
      "const lazy = import(`template-dep`);",
      'import "#internal";',
      'import "#dep";',
      'const member = module.require("member-dep");',
      'const worker = new URL("./worker.mjs", import.meta.url);',
      "const banner = `\n,\n`;",
      "const note = `copied from `;",
      'import { swallowed } from "swallowed-dep";',
      "const end = `end`;",
      'const quoted = "copied from ";',
      'import { swallowedDouble } from "swallowed-double-dep";',
      'const quotedEnd = "end";',
      "const single = 'copied from ';",
      "import { swallowedSingle } from 'swallowed-single-dep';",
      "const singleEnd = 'end';",
      "export const render = x;",
    ].join("\n")
  );
  write(join(parent, "dist/internal.mjs"), 'import "internal-dep";\n');
  write(join(parent, "dist/worker.mjs"), 'import "worker-dep";\n');
  write(join(parent, "dist/index.cjs"), 'const s = require("@scope/runtime-cjs");\nmodule.exports = s;\n');
  write(join(parent, "dist/cli.mjs"), 'import "cli-dep";\nimport "./render.mjs";\n');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const packageDir = (name: string) => (name === "parent" ? join(root, "parent") : null);

const workspace = (overrides: string) => `packages:\n  - apps/*\noverrides:\n${overrides}`;

describe("parseOverrideKey", () => {
  test("splits parent, version selector and child", () => {
    expect(parseOverrideKey("react-email>socket.io")).toEqual({ parent: "react-email", child: "socket.io" });
    expect(parseOverrideKey("@scope/a@1>@b/c")).toEqual({ parent: "@scope/a", child: "@b/c" });
    expect(parseOverrideKey("sqlite3")).toEqual({ child: "sqlite3" });
  });
});

describe("reachablePackages", () => {
  test("follows the runtime entry, not the bin", () => {
    const names = reachablePackages(join(root, "parent"));
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual([
      "@scope/runtime-cjs",
      "bundled-dep",
      "internal-dep",
      "member-dep",
      "resolved-dep",
      "runtime-dep",
      "subpath-dep",
      "swallowed-dep",
      "swallowed-double-dep",
      "swallowed-single-dep",
      "template-dep",
      "worker-dep",
    ]);
  });
});

describe("checkRemovalOverrides", () => {
  test("passes a scoped removal of a CLI-only name with an upstream link", () => {
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "parent>cli-dep": "-"\n');
    expect(checkRemovalOverrides(text, packageDir)).toEqual([]);
  });

  test("fails when the runtime entry reaches the removed name", () => {
    const text = workspace(
      '  # upstream: https://github.com/o/r/issues/1\n  "parent>cli-dep": "-"\n  "parent>runtime-dep": "-"\n'
    );
    expect(checkRemovalOverrides(text, packageDir)).toEqual([
      "parent>runtime-dep: parent's runtime entry imports runtime-dep, so removing it breaks parent.",
    ]);
  });

  test("fails without an upstream link", () => {
    const text = workspace('  # CLI only\n  "parent>cli-dep": "-"\n');
    expect(checkRemovalOverrides(text, packageDir)).toEqual([
      'parent>cli-dep: its comment block needs an "# upstream: <url>" line linking the upstream GitHub issue or PR.',
    ]);
  });

  test("fails on an upstream link that isn't a GitHub issue or PR", () => {
    const text = workspace('  # upstream: https://github.com/o/r/issues/TODO\n  "parent>cli-dep": "-"\n');
    expect(checkRemovalOverrides(text, packageDir)).toHaveLength(1);
  });

  test("does not take the link of a removal block for another parent", () => {
    const text = workspace(
      '  # upstream: https://github.com/o/r/issues/1\n  "other>x": "-"\n  "parent>cli-dep": "-"\n'
    );
    expect(
      checkRemovalOverrides(text, (name: string) => (name === "other" ? null : packageDir(name)))
    ).toEqual([
      "other>x: other is not installed, so the override is dead. Remove it.",
      'parent>cli-dep: its comment block needs an "# upstream: <url>" line linking the upstream GitHub issue or PR.',
    ]);
  });

  test("fails on a parent with a wildcard export", () => {
    const wild = join(root, "wild");
    write(join(wild, "package.json"), JSON.stringify({ name: "wild", exports: { "./*": "./dist/*.mjs" } }));
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "wild>x": "-"\n');
    expect(checkRemovalOverrides(text, (name: string) => (name === "wild" ? wild : null))).toEqual([
      "wild>x: wild's runtime entry has a wildcard export (./dist/*.mjs) the check can't trace.",
    ]);
  });

  test("fails when an entry is missing from the installed package", () => {
    const moved = join(root, "moved");
    write(join(moved, "package.json"), JSON.stringify({ name: "moved", exports: "./dist/index.mjs" }));
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "moved>x": "-"\n');
    expect(checkRemovalOverrides(text, (name: string) => (name === "moved" ? moved : null))).toEqual([
      "moved>x: moved's runtime entry has an entry (./dist/index.mjs) missing from the installed package.",
    ]);
  });

  test("fails on a relative import it can't resolve", () => {
    const broken = join(root, "broken");
    write(join(broken, "package.json"), JSON.stringify({ name: "broken", exports: "./dist/index.mjs" }));
    write(join(broken, "dist/index.mjs"), 'import "./lib";\n');
    write(join(broken, "dist/lib/package.json"), JSON.stringify({ main: "main.mjs" }));
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "broken>x": "-"\n');
    expect(checkRemovalOverrides(text, (name: string) => (name === "broken" ? broken : null))).toEqual([
      "broken>x: broken's runtime entry has a relative import (./lib in dist/index.mjs) the check can't resolve.",
    ]);
  });

  test("traces index.js beside a module entry, as require() loads it", () => {
    const dual = join(root, "dual");
    write(join(dual, "package.json"), JSON.stringify({ name: "dual", module: "./esm.mjs" }));
    write(join(dual, "esm.mjs"), 'import "esm-dep";\n');
    write(join(dual, "index.js"), 'require("hidden-dep");\n');
    expect([...reachablePackages(dual)].sort((a, b) => a.localeCompare(b))).toEqual([
      "esm-dep",
      "hidden-dep",
    ]);
  });

  test("fails on a subpath import it can't map", () => {
    const wild = join(root, "wild-imports");
    write(
      join(wild, "package.json"),
      JSON.stringify({ name: "wild-imports", exports: "./index.mjs", imports: { "#int/*": "./int/*.mjs" } })
    );
    write(join(wild, "index.mjs"), 'import "#int/x";\n');
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "wild-imports>x": "-"\n');
    expect(checkRemovalOverrides(text, (name: string) => (name === "wild-imports" ? wild : null))).toEqual([
      "wild-imports>x: wild-imports's runtime entry has a subpath import (#int/x) the check can't map through \"imports\".",
    ]);
  });

  test("traces a package with only a module entry", () => {
    const esm = join(root, "esm");
    write(join(esm, "package.json"), JSON.stringify({ name: "esm", module: "./esm.mjs" }));
    write(join(esm, "esm.mjs"), 'import "esm-dep";\n');
    expect([...reachablePackages(esm)]).toEqual(["esm-dep"]);
  });

  test("fails when no code entry is left to trace", () => {
    const data = join(root, "data");
    write(join(data, "package.json"), JSON.stringify({ name: "data", exports: "./data.json" }));
    write(join(data, "data.json"), "{}");
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "data>x": "-"\n');
    expect(checkRemovalOverrides(text, (name: string) => (name === "data" ? data : null))).toEqual([
      "data>x: data's runtime entry has no code entry the check can trace.",
    ]);
  });

  test("does not take another block's upstream link", () => {
    const text = workspace(
      '  # upstream: https://github.com/o/r/issues/1\n  "parent>cli-dep": "-"\n  effect: 3.22.1\n  "parent>other": "-"\n'
    );
    expect(checkRemovalOverrides(text, packageDir)).toEqual([
      'parent>other: its comment block needs an "# upstream: <url>" line linking the upstream GitHub issue or PR.',
    ]);
  });

  test("fails on an unscoped removal unless exempted by name", () => {
    const text = workspace('  left-pad: "-"\n  sqlite3: "-"\n  better-sqlite3: "-"\n');
    expect(checkRemovalOverrides(text, packageDir)).toEqual([
      'left-pad: an unscoped removal drops left-pad for every consumer. Scope it to the parent that doesn\'t load it ("parent>left-pad").',
    ]);
  });

  test("fails when the parent is no longer installed", () => {
    const text = workspace('  # upstream: https://github.com/o/r/issues/1\n  "gone>cli-dep": "-"\n');
    expect(checkRemovalOverrides(text, packageDir)).toEqual([
      "gone>cli-dep: gone is not installed, so the override is dead. Remove it.",
    ]);
  });

  test("ignores version overrides", () => {
    expect(checkRemovalOverrides(workspace("  effect: 3.22.1\n"), packageDir)).toEqual([]);
  });
});
