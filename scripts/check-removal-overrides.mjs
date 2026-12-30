#!/usr/bin/env node
// Guards the pnpm removal overrides (`"-"`) in pnpm-workspace.yaml, per ADR 0128. Runs in `pnpm lint`.
//
// A removal override drops a dependency that a package declares but that our use of it never loads, such as
// the CLI half of a library we only render with. pnpm installs the parent without it, so if a later release
// starts loading the removed name from the parent's runtime entry, production breaks with a missing module.
// This check traces each parent's runtime entry (its `exports`; without them `main`, or the `index.js`
// require() loads, and `module`; never `bin`) through its own files and fails when a removed name is
// reachable. It also fails on:
//   - an unscoped removal (`name: "-"`), which drops the name for every consumer, unless exempted below;
//   - a scoped removal without an `# upstream: <GitHub issue or PR URL>` comment in its block, the issue asking
//     the parent to split the dependency out;
//   - a parent that is no longer installed, whose overrides are dead;
//   - a parent it can't trace in full, so it fails closed: a wildcard export, an entry missing from disk, no
//     code entry, a relative import that resolves to no file, or a `#x` import with no exact key in `imports`
//     (a wildcard or unmapped one).
//
// The trace reads specifiers with regular expressions: `from "x"`, `import "x"`, `import("x")`, `require("x")`,
// bundler wrappers such as `__require("x")` and `module.require("x")`, `require.resolve("x")`,
// `new URL("./x", import.meta.url)`, and `#x` subpath imports through the manifest's `imports`. It errs toward
// reading too much: a string that only looks like an import can fail the check, never pass it. A specifier
// built at runtime is invisible to it, so the parent's own tests (for react-email, the email render suites)
// are the second line, as ADR 0128 says.
import yaml from "js-yaml";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Unscoped removals allowed by name. Each needs a reason in pnpm-workspace.yaml's own comment.
export const UNSCOPED_EXEMPT = new Set([
  // SAML jackson's optional SQLite stores; we configure jackson with Postgres only (see the override comment).
  "better-sqlite3",
  "sqlite3",
]);

// A one-line string literal in quotes, or in backticks without interpolation.
const LITERAL = String.raw`(?:"([^"\n]+)"|'([^'\n]+)'|\x60([^\x60$\n]+)\x60)`;
const SPECIFIER_PATTERNS = [
  String.raw`\bfrom\s*${LITERAL}`,
  String.raw`\bimport\s*${LITERAL}`,
  String.raw`\bimport\(\s*${LITERAL}\s*\)`,
  // `require`, bundler wrappers ending in it (`__require`, `module.require`), and `require.resolve`.
  String.raw`(?:^|[^\w$])\w*require(?:\.resolve)?\(\s*${LITERAL}\s*\)`,
  // A file the module loads by URL, such as a worker or a chunk.
  String.raw`\bnew\s+URL\(\s*${LITERAL}\s*,\s*import\.meta\.url\s*\)`,
].map((pattern) => new RegExp(pattern, "gm"));
const SOURCE_EXTENSIONS = ["", ".mjs", ".js", ".cjs", "/index.mjs", "/index.js", "/index.cjs"];

/** The package name a bare specifier imports: `@scope/name/sub` → `@scope/name`. */
const packageName = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/** `parent@1>child` → { parent: "parent", child: "child" }; an unscoped key has no parent. */
export const parseOverrideKey = (key) => {
  const at = key.lastIndexOf(">");
  if (at === -1) return { child: key };
  const selector = key.slice(0, at);
  const versionAt = selector.lastIndexOf("@");
  return { parent: versionAt > 0 ? selector.slice(0, versionAt) : selector, child: key.slice(at + 1) };
};

/** Every file path an `exports` value can resolve to, under any condition except types. */
const exportTargets = (value) => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(exportTargets);
  if (value && typeof value === "object") {
    return Object.entries(value)
      .filter(([condition]) => condition !== "types")
      .flatMap(([, target]) => exportTargets(target));
  }
  return [];
};

const readManifest = (packageDir) => JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));

/**
 * What `require(package)` loads without `exports`: `main`, else `index.js`. Node ignores `module`, so a
 * package with only `module` still loads its `index.js` when one exists.
 */
const legacyMainEntries = (packageDir, manifest) => {
  if (manifest.main) return [manifest.main];
  return !manifest.module || existsSync(join(packageDir, "index.js")) ? ["index.js"] : [];
};

/**
 * The runtime entry files of an installed package: its exports, or else its main (or the index.js require()
 * loads) and module; never its bin. Throws when the entry can't be traced in full, so the check fails closed:
 * on a wildcard export, which can't be enumerated without guessing what the parent loads through it; on a
 * target missing from disk, which means the package changed shape; and when no code entry is left to trace.
 */
export const runtimeEntries = (packageDir) => {
  const manifest = readManifest(packageDir);
  const targets = manifest.exports
    ? exportTargets(manifest.exports)
    : [...legacyMainEntries(packageDir, manifest), manifest.module].filter(Boolean);
  const wildcard = targets.find((target) => target.includes("*"));
  if (wildcard) throw new Error(`a wildcard export (${wildcard}) the check can't trace`);
  const files = [...new Set(targets)]
    .filter((target) => !target.endsWith(".json"))
    .map((target) => ({ target, file: join(packageDir, target) }));
  const missing = files.find(({ file }) => !existsSync(file));
  if (missing) throw new Error(`an entry (${missing.target}) missing from the installed package`);
  if (files.length === 0) throw new Error("no code entry the check can trace");
  return files.map(({ file }) => file);
};

