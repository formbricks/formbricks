import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

/**
 * auth.ts must not sit on a static import cycle. Every module it imports is initialised before it, and auth.ts
 * reads their exports at once (its options object). A module on a cycle back to auth.ts can be loaded before
 * it, and then auth.ts reads that module's exports before they exist: a production build answered 500 on every
 * /api/auth request (`Cannot access '_' before initialization`) when the account-deletion module statically
 * imported the mailer, which reaches auth.ts through the i18n locale lookup. The dev server and vitest's mocks
 * don't show that, so walk the real graph: static imports, resolved the way the build resolves them (this
 * workspace's tsconfig paths), skipping packages and `await import()`.
 */
const WEB = path.resolve(__dirname, "../../..");
const AUTH = path.join(WEB, "modules/auth/lib/auth.ts");

const config = ts.parseJsonConfigFileContent(
  ts.readConfigFile(path.join(WEB, "tsconfig.json"), ts.sys.readFile).config,
  ts.sys,
  WEB
);

/** Each file's resolved static imports, parsed once: the walk visits a few hundred files per dependency. */
const importsByFile = new Map<string, string[]>();

const staticImportsOf = (file: string): string[] => {
  const cached = importsByFile.get(file);
  if (cached) return cached;
  const imports = parseStaticImports(file);
  importsByFile.set(file, imports);
  return imports;
};

const parseStaticImports = (file: string): string[] => {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const specifiers = source.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier &&
    ts.isStringLiteral(statement.moduleSpecifier) &&
    !(ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) &&
    !(ts.isExportDeclaration(statement) && statement.isTypeOnly)
      ? [statement.moduleSpecifier.text]
      : []
  );
  return specifiers.flatMap((specifier) => {
    const resolved = ts.resolveModuleName(specifier, file, config.options, ts.sys).resolvedModule;
    if (!resolved || resolved.isExternalLibraryImport || resolved.resolvedFileName.endsWith(".d.ts"))
      return [];
    return [path.resolve(resolved.resolvedFileName)];
  });
};

/** The static import path from `from` back to `target`, or null. */
const pathBetween = (from: string, target: string): string[] | null => {
  const previous = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of staticImportsOf(current)) {
      if (next === target) {
        const chain = [next, current];
        let step = previous.get(current) ?? null;
        while (step) {
          chain.push(step);
          step = previous.get(step) ?? null;
        }
        return chain.reverse().map((file) => path.relative(WEB, file));
      }
      if (!previous.has(next)) {
        previous.set(next, current);
        queue.push(next);
      }
    }
  }
  return null;
};

describe("auth.ts import graph", () => {
  // Parses a few hundred source files: well under a second locally, but CI's coverage-instrumented runners
  // are several times slower than the default 5 s budget allows.
  test("no module auth.ts imports leads back to auth.ts", { timeout: 60_000 }, () => {
    const cycles = staticImportsOf(AUTH)
      .map((dependency) => pathBetween(dependency, AUTH))
      .filter((chain): chain is string[] => chain !== null);

    expect(cycles).toEqual([]);
  });
});
