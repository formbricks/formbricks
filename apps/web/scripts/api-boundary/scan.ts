import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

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

const toPosix = (path: string) => path.split(sep).join("/");

const walk = (directory: string, files: string[] = []): string[] => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(join(directory, entry.name), files);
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

/** The names an `export { … }` list makes public: `GET`, and `handler as GET` → `GET`. */
const readReexportedNames = (source: string): Set<string> => {
  const names = new Set<string>();
  for (const match of source.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const entry of match[1].split(",")) {
      // The exported name is the last word: `GET` itself, or the alias in `handler as GET`.
      const name = entry.trim().split(/\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
};

/** Keywords after which a `/` starts a regular expression rather than dividing. */
const REGEX_AFTER_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "yield",
  "await",
]);
/** How much of the output the regex look-back reads: more than the longest keyword plus what precedes it. */
const LOOK_BACK = 32;
/** The end of a value: what a postfix `!`, `++` or `--` follows. */
const VALUE_END = /[\w$)\]]/;

/**
 * Whether a `/` (not `//` or `/*`) after `before` opens a regular-expression literal: it does at the start
 * of an expression, so after an operator, an opening bracket, a separator or one of the keywords above, and
 * never after a value (`a / b`, `f() / 2`, `x! / 2`, `i++ / 2`, `a.in / 2`). `before` is the source up to
 * the `/` with its comments already blanked, so a comment between the two (`= /* c *\/ /[/*]/`) is skipped
 * like whitespace. Only its last few characters are read.
 */
const opensRegex = (before: string): boolean => {
  let j = before.length - 1;
  while (j >= 0 && /\s/.test(before[j])) j--;
  if (j < 0) return true;
  const char = before[j];
  if (endsWithPostfix(before, j)) return false;
  if ("([{,;:=!&|?+-*%<>^~".includes(char)) return true;
  return /[\w$]/.test(char) && keywordEndsAt(before, j);
};

/** Whether the word ending at `j` is one of the keywords above, and not a property (`a.in`). */
const keywordEndsAt = (before: string, j: number): boolean => {
  let start = j;
  while (start > 0 && /[\w$]/.test(before[start - 1])) start--;
  const word = before.slice(start, j + 1);
  if (!REGEX_AFTER_KEYWORDS.has(word) || before[start - 1] === ".") return false;
  return word !== "of" || bindsForOf(before, start);
};

/**
 * `of` is a keyword only after a for-of binding (`x`, `[a, b]`, `{ a }`); anywhere else it is a name like any
 * other, so `of / 2` divides.
 */
const bindsForOf = (before: string, start: number): boolean => {
  let j = start - 1;
  while (j >= 0 && /\s/.test(before[j])) j--;
  if (j < 0) return false;
  if (before[j] === "]" || before[j] === "}") return true;
  if (!/[\w$]/.test(before[j])) return false;
  let wordStart = j;
  while (wordStart > 0 && /[\w$]/.test(before[wordStart - 1])) wordStart--;
  return !REGEX_AFTER_KEYWORDS.has(before.slice(wordStart, j + 1));
};

/**
 * Whether the operator at `j` is postfix, ending a value: TypeScript's non-null `x!`, or `i++` / `i--`.
 * `return!/re/` is a negation: a keyword is not a value.
 */
const endsWithPostfix = (before: string, j: number): boolean => {
  const char = before[j];
  if (char === "!") return VALUE_END.test(before[j - 1] ?? "") && !keywordEndsAt(before, j - 1);
  return (char === "+" || char === "-") && before[j - 1] === char && VALUE_END.test(before[j - 2] ?? "");
};

/** Where the regular-expression literal opening at `i` ends, flags included, or `null` if it doesn't close. */
const regexEnd = (source: string, i: number): number | null => {
  let inClass = false;
  let j = i + 1;
  while (j < source.length) {
    const char = source[j];
    if (char === "\n") return null;
    if (char === "\\") {
      j += 2;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) break;
    j++;
  }
  if (j >= source.length) return null;
  j++;
  while (j < source.length && /[a-z]/i.test(source[j])) j++;
  return j;
};

