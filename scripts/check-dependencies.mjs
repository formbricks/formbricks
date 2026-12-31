#!/usr/bin/env node
// Keeps production dependencies a deliberate choice. Every direct production dependency of a workspace
// package must be listed in production-dependencies.json with a one-line reason, and every listed entry
// must still be in its manifest, so the list only shrinks unless someone grows it on purpose.
//
//   node scripts/check-dependencies.mjs        Runs in `pnpm lint`: compares the manifests with the list
//                                              and prints the production package totals.
//   node scripts/check-dependencies.mjs --pr   Runs on pull requests (semantic-pull-requests.yml): fails
//                                              when the list gains an entry and the PR body does not tick
//                                              "This PR adds a production dependency". Reads BASE_SHA from
//                                              the environment and the PR body from the event payload at
//                                              GITHUB_EVENT_PATH (or PR_BODY, for a local run).
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWLIST_FILE = "production-dependencies.json";

const PRODUCTION_SECTIONS = ["dependencies", "optionalDependencies"];

/** The reason the allowlist gives for one entry, read as an own key so `constructor` is just a name. */
const reasonFor = (listed, dir, name) =>
  Object.hasOwn(listed, dir) && Object.hasOwn(listed[dir], name) ? listed[dir][name] : undefined;

/**
 * The package a manifest entry installs: its own name, or the target of an `npm:` alias, so
 * `"foo": "npm:bar@1"` needs an entry for `bar`. `npm:` with only a range (`npm:^1.0.0`) isn't read as
 * the entry's own name: it fails the check, so write the range without `npm:`.
 */
const installedName = (name, version) => /^npm:((?:@[^/@]+\/)?[^@]+)/.exec(String(version))?.[1] ?? name;

/**
 * Maps each workspace package directory to the names of its direct production dependencies. Workspace
 * links are ours, not external dependencies, so they are left out. A peer counts too: `autoInstallPeers`
 * installs it as a production dependency of the package, unless the package also lists it under
 * `devDependencies`, which installs it as dev and leaves production to whoever consumes the package, or
 * marks it optional in `peerDependenciesMeta`, which pnpm never installs on its own.
 */
export const collectProductionDependencies = (manifests) => {
  const result = new Map();
  for (const { dir, manifest } of manifests) {
    const names = new Set();
    const peers = Object.entries(manifest.peerDependencies ?? {}).filter(
      ([name]) =>
        !Object.hasOwn(manifest.devDependencies ?? {}, name) &&
        !(
          Object.hasOwn(manifest.peerDependenciesMeta ?? {}, name) &&
          manifest.peerDependenciesMeta[name]?.optional === true
        )
    );
    for (const [name, version] of [
      ...PRODUCTION_SECTIONS.flatMap((section) => Object.entries(manifest[section] ?? {})),
      ...peers,
    ]) {
      if (!String(version).startsWith("workspace:")) names.add(installedName(name, version));
    }
    if (names.size > 0) result.set(dir, names);
  }
  return result;
};

/**
 * The `npm:` aliases in a pnpm-workspace.yaml, as messages. A catalog entry or an override can install
 * another package under a listed name, and the manifests don't show it, so the check refuses them there.
 */
