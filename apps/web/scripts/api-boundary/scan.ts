import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isFixtureDir } from "@formbricks/config-oxlint/fixture-dirs";

/**
 * Static scans behind the API boundary guard (`api-boundary.test.ts`) and the internal route inventory
 * (`internal-route-inventory.ts`). Plain file reads, no module loading: route modules pull in `server-only`
 * and the whole app, and none of that is needed to answer "where does this route live and how does it
 * authenticate".
 */

/** `apps/web`, resolved from this file rather than the working directory. */
export const WEB_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REPO_ROOT = resolve(WEB_ROOT, "../..");
const OPENAPI_BUNDLE = join(REPO_ROOT, "docs/api-v3-reference/openapi.yml");

const SOURCE_EXTENSIONS = [".ts", ".tsx"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", "playwright", "coverage", "dist"]);
/**
 * Lint regression tests write throwaway `oxlint-fixtures-*` directories into apps/web and delete them while
 * this scan may be running: walking into one reads paths that vanish mid-scan, and its snippets are not app
 * code anyway (ENG-7802).
 */
const isSkippedDirectory = (name: string) => SKIPPED_DIRECTORIES.has(name) || isFixtureDir(name);

const toPosix = (path: string) => path.split(sep).join("/");

const walk = (directory: string, files: string[] = []): string[] => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!isSkippedDirectory(entry.name)) walk(join(directory, entry.name), files);
    } else if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      files.push(join(directory, entry.name));
    }
  }
  return files;
};

const isTestFile = (file: string) => /\.(test|spec)\.tsx?$/.test(file) || file.includes("/__mocks__/");

/** Every non-test source file under `apps/web`, as paths relative to it. */
const listSourceFiles = (): string[] =>
  walk(WEB_ROOT)
    .map((file) => toPosix(relative(WEB_ROOT, file)))
    .filter((file) => !isTestFile(file));

const read = (file: string) => readFileSync(join(WEB_ROOT, file), "utf8");

// --- Routes -------------------------------------------------------------------------------------------

const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export type THttpMethod = (typeof HTTP_METHODS)[number];

/** One exported method handler. */
export type TRouteHandler = {
  method: THttpMethod;
  /** Whether the export is `withV3ApiWrapper({ … })` itself, rather than a function or a re-export. */
  usesWrapper: boolean;
  /** The `auth` mode passed to that wrapper (its default, "both", when none is), or `custom`. */
  authMode: string;
};

export type TRouteFile = {
  /** Relative to `apps/web`, e.g. `app/api/internal/api-keys/route.ts`. */
  file: string;
  /** The URL it serves: route groups dropped, dynamic segments as `{name}` (`{...path}` for catch-alls). */
  path: string;
  methods: THttpMethod[];
  handlers: TRouteHandler[];
  /** Every handler's auth mode, deduplicated and sorted, for the inventory. */
  authModes: string[];
  /** Whether every handler goes through `withV3ApiWrapper`. */
  usesWrapper: boolean;
};

const toUrlPath = (file: string): string =>
  "/" +
  file
    .replace(/^app\//, "")
    .replace(/\/route\.tsx?$/, "")
    .split("/")
    .filter((segment) => !/^\(.+\)$/.test(segment))
    .map((segment) =>
      segment.replace(
        /^\[\[?(\.\.\.)?([^\]]+)\]?\]$/,
        (_m, rest: string | undefined, name: string) => `{${rest ?? ""}${name}}`
      )
    )
    .join("/");

/**
 * The source parsed as TypeScript: as TSX unless the file is `.ts`, so JSX text is text. The parser, not a
 * hand-written tokenizer, tells a regular expression from a division, a directive from a string and code
 * from a comment, so nothing quoted, commented out or written as a regex is read as code.
 */
const parse = (source: string, fileName: string): ts.SourceFile =>
  ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    false,
    fileName.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX
  );

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);

const isExported = (statement: ts.Statement): boolean => hasModifier(statement, ts.SyntaxKind.ExportKeyword);

/** The directives a module or a function body opens with: its leading string-literal statements. */
const directivesOf = (statements: ts.NodeArray<ts.Statement>): ts.StringLiteral[] => {
  const directives: ts.StringLiteral[] = [];
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    directives.push(statement.expression);
  }
  return directives;
};

const hasDirective = (statements: ts.NodeArray<ts.Statement>, directive: string): boolean =>
  directivesOf(statements).some((literal) => literal.text === directive);