/**
 * The file a relative specifier loads. Throws when none exists: code the trace can't reach could import
 * anything.
 */
const resolveRelative = (from, specifier, packageDir) => {
  const base = resolve(dirname(from), specifier);
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = base + extension;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(
    `a relative import (${specifier} in ${relative(packageDir, from)}) the check can't resolve`
  );
};

/** The specifiers a source file names as string literals. */
const specifiersIn = (source) =>
  SPECIFIER_PATTERNS.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1] ?? match[2] ?? match[3])
  );

/**
 * What one specifier in `file` points at: `{ file }` for a file of the package, `{ name }` for another
 * package, or nothing for a Node builtin. A `#x` subpath import maps through the manifest's `imports` to
 * either. Throws on a relative path that resolves to no file, and on a `#x` import with no exact key in
 * `imports`.
 */
const resolveSpecifier = (specifier, file, packageDir, subpathImports) => {
  if (specifier.startsWith("#")) {
    // Exact keys only: a wildcard or unmapped subpath import could load anything.
    if (!Object.hasOwn(subpathImports, specifier)) {
      throw new Error(`a subpath import (${specifier}) the check can't map through "imports"`);
    }
    return exportTargets(subpathImports[specifier]).flatMap((target) =>
      target.startsWith("./")
        ? [{ file: join(packageDir, target) }]
        : resolveSpecifier(target, file, packageDir, {})
    );
  }
  if (specifier.startsWith(".")) return [{ file: resolveRelative(file, specifier, packageDir) }];
  return specifier.startsWith("node:") ? [] : [{ name: packageName(specifier) }];
};

/** The bare package names reachable from a package's runtime entry through its own files. */
export const reachablePackages = (packageDir) => {
  const subpathImports = readManifest(packageDir).imports ?? {};
  const visited = new Set();
  const names = new Set();
  const pending = runtimeEntries(packageDir);
  while (pending.length > 0) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    for (const specifier of specifiersIn(readFileSync(file, "utf8"))) {
      for (const target of resolveSpecifier(specifier, file, packageDir, subpathImports)) {
        if (target.file) pending.push(target.file);
        else names.add(target.name);
      }
    }
  }
  return names;
};

const UPSTREAM_LINK = /^#\s*upstream:\s*https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+\b/;
const REMOVAL_LINE = /^["']?([^"'#]+?)["']?:\s*["']-["']\s*$/;

/**
 * Whether the comment block holding this override names an upstream issue. The block is the comments and the
 * removals of the same parent directly above the line.
 */
const hasUpstreamLink = (lines, keyLine, parent) => {
  for (let index = keyLine - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (UPSTREAM_LINK.test(line)) return true;
    if (line.startsWith("#")) continue;
    const removal = REMOVAL_LINE.exec(line);
    if (!removal || parseOverrideKey(removal[1]).parent !== parent) return false;
  }
  return false;
};

/** The violations of one scoped removal, `parent>child: "-"`, on line `keyLine`. */
const checkScopedRemoval = ({ key, parent, child, lines, packageDir, reachableByParent }) => {
  const violations = [];
  const keyLine = lines.findIndex((line) => line.trim().replace(/^["']|["']?:.*$/g, "") === key);
  if (keyLine === -1 || !hasUpstreamLink(lines, keyLine, parent)) {
    violations.push(
      `${key}: its comment block needs an "# upstream: <url>" line linking the upstream GitHub issue or PR.`
    );
  }
  const dir = packageDir(parent);
  if (!dir) {
    return [...violations, `${key}: ${parent} is not installed, so the override is dead. Remove it.`];
  }
  if (!reachableByParent.has(parent)) {
    try {
      reachableByParent.set(parent, reachablePackages(dir));
    } catch (error) {
      reachableByParent.set(parent, error);
    }
  }
  const reachable = reachableByParent.get(parent);
  if (reachable instanceof Error) {
    violations.push(`${key}: ${parent}'s runtime entry has ${reachable.message}.`);
  } else if (reachable.has(child)) {
    violations.push(`${key}: ${parent}'s runtime entry imports ${child}, so removing it breaks ${parent}.`);
  }
  return violations;
};

/**
 * Checks the removal overrides in a pnpm-workspace.yaml text. `packageDir(name)` returns the installed
 * directory of a package, or null when it isn't installed.
 */
export const checkRemovalOverrides = (workspaceText, packageDir) => {
  const { overrides = {} } = yaml.load(workspaceText) ?? {};
  const lines = workspaceText.split("\n");
  const reachableByParent = new Map();
  return Object.entries(overrides)
    .filter(([, value]) => value === "-")
    .flatMap(([key]) => {
      const { parent, child } = parseOverrideKey(key);
      if (parent) return checkScopedRemoval({ key, parent, child, lines, packageDir, reachableByParent });
      return UNSCOPED_EXEMPT.has(child)
        ? []
        : [
            `${key}: an unscoped removal drops ${child} for every consumer. ` +
              `Scope it to the parent that doesn't load it ("parent>${child}").`,
          ];
    });
};

const installedDir = (name) => {
  const dir = join(REPO_ROOT, "node_modules", name);
  return existsSync(join(dir, "package.json")) ? dir : null;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const violations = checkRemovalOverrides(
    readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8"),
    installedDir
  );
  if (violations.length > 0) {
    console.error(["Removal overrides (ADR 0128):", ...violations.map((v) => `  - ${v}`)].join("\n"));
    process.exit(1);
  }
  console.log("Removal overrides: every removed name is unreachable from its parent's runtime entry.");
}