export const findWorkspaceAliases = (workspace) =>
  workspace
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*/, "").trim())
    .filter((line) => /(?<!\w)npm:(?=[^\s"'])/.test(line))
    .map(
      (line) =>
        `pnpm-workspace.yaml: "${line}" is an npm: alias, which hides the package it installs from ${ALLOWLIST_FILE}. Depend on that package by its own name, or write a plain version without npm:.`
    );

/** Lists every way the manifests and the allowlist disagree, as messages naming the package and dependency. */
export const checkAllowlist = (productionDependencies, allowlist) => {
  const listed = allowlist.packages ?? {};
  const violations = [];
  for (const [dir, names] of productionDependencies) {
    for (const name of names) {
      const reason = reasonFor(listed, dir, name);
      if (reason === undefined) {
        violations.push(`${dir}: "${name}" is a production dependency but is not in ${ALLOWLIST_FILE}.`);
      } else if (typeof reason !== "string" || reason.trim() === "") {
        violations.push(`${dir}: "${name}" needs a one-line reason in ${ALLOWLIST_FILE}.`);
      }
    }
  }
  for (const [dir, entries] of Object.entries(listed)) {
    for (const name of Object.keys(entries)) {
      if (!productionDependencies.get(dir)?.has(name)) {
        violations.push(
          `${dir}: "${name}" is in ${ALLOWLIST_FILE} but is no longer a production dependency. Remove the entry.`
        );
      }
    }
  }
  return violations;
};

/** Entries ("<dir>: <name>") present in the head allowlist and absent from the base one. */
export const findAddedEntries = (baseAllowlist, headAllowlist) => {
  const base = baseAllowlist.packages ?? {};
  return Object.entries(headAllowlist.packages ?? {}).flatMap(([dir, entries]) =>
    Object.keys(entries)
      .filter((name) => reasonFor(base, dir, name) === undefined)
      .map((name) => `${dir}: ${name}`)
  );
};

/**
 * The patterns that read the PR body. .github/workflows/pr-label-sync.yml repeats them inline, since it
 * runs from the default branch and can't import this file; a test keeps the two copies equal, so the
 * `new-dependency` label and this check always agree.
 */
export const PR_BODY_PATTERNS = {
  checkboxLine: /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]*(.*)$/gm,
  newDependency: /^this pr adds a production dependency/i,
  emphasis: /[*_`]/g,
  htmlComment: /<!--[\s\S]*?-->/g,
  nextH2: /^##\s/m,
};

/**
 * The body without HTML comments: template guidance, never an answer. Repeats until nothing changes, so
 * removing one comment can't splice the halves of another into a new one.
 */
export const stripHtmlComments = (text) => {
  let previous;
  let current = text;
  do {
    previous = current;
    current = current.replace(PR_BODY_PATTERNS.htmlComment, "");
  } while (current !== previous);
  return current;
};

/** The text under "## Merge danger", up to the next H2, read the way pr-label-sync.yml reads it. */
const mergeDangerSection = (body) => {
  const match = /^##\s+Merge danger\s*$/im.exec(body);
  if (!match) return "";
  const after = body.slice(match.index + match[0].length);
  const nextH2 = after.search(PR_BODY_PATTERNS.nextH2);
  return nextH2 === -1 ? after : after.slice(0, nextH2);
};

/**
 * Whether the PR body ticks "This PR adds a production dependency" under "## Merge danger". Reads the
 * first matching box in that section only, as .github/workflows/pr-label-sync.yml does, so the check
 * passes exactly when the `new-dependency` label is set. HTML comments are template guidance, never an
 * answer.
 */
export const isNewDependencyBoxTicked = (body) => {
  const visible = stripHtmlComments(body ?? "");
  const box = [...mergeDangerSection(visible).matchAll(PR_BODY_PATTERNS.checkboxLine)].find(([, , text]) =>
    PR_BODY_PATTERNS.newDependency.test(text.replace(PR_BODY_PATTERNS.emphasis, "").trim())
  );
  return box?.[1].toLowerCase() === "x";
};

/** The pull-request rule: a grown allowlist needs the ticked box. Returns the messages to fail with. */
export const checkPullRequest = ({ baseAllowlist, headAllowlist, body }) => {
  const added = findAddedEntries(baseAllowlist, headAllowlist);
  if (added.length === 0 || isNewDependencyBoxTicked(body)) return [];
  return [
    `This PR adds production dependencies to ${ALLOWLIST_FILE}: ${added.join(", ")}.`,
    'Tick "This PR adds a production dependency" under "Merge danger" in the PR body, and say on its "Why:" line what each one does that our existing dependencies or Node cannot.',
  ];
};

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The `packages:` globs of a pnpm-workspace.yaml, read without a YAML parser so the check needs no
 * install. Throws on a `!` exclusion: the reader can't apply one, and reading it as a path would let the
 * check see packages pnpm doesn't.
 */
export const parseWorkspaceGlobs = (workspace) => {
  // The `packages:` list: indented lines after the key, skipping blank and comment lines, up to the
  // next top-level key.
  const lines = workspace
    .slice(workspace.search(/^packages:/m))
    .split("\n")
    .slice(1);
  const end = lines.findIndex((line) => /^\S/.test(line) && !line.startsWith("#"));
  return (end === -1 ? lines : lines.slice(0, end))
    .map((line) => line.replace(/#.*/, "").trim())
    .filter((line) => line.startsWith("-"))
    .map((line) =>
      line
        .slice(1)
        .trim()
        .replace(/^["']|["']$/g, "")
    )
    .map((pattern) => {
      if (pattern.startsWith("!")) {
        throw new Error(
          `pnpm-workspace.yaml excludes "${pattern}", which scripts/check-dependencies.mjs can't apply. Teach readManifests to honour it.`
        );
      }
      return pattern;
    });
};

