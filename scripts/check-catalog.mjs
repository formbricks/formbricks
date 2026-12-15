#!/usr/bin/env node
// Enforces the pnpm catalog in pnpm-workspace.yaml as the single source of truth for
// the version of every dependency shared by two or more workspaces.
// Runs as part of `pnpm lint` (root package.json), alongside `pnpm api:v3:lint`.
//
// Two rules, both reported together so one run lists every violation:
//
//   1. A workspace must not declare a literal version for a name the catalog lists.
//      Writing "typescript": "5.9.4" next to a catalog holding 5.9.3 is exactly the
//      drift the catalog exists to prevent, and hoisting hides it until it breaks.
//
//   2. A dependency declared by 2+ workspaces must be in the catalog. Without this
//      half, a new shared dependency simply never gets catalogued and rule 1 has
//      nothing to say about it.
//
// peerDependencies are treated differently on purpose: a peer *range* is a
// compatibility declaration for consumers, not an install pin, so it is legitimately
// looser than the catalog (packages/survey-ui declares react "^19.0.0" while pinning
// 19.2.6 to build against). Ranges are therefore exempt from both rules; an
// exact-pinned peer is not, since that is a version like any other.
//
// The workspace list is derived from pnpm-workspace.yaml's own globs — never hardcode
// it, or a newly added package silently escapes both rules.
import yaml from "js-yaml";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Code-unit order, the same as the default `sort()` and independent of the machine's locale data. */
const compareCodeUnits = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEP_BLOCKS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

// A single pinned version — the only kind of specifier the catalog can replace. Tested
// positively rather than by listing range syntaxes: a range has too many spellings to
// enumerate (`^1`, `>=1 <2`, `1.x`, `1.2`, `1.2.3 - 2.0.0`, `*`, a dist-tag, empty), and
// missing one would report a legitimate peer range as a violation.
// The `=` comparator is optional in semver and means the same thing, so `=1.2.3` is a pin
// like `1.2.3` and must be enforced the same way; pnpm even preserves the form on update.
const isExactVersion = (spec) => /^=?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(spec);

// Specifiers that resolve through something other than the registry, so there is no version
// to align. `catalog:` is deliberately absent — it is validated, not skipped (see below).
const isNotAVersion = (spec) =>
  spec.startsWith("workspace:") ||
  spec.startsWith("file:") ||
  spec.startsWith("link:") ||
  spec.startsWith("npm:") ||
  spec.startsWith("git");

// `catalog:` uses the default catalog; `catalog:<name>` a named one.
const CATALOG_REF = /^catalog:(.*)$/;

// Deliberate exceptions to rule 2: a dependency shared by 2+ workspaces that must NOT be
// catalogued. Add an entry only with a comment saying why the two consumers are meant to
// hold different versions — if they are meant to match, the fix is a catalog entry, not
// an exemption. Empty today, and that is the healthy state.
const ALLOW_UNCATALOGED = new Set([]);

/** Adds each directory under a `dir/*` glob's parent that holds a package.json. */
function addStarGlobDirs(pattern, dirs) {
  const prefix = pattern.slice(0, -2);
  const parent = join(REPO_ROOT, prefix);
  if (!existsSync(parent)) {
    throw new Error(
      `pnpm-workspace.yaml lists the workspace glob "${pattern}", but ${prefix}/ does not exist.`
    );
  }
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(parent, entry.name, "package.json"))) {
      dirs.add(join(prefix, entry.name));
    }
  }
}

/**
 * Expand pnpm-workspace.yaml's `packages` globs to directories that hold a package.json.
 *
 * Only the two shapes this repo uses are supported: `dir/*` and a literal directory. Anything
 * else — `dir/**`, a `!` exclusion, a brace or a `?` — throws instead of being skipped. Skipping
 * silently would be the worst possible failure for a guard: coverage collapses to nothing while
 * the check still reports success, so a later edit to the globs would quietly switch it off.
 * If a broader glob is ever genuinely needed, resolve the workspaces with pnpm itself
 * (`pnpm -r exec` / `@pnpm/workspace.find-packages`) rather than widening this parser.
 */