const isComment = (token: string): boolean => token.startsWith("//") || token.startsWith("/*");

/** Where the comment or regular expression opening with the `/` at `i` ends, or `null` for neither. */
const slashTokenEnd = (source: string, i: number, before: string): number | null => {
  const next = source[i + 1];
  if (next === "/") {
    const newline = source.indexOf("\n", i);
    return newline === -1 ? source.length : newline;
  }
  if (next === "*") {
    const close = source.indexOf("*/", i + 2);
    return close === -1 ? source.length : close + 2;
  }
  // `</div>` closes a JSX element; `<` would otherwise read as an operator.
  if (before.endsWith("<") && /[A-Za-z>]/.test(next ?? "")) return null;
  return opensRegex(before) ? regexEnd(source, i) : null;
};

/**
 * Where the comment, quote string or regular expression opening at `i` ends (exclusive), or `null` when none
 * opens there. Regular expressions count as literals, so the `/*` in `/[/*]/` doesn't open a comment.
 * Template literals are scanned by `blankTokens` itself, since their `${…}` holds code.
 */
const tokenEnd = (source: string, i: number, before: string): number | null => {
  const char = source[i];
  if (char === "/") return slashTokenEnd(source, i, before);
  if (char !== '"' && char !== "'") return null;
  let j = i + 1;
  while (j < source.length && source[j] !== char) {
    // A quote string can't span lines: a stray `'` (an apostrophe in JSX text) ends at the line break
    // rather than swallowing the code up to the next quote.
    if (source[j] === "\n") return j;
    j += source[j] === "\\" ? 2 : 1;
  }
  return Math.min(j + 1, source.length);
};

/** A comment's stand-in: a space, plus its line breaks so line numbers still match the source. */
const blankComment = (comment: string): string => " " + "\n".repeat(comment.split("\n").length - 1);