const readManifests = () =>
  [
    ".",
    ...parseWorkspaceGlobs(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8")).flatMap((pattern) =>
      globSync(pattern, { cwd: repoRoot })
    ),
  ].flatMap((dir) => {
    try {
      return [{ dir, manifest: JSON.parse(readFileSync(join(repoRoot, dir, "package.json"), "utf8")) }];
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    }
  });

/** Production package names and components from pnpm's SBOM, or null when pnpm cannot produce one. */
const readSbomTotals = () => {
  const run = spawnSync("pnpm", ["sbom", "--prod", "--lockfile-only", "--sbom-format", "cyclonedx"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (run.status !== 0) return null;
  const components = JSON.parse(run.stdout).components ?? [];
  const names = new Set(components.map(({ group, name }) => (group ? `${group}/${name}` : name)));
  return { names: names.size, components: components.length };
};

const fail = (messages) => {
  for (const message of messages) console.error(message);
  process.exit(1);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const headAllowlist = JSON.parse(readFileSync(join(repoRoot, ALLOWLIST_FILE), "utf8"));

  if (process.argv.includes("--pr")) {
    const baseSha = process.env.BASE_SHA ?? "";
    if (!/^[0-9a-f]{40}$/.test(baseSha)) fail([`BASE_SHA must be a commit SHA, got "${baseSha}".`]);
    const git = (...args) =>
      spawnSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    // Fail closed: a base commit that isn't here is a broken checkout, not a pass.
    if (git("cat-file", "-e", `${baseSha}^{commit}`).status !== 0) {
      fail([`Base commit ${baseSha} is not in this checkout; fetch it before running the check.`]);
    }
    const base = git("show", `${baseSha}:${ALLOWLIST_FILE}`);
    if (base.status !== 0) {
      console.log(`${ALLOWLIST_FILE} does not exist at ${baseSha}; nothing to compare yet.`);
      process.exit(0);
    }
    const body = process.env.GITHUB_EVENT_PATH
      ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).pull_request?.body
      : process.env.PR_BODY;
    const violations = checkPullRequest({
      baseAllowlist: JSON.parse(base.stdout),
      headAllowlist,
      body,
    });
    if (violations.length > 0) fail(violations);
    process.exit(0);
  }

  const violations = [
    ...findWorkspaceAliases(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8")),
    ...checkAllowlist(collectProductionDependencies(readManifests()), headAllowlist),
    ...Object.keys(headAllowlist.vendored ?? {})
      .filter((path) => !existsSync(join(repoRoot, path)))
      .map(
        (path) =>
          `${path} is listed under "vendored" in ${ALLOWLIST_FILE} but does not exist. Update the entry.`
      ),
  ];
  if (violations.length > 0) {
    fail([
      ...violations,
      `A new production dependency needs an entry with a one-line reason in ${ALLOWLIST_FILE} and the ticked "This PR adds a production dependency" box in the PR body.`,
    ]);
  }
  const totals = readSbomTotals();
  console.log(
    totals
      ? `Production packages: ${totals.names} names, ${totals.components} components (pnpm sbom --prod).`
      : "Production package totals unavailable: `pnpm sbom` failed."
  );
}