/** The names `export { a, b as c }` makes public, by the name each is exported under. */
const listedExportNames = (statement: ts.ExportDeclaration): string[] => {
  const clause = statement.exportClause;
  if (!clause || !ts.isNamedExports(clause)) return [];
  return clause.elements.map((element) => element.name.text);
};

const isHttpMethod = (name: string): name is THttpMethod =>
  (HTTP_METHODS as readonly string[]).includes(name);

/** A literal property name's text: `auth`, `"auth"` and `'auth'` alike. */
const propertyNameText = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? name.text : undefined;

/**
 * The auth mode of `withV3ApiWrapper({ … })` called directly: its `auth` string, or the wrapper's default,
 * "both", when it names none. `unknown` when the options or the mode aren't written out literally, so the
 * internal-route check fails rather than guesses. `null` when the value isn't that call.
 */
const wrapperAuthMode = (initializer: ts.Expression | undefined): string | null => {
  if (!initializer || !ts.isCallExpression(initializer)) return null;
  const callee = initializer.expression;
  if (!ts.isIdentifier(callee) || callee.text !== "withV3ApiWrapper") return null;
  const [options] = initializer.arguments;
  if (!options || !ts.isObjectLiteralExpression(options)) return "unknown";
  // A spread or a computed key could set `auth` without naming it.
  if (
    options.properties.some(
      (property) => property.name === undefined || ts.isComputedPropertyName(property.name)
    )
  ) {
    return "unknown";
  }
  const auth = options.properties.find(
    (property) => property.name && propertyNameText(property.name) === "auth"
  );
  if (!auth) return "both";
  return ts.isPropertyAssignment(auth) && ts.isStringLiteralLike(auth.initializer)
    ? auth.initializer.text
    : "unknown";
};

const CUSTOM = { usesWrapper: false, authMode: "custom" } as const;

/** The handlers one top-level statement exports, by name. A re-export (`export { GET }`) is opaque: custom. */
const handlersOf = (statement: ts.Statement): [string, Omit<TRouteHandler, "method">][] => {
  if (ts.isExportDeclaration(statement)) return listedExportNames(statement).map((name) => [name, CUSTOM]);
  if (!isExported(statement)) return [];
  if (ts.isFunctionDeclaration(statement) && statement.name) return [[statement.name.text, CUSTOM]];
  if (!ts.isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.flatMap((declaration) => {
    if (!ts.isIdentifier(declaration.name)) return [];
    const authMode = wrapperAuthMode(declaration.initializer);
    return [[declaration.name.text, authMode === null ? CUSTOM : { usesWrapper: true, authMode }]];
  });
};

/** A route's method handlers, in `HTTP_METHODS` order. */
export const readHandlers = (source: string, fileName = "route.ts"): TRouteHandler[] => {
  const handlers = new Map<THttpMethod, TRouteHandler>();
  for (const statement of parse(source, fileName).statements) {
    for (const [name, handler] of handlersOf(statement)) {
      if (isHttpMethod(name)) handlers.set(name, { method: name, ...handler });
    }
  }
  return HTTP_METHODS.flatMap((method) => handlers.get(method) ?? []);
};

const byText = (a: string, b: string) => a.localeCompare(b);

/**
 * Every `route.ts` served under `/api`, by the URL it answers on: a route group anywhere above it (say
 * `app/(g)/api/internal/x`) serves the same path as `app/api/internal/x`, so the file prefix would miss it.
 */
export const listRouteFiles = (): TRouteFile[] =>
  listSourceFiles()
    .filter((file) => /\/route\.tsx?$/.test(file) && toUrlPath(file).startsWith("/api/"))
    .map((file) => {
      const handlers = readHandlers(read(file), file);
      return {
        file,
        path: toUrlPath(file),
        methods: handlers.map((handler) => handler.method),
        handlers,
        authModes: [...new Set(handlers.map((handler) => handler.authMode))].toSorted(byText),
        usesWrapper: handlers.length > 0 && handlers.every((handler) => handler.usesWrapper),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));

/** The paths published in the public v3 OpenAPI bundle, with `{param}` names normalized away. */
export const readPublicBundlePaths = (): Set<string> => {
  const bundle = readFileSync(OPENAPI_BUNDLE, "utf8");
  // A path is a key indented by exactly two spaces under `paths:` — `  /api/v3/...:`.
  const paths = bundle
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.startsWith("  /") && !line.startsWith("   ") && line.endsWith(":"))
    .map((line) => line.slice(2, -1))
    .filter((path) => !/[\s:]/.test(path));
  return new Set(paths.map(normalizePathParams));
};

/** `/a/{x}/b` and `/a/{y}/b` are the same route: compare paths with parameter names erased. */
export const normalizePathParams = (path: string) =>
  path
    .split("/")
    .map((segment) => (segment.startsWith("{") && segment.endsWith("}") ? "{}" : segment))
    .join("/");

// --- Server actions ------------------------------------------------------------------------------------

export type TServerActionCensus = {
  /** `file → action names`, for every module that defines one; an inline action is named by its line. */
  actionsByFile: Map<string, string[]>;
  total: number;
};

const bindingNames = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : bindingNames(element.name)));

