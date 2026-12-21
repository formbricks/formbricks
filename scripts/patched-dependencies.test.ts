import yaml from "js-yaml";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { lockfileVersions } from "./release-line-gate.mjs";

// A `patchedDependencies` entry covers one exact version. When a re-resolve can move the package off it,
// pnpm fails with ERR_PNPM_UNUSED_PATCH, which kept Dependabot from opening any npm update PR for the
// workspace (ENG-8375). When only some consumers move, pnpm says nothing and they run the unpatched copy.

type Declared = Record<string, { specifier: string }>;
interface Workspace {
  overrides?: Record<string, string>;
  patchedDependencies: Record<string, string>;
}
interface Lockfile {
  catalogs?: Record<string, Declared>;
  importers: Record<string, { dependencies?: Declared; devDependencies?: Declared }>;
}

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const { overrides = {}, patchedDependencies } = yaml.load(read("pnpm-workspace.yaml")) as Workspace;
const lockfileText = read("pnpm-lock.yaml");
const lockfile = yaml.load(lockfileText) as Lockfile;

const splitKey = (key: string) => {
  const at = key.lastIndexOf("@");
  return { name: key.slice(0, at), version: key.slice(at + 1) };
};

// What holds a package in place: a workspace's own declaration, its catalog entry, or an override that is not
// limited to one parent. A `catalog:` specifier is the catalog entry again.
const pinsFor = (name: string, version: string) =>
  [
    ...Object.values(lockfile.importers).flatMap((importer) => [
      importer.dependencies?.[name]?.specifier,
      importer.devDependencies?.[name]?.specifier,
    ]),
    ...Object.values(lockfile.catalogs ?? {}).map((catalog) => catalog[name]?.specifier),
    overrides[name],
    overrides[`${name}@${version}`],
  ].filter((pin) => pin !== undefined && !pin.startsWith("catalog:"));

const patched = Object.keys(patchedDependencies).map(splitKey);

test.each(patched)(
  "everything that pins $name holds it at its patched version $version",
  ({ name, version }) => {
    expect(
      [...new Set(pinsFor(name, version))],
      `Declare ${name} at exactly ${version}, or add an override next to the others in pnpm-workspace.yaml`
    ).toEqual([version]);
  }
);

test.each(patched)("the lockfile holds no unpatched copy of $name", ({ name, version }) => {
  expect(
    lockfileVersions(lockfileText, name),
    `Only ${name}@${version} is patched: re-check the patch and move it`
  ).toEqual([version]);
});