/** A string that can be a directive: `"use server"`, `'use no memo'`. Anything else is only text. */
const DIRECTIVE_STRING = /^(["'])use [\w ]+\1$/;

/** Literal text with everything but its line breaks blanked. */
const blankText = (text: string): string => text.replaceAll(/[^\n]/g, " ");

/**
 * A quote string with its contents blanked, quotes and line breaks kept: code quoted as an example
 * (`'async function save() { "use server"; }'`) reads as nothing. Directive strings stay as they are, and so
 * do regular expressions.
 */
const blankLiteral = (token: string): string => {
  const quote = token[0];
  if ((quote !== '"' && quote !== "'") || DIRECTIVE_STRING.test(token)) return token;
  const closed = token.length > 1 && token.endsWith(quote);
  return quote + blankText(token.slice(1, closed ? -1 : undefined)) + (closed ? quote : "");
};

/**
 * The source with each comment blanked and, with `blankLiterals`, the text of each string and template
 * literal too. A template's `${…}` is code, scanned like the rest: an inline `"use server"` function inside
 * one still reads as a server action.
 */
const blankTokens = (source: string, blankLiterals: boolean): string => {
  const out: string[] = [];
  // What the look-back for a `/` reads: the end of the output so far. Every check needs at most a dozen
  // characters past any whitespace, and reading the whole output on each `/` would be quadratic. Trimmed
  // only once it grows, with whitespace runs collapsed first so a long indent can't push the context out.
  let tail = "";
  const emit = (piece: string) => {
    out.push(piece);
    tail += piece;
    if (tail.length > 8 * LOOK_BACK) tail = tail.replaceAll(/\s+/g, " ").slice(-LOOK_BACK);
  };
  const text = (piece: string) => (blankLiterals ? blankText(piece) : piece);
  let i = 0;

  /** A template literal from its opening backtick: its text through `text`, each `${…}` as code. */
  const scanTemplate = (): void => {
    emit("`");
    i++;
    while (i < source.length && source[i] !== "`") {
      if (source[i] === "$" && source[i + 1] === "{") {
        emit("${");
        i += 2;
        scanCode(true);
        if (i < source.length) emit("}");
        i++;
      } else {
        const width = source[i] === "\\" ? 2 : 1;
        emit(text(source.slice(i, i + width)));
        i += width;
      }
    }
    if (i < source.length) emit("`");
    i++;
  };

  /** Code up to the end, or inside `${…}` up to the `}` that closes it (left for the caller). */
  const scanCode = (inInterpolation: boolean): void => {
    let depth = 0;
    while (i < source.length) {
      const char = source[i];
      if (char === "`") {
        scanTemplate();
        continue;
      }
      if (inInterpolation && char === "}" && depth === 0) return;
      if (char === "{") depth++;
      else if (char === "}") depth--;
      const end = tokenEnd(source, i, tail);
      if (end === null) {
        emit(char);
        i++;
        continue;
      }
      const token = source.slice(i, end);
      emit(isComment(token) ? blankComment(token) : literalOf(token));
      i = end;
    }
  };
  const literalOf = (token: string) => (blankLiterals ? blankLiteral(token) : token);

  scanCode(false);
  return out.join("");
};

/**
 * The source with its comments blanked out, so a commented-out handler or an `auth:` in a doc comment
 * counts for nothing. A linear scan rather than a regex: string and template literals are kept intact,
 * so a `//` inside a URL string is not mistaken for a comment.
 */
export const stripComments = (source: string): string => blankTokens(source, false);

/**
 * The source as code alone: comments blanked as `stripComments` does, and string and template contents too
 * (a template's `${…}` excepted), so an export or a directive quoted inside a string isn't read as one.
 * `stripComments` keeps literals because the route scan reads values from them (`auth: "session"`).
 */
export const stripCommentsAndLiterals = (source: string): string => blankTokens(source, true);

/** Each top-level `export` statement, from its keyword to the next one. */
const splitExports = (source: string): string[] => {
  const starts = [...source.matchAll(/^export\b/gm)].map((match) => match.index);
  return starts.map((start, index) => source.slice(start, starts[index + 1] ?? source.length));
};

const declaredMethod = (statement: string): THttpMethod | undefined => {
  const name = /^export\s+(?:const|async\s+function|function)\s+(\w+)/.exec(statement)?.[1];
  return HTTP_METHODS.find((method) => method === name);
};

const describeHandler = (method: THttpMethod, statement: string): TRouteHandler => {
  const usesWrapper = new RegExp(String.raw`^export\s+const\s+${method}\s*=\s*withV3ApiWrapper\(`).test(
    statement
  );
  if (!usesWrapper) return { method, usesWrapper, authMode: "custom" };
  const declared = /\bauth:\s*"([a-zA-Z]+)"/.exec(statement)?.[1];
  // The wrapper's default, when a route names no mode, is "both".
  return { method, usesWrapper, authMode: declared ?? "both" };
};

/** A route's method handlers. A re-exported one (`export { GET }`) is opaque to this scan: `custom`. */
export const readHandlers = (source: string): TRouteHandler[] => {
  const code = stripComments(source);
  const handlers = new Map<THttpMethod, TRouteHandler>();
  for (const statement of splitExports(code)) {
    const method = declaredMethod(statement);
    if (method) handlers.set(method, describeHandler(method, statement));
  }
  for (const name of readReexportedNames(code)) {
    const method = HTTP_METHODS.find((candidate) => candidate === name);
    if (method) handlers.set(method, { method, usesWrapper: false, authMode: "custom" });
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
      const handlers = readHandlers(read(file));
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

/**
 * Every export of a `"use server"` module is a server action, whatever builds it. An export starts a statement:
 * at the start of a line, indented or not, or after another statement on the same line (`"use server"; export
 * const save = …`, `}; export …`).
 */
const STATEMENT_START = String.raw`(?:^|[;}])[ \t]*`;
const ACTION_EXPORT = new RegExp(
  String.raw`${STATEMENT_START}export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var)\s+([\w$]+)`,
  "gm"
);
const ANONYMOUS_DEFAULT_EXPORT = new RegExp(
  String.raw`${STATEMENT_START}export\s+default\s+(?!(?:async\s+)?function\*?\s+[\w$])`,
  "gm"
);
const USE_SERVER = /^\s*["']use server["'];?/;
/**
 * A `"use server"` directive opening a function body rather than a module: an inline server action. It sits
 * in the body's directive prologue, right after its `{` or after other directives (`"use no memo";`), on that
 * line or a later one; the lookahead keeps an object key (`{ "use server": … }`) out.
 */
const INLINE_USE_SERVER = /\{(?:\s*["'][^"'\n]*["'];?)*?\s*["']use server["'](?=\s*(?:[;}]|$))/gm;
const USE_CLIENT = /^\s*["']use client["'];?/;

export type TServerActionCensus = {
  /** `file → action names`, for every module that defines one; an inline action is named by its line. */
  actionsByFile: Map<string, string[]>;
  total: number;
};

const EXPORT_LIST = new RegExp(String.raw`${STATEMENT_START}export\s*\{([^}]*)\}`, "gm");

/** The names `export { a, b as c }` lists, by the name they are exported under. */
const listedExportNames = (code: string): string[] =>
  [...code.matchAll(EXPORT_LIST)].flatMap((match) =>
    match[1]
      .split(",")
      .map(
        (entry) =>
          // `b as c` is exported as `c`; a plain `a` as `a`.
          entry.trim().split(/\s+/).at(-1) ?? ""
      )
      .filter(Boolean)
  );

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

/** The server actions a module defines: exported ones in a `"use server"` module, inline ones anywhere. */
export const readServerActions = (source: string): string[] => {
  const code = stripCommentsAndLiterals(source);
  // Tested on the stripped source, so a header comment above the directive doesn't hide the module.
  if (USE_SERVER.test(code)) {
    return [
      ...[...code.matchAll(ACTION_EXPORT)].map((match) => match[1]),
      // An anonymous default export, which has no name to capture.
      ...[...code.matchAll(ANONYMOUS_DEFAULT_EXPORT)].map(() => "default"),
      ...listedExportNames(code),
    ];
  }
  // Named by the directive's line, not the `{` the match starts at.
  return [...code.matchAll(INLINE_USE_SERVER)].map(
    (match) => `inline action at line ${lineOf(code, match.index + match[0].search(/["']use server/))}`
  );
};

/**
 * Every server action: the exports of `"use server"` modules, and functions marked `"use server"` inline
 * (in a server component, say).
 */
export const countServerActions = (): TServerActionCensus => {
  const actionsByFile = new Map<string, string[]>();
  for (const file of listSourceFiles()) {
    const names = readServerActions(read(file));
    if (names.length > 0) actionsByFile.set(file, names);
  }
  const total = [...actionsByFile.values()].reduce((sum, names) => sum + names.length, 0);
  return { actionsByFile, total };
};

/**
 * Client modules (`"use client"`) that import a server action module. A client module is the frontend; an
 * import of an action module is the frontend calling server code directly instead of going through the API.
 */
export const listClientActionImporters = (): string[] => {
  const actionModules = new Set(countServerActions().actionsByFile.keys());
  const importers: string[] = [];
  for (const file of listSourceFiles()) {
    const source = read(file);
    if (!USE_CLIENT.test(source)) continue;
    const specifiers = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1]);
    if (specifiers.some((specifier) => resolvesToActionModule(file, specifier, actionModules))) {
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