/** What a top-level statement of a `"use server"` module exports at runtime: each is a server action. */
const exportedValueNames = (statement: ts.Statement): string[] => {
  if (ts.isExportAssignment(statement)) return ["default"];
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return [];
    if (!statement.exportClause) return ["*"];
    if (ts.isNamespaceExport(statement.exportClause)) return [statement.exportClause.name.text];
    return statement.exportClause.elements
      .filter((element) => !element.isTypeOnly)
      .map((element) => element.name.text);
  }
  if (!isExported(statement)) return [];
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return [statement.name?.text ?? "default"];
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) => bindingNames(declaration.name));
  }
  return [];
};

/** The body of a function that has one as a block: where an inline `"use server"` directive can sit. */
const blockBodyOf = (node: ts.Node): ts.Block | undefined => {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  ) {
    return node.body && ts.isBlock(node.body) ? node.body : undefined;
  }
  return undefined;
};

/** Functions marked `"use server"` in their own body, anywhere in the module, named by the directive's line. */
const inlineActions = (sourceFile: ts.SourceFile): string[] => {
  const actions: string[] = [];
  const visit = (node: ts.Node): void => {
    const body = blockBodyOf(node);
    const directive = body && directivesOf(body.statements).find((literal) => literal.text === "use server");
    if (directive) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(directive.getStart(sourceFile));
      actions.push(`inline action at line ${line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return actions;
};

/** The server actions a module defines: every export of a `"use server"` module, inline ones anywhere. */
export const readServerActions = (source: string, fileName = "module.tsx"): string[] => {
  const sourceFile = parse(source, fileName);
  if (hasDirective(sourceFile.statements, "use server")) {
    return sourceFile.statements.flatMap(exportedValueNames);
  }
  return inlineActions(sourceFile);
};

/**
 * Every server action: the exports of `"use server"` modules, and functions marked `"use server"` inline
 * (in a server component, say). Only files that contain the text are parsed.
 */
export const countServerActions = (): TServerActionCensus => {
  const actionsByFile = new Map<string, string[]>();
  for (const file of listSourceFiles()) {
    const source = read(file);
    if (!source.includes("use server")) continue;
    const names = readServerActions(source, file);
    if (names.length > 0) actionsByFile.set(file, names);
  }
  const total = [...actionsByFile.values()].reduce((sum, names) => sum + names.length, 0);
  return { actionsByFile, total };
};

/** The modules a file imports or re-exports from, by specifier. */
const moduleSpecifiers = (sourceFile: ts.SourceFile): string[] =>
  sourceFile.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier &&
    ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : []
  );

/**
 * Client modules (`"use client"`) that import a server action module. A client module is the frontend; an
 * import of an action module is the frontend calling server code directly instead of going through the API.
 */
export const listClientActionImporters = (): string[] => {
  const actionModules = new Set(countServerActions().actionsByFile.keys());
  if (actionModules.size === 0) return [];
  const importers: string[] = [];
  for (const file of listSourceFiles()) {
    const source = read(file);
    if (!source.includes("use client")) continue;
    const sourceFile = parse(source, file);
    if (!hasDirective(sourceFile.statements, "use client")) continue;
    if (
      moduleSpecifiers(sourceFile).some((specifier) => resolvesToActionModule(file, specifier, actionModules))
    ) {
      importers.push(file);
    }
  }
  return importers.toSorted(byText);
};

const resolvesToActionModule = (fromFile: string, specifier: string, actionModules: Set<string>) => {
  let base: string;
  if (specifier.startsWith("@/")) base = specifier.slice(2);
  else if (specifier.startsWith(".")) base = toPosix(join(fromFile, "..", specifier));
  else return false;
  return SOURCE_EXTENSIONS.some(
    (extension) => actionModules.has(base + extension) || actionModules.has(`${base}/index${extension}`)
  );
};
