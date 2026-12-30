#!/usr/bin/env node
// Guards the pnpm removal overrides (`"-"`) in pnpm-workspace.yaml, per ADR 0128. Runs in `pnpm lint`.
//
// A removal override drops a dependency that a package declares but that our use of it never loads, such as
// the CLI half of a library we only render with. pnpm installs the parent without it, so if a later release
// starts loading the removed name from the parent's runtime entry, production breaks with a missing module.
// This check traces each parent's runtime entry (its `exports`, `main` and `module`, never `bin`) through its
// own files and fails when a removed name is reachable. It also fails on:
//   - an unscoped removal (`name: "-"`), which drops the name for every consumer, unless exempted below;
//   - a scoped removal without an `# upstream: <url>` comment in its block, the issue asking the parent to
//     split the dependency out;
//   - a parent that is no longer installed, whose overrides are dead.
//
// The trace reads import and require specifiers with a regular expression, so it sees every specifier written
// as a string literal. A specifier built at runtime is invisible to it; ADR 0128 asks for an import of the
// parent's runtime entry in a test for that reason.
import yaml from "js-yaml";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Unscoped removals allowed by name. Each needs a reason in pnpm-workspace.yaml's own comment.
export const UNSCOPED_EXEMPT = new Set([
  // SAML jackson's optional SQLite stores; we configure jackson with Postgres only (see the override comment).
  "better-sqlite3",
  "sqlite3",
]);

// Specifiers written as string literals: `from "x"`, a side-effect `import "x"`, `import("x")` and `require("x")`.
const SPECIFIER_PATTERNS = [
  /\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\(\s*["']([^"']+)["']\s*\)/g,
];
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

/** The runtime entry files of an installed package: its exports, main and module, never its bin. */
export const runtimeEntries = (packageDir) => {
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  const targets = manifest.exports
    ? exportTargets(manifest.exports)
    : [manifest.main ?? "index.js", manifest.module].filter(Boolean);
  return [...new Set(targets)]
    .filter((target) => !target.includes("*") && !target.endsWith(".json"))
    .map((target) => join(packageDir, target))
    .filter((file) => existsSync(file));
};

const resolveRelative = (from, specifier) => {
  const base = resolve(dirname(from), specifier);
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = base + extension;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
};

/** The bare package names reachable from the given entry files through the package's own relative imports. */
export const reachablePackages = (entries) => {
  const visited = new Set();
  const names = new Set();
  const pending = [...entries];
  while (pending.length > 0) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    for (const specifier of SPECIFIER_PATTERNS.flatMap((pattern) =>
      [...source.matchAll(pattern)].map((match) => match[1])
    )) {
      if (specifier.startsWith(".")) {
        const next = resolveRelative(file, specifier);
        if (next) pending.push(next);
      } else if (!specifier.startsWith("node:") && !specifier.startsWith("#")) {
        names.add(packageName(specifier));
      }
    }
  }
  return names;
};

/** Whether the comment block holding this override line names an upstream issue. */
const hasUpstreamLink = (lines, keyLine) => {
  for (let index = keyLine; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (/^#\s*upstream:\s*https?:\/\/\S+/.test(line)) return true;
    const isRemoval = /^["']?[^"'#]+["']?:\s*["']-["']\s*$/.test(line);
    if (index !== keyLine && !line.startsWith("#") && !isRemoval) return false;
  }
  return false;
};

/**
 * Checks the removal overrides in a pnpm-workspace.yaml text. `packageDir(name)` returns the installed
 * directory of a package, or null when it isn't installed.
 */
/** The violations of one scoped removal, `parent>child: "-"`, on line `keyLine`. */
const checkScopedRemoval = ({ key, parent, child, lines, packageDir, reachableByParent }) => {
  const violations = [];
  const keyLine = lines.findIndex((line) => line.trim().replace(/^["']|["']?:.*$/g, "") === key);
  if (keyLine === -1 || !hasUpstreamLink(lines, keyLine)) {
    violations.push(
      `${key}: its comment block needs an "# upstream: <url>" line linking the upstream issue.`
    );
  }
  const dir = packageDir(parent);
  if (!dir) {
    return [...violations, `${key}: ${parent} is not installed, so the override is dead. Remove it.`];
  }
  if (!reachableByParent.has(parent)) {
    reachableByParent.set(parent, reachablePackages(runtimeEntries(dir)));
  }
  if (reachableByParent.get(parent).has(child)) {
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
            `${key}: an unscoped removal drops ${child} for every consumer. Scope it to the parent that doesn't load it ("parent>${child}").`,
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