function resolveWorkspaceDirs(globs) {
  const dirs = new Set();
  for (const pattern of globs) {
    if (pattern.endsWith("/*") && !/[!*?{}[\]]/.test(pattern.slice(0, -2))) {
      addStarGlobDirs(pattern, dirs);
    } else if (!/[!*?{}[\]]/.test(pattern) && existsSync(join(REPO_ROOT, pattern, "package.json"))) {
      dirs.add(pattern);
    } else {
      throw new Error(
        `pnpm-workspace.yaml lists the workspace glob "${pattern}", which this check cannot expand.\n` +
          `Only "dir/*" and literal directories are supported. Teach resolveWorkspaceDirs in\n` +
          `scripts/check-catalog.mjs about the new shape — do not leave it unhandled, or the check\n` +
          `silently stops covering those packages while still reporting success.`
      );
    }
  }
  if (dirs.size === 0) {
    throw new Error(
      `pnpm-workspace.yaml's \`packages\` globs matched no workspace at all — refusing to report success.`
    );
  }
  // The root manifest is not matched by the globs but declares dependencies like any member.
  return ["", ...[...dirs].sort(compareCodeUnits)];
}

const workspaceFile = yaml.load(readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8"));
const catalog = workspaceFile.catalog ?? {};
const namedCatalogs = workspaceFile.catalogs ?? {};
if (Object.keys(catalog).length === 0) {
  console.error("pnpm-workspace.yaml has no `catalog:` block — nothing to enforce.");
  process.exit(1);
}

const literalViolations = [];
const brokenRefs = [];
const declaredBy = new Map(); // dep name -> Map<workspace, spec>

for (const dir of resolveWorkspaceDirs(workspaceFile.packages ?? [])) {
  const manifestPath = join(REPO_ROOT, dir, "package.json");
  const label = dir === "" ? "package.json" : `${dir}/package.json`;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  for (const block of DEP_BLOCKS) {
    for (const [name, spec] of Object.entries(manifest[block] ?? {})) {
      if (isNotAVersion(spec)) continue;

      // A `catalog:` reference that names nothing is a typo pnpm only catches at install
      // time; report it here, where the rest of the contract is checked.
      const catalogRef = CATALOG_REF.exec(spec);
      if (catalogRef) {
        const group = catalogRef[1];
        if (!group && !(name in catalog)) {
          brokenRefs.push(`  ${label}: ${block}.${name} is "catalog:" but the catalog has no ${name} entry`);
        } else if (group && !(namedCatalogs[group] ?? {})[name]) {
          brokenRefs.push(
            `  ${label}: ${block}.${name} is "${spec}" but catalogs.${group} has no ${name} entry`
          );
        }
        continue;
      }

      // A peer range is a compatibility declaration for consumers, not an install pin, so it
      // may legitimately be looser than the catalog. Only an exactly-pinned peer is enforced.
      if (block === "peerDependencies" && !isExactVersion(spec)) continue;

      if (name in catalog) {
        literalViolations.push(
          `  ${label}: ${block}.${name} is "${spec}" — use "catalog:" (the catalog holds ${catalog[name]})`
        );
      } else {
        if (!declaredBy.has(name)) declaredBy.set(name, new Map());
        declaredBy.get(name).set(label, spec);
      }
    }
  }
}

const uncataloged = [...declaredBy.entries()]
  .filter(([name, uses]) => uses.size >= 2 && !ALLOW_UNCATALOGED.has(name))
  .map(([name, uses]) => {
    const where = [...uses.entries()].map(([label, spec]) => `${label} (${spec})`).join(", ");
    return `  "${name}" is declared by ${uses.size} workspaces but is not in the catalog: ${where}`;
  });

if (literalViolations.length === 0 && uncataloged.length === 0 && brokenRefs.length === 0) {
  console.log(`✓ catalog check passed (${Object.keys(catalog).length} catalogued dependencies)`);
  process.exit(0);
}

if (literalViolations.length > 0) {
  console.error(`\n✗ Literal version for a catalogued dependency (${literalViolations.length}):\n`);
  console.error(literalViolations.join("\n"));
  console.error(`\n  Replace the version with "catalog:". To change the version itself, edit the`);
  console.error(`  entry in pnpm-workspace.yaml so every consumer moves together.`);
}

if (uncataloged.length > 0) {
  console.error(`\n✗ Shared dependency missing from the catalog (${uncataloged.length}):\n`);
  console.error(uncataloged.join("\n"));
  console.error(`\n  Add it to the \`catalog:\` block in pnpm-workspace.yaml and point each`);
  console.error(`  consumer at "catalog:". If the versions are meant to differ, add the name to`);
  console.error(`  ALLOW_UNCATALOGED in this script with a comment explaining why.`);
}

if (brokenRefs.length > 0) {
  console.error(`\n✗ \`catalog:\` reference with no matching catalog entry (${brokenRefs.length}):\n`);
  console.error(brokenRefs.join("\n"));
  console.error(`\n  Add the dependency to the referenced catalog in pnpm-workspace.yaml, or replace the`);
  console.error(`  reference with a version. pnpm would fail the install on this too.`);
}

console.error("");
process.exit(1);
