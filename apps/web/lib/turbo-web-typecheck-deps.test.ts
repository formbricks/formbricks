import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Guards the workspace dependencies `@formbricks/web#typecheck` folds into its hash (see ENG-3335).
//
// A root `pkg#task` block replaces the shared task config, so the explicit dependsOn list on
// `@formbricks/web#typecheck` drops the shared `^typecheck` edge. A workspace dependency that web's
// typecheck reads types from therefore has to be on that list (or reachable from it): source-only
// packages have no build output whose change could invalidate the web typecheck cache, so without
// the edge a local turbo cache hit replays the old typecheck result after their source changes.
//
// The browser-bundle packages are excluded: apps/web declares them only so Docker and the E2E job
// build and copy their bundles into public/js (see turbo-build-outputs.test.ts); web's TypeScript
// never imports them.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const rootTurboJsonPath = path.join(repoRoot, "turbo.json");

interface TaskConfig {
  dependsOn?: string[];
}

interface TurboJson {
  tasks?: Record<string, TaskConfig>;
}

interface PackageManifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface WorkspacePackage {
  manifest: PackageManifest;
  turboTasks: Record<string, TaskConfig>;
}

const readJson = <T>(filePath: string): T => JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;

const readPackageTurboTasks = (dir: string): Record<string, TaskConfig> => {
  const turboJsonPath = path.join(dir, "turbo.json");
  return fs.existsSync(turboJsonPath) ? (readJson<TurboJson>(turboJsonPath).tasks ?? {}) : {};
};

const packageDirs = [
  ...fs
    .readdirSync(path.join(repoRoot, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(repoRoot, "packages", entry.name)),
  ...fs
    .readdirSync(path.join(repoRoot, "apps"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(repoRoot, "apps", entry.name)),
].filter((dir) => fs.existsSync(path.join(dir, "package.json")));

const workspacePackages = new Map<string, WorkspacePackage>();
for (const dir of packageDirs) {
  const manifest = readJson<PackageManifest>(path.join(dir, "package.json"));
  if (!manifest.name) continue;
  workspacePackages.set(manifest.name, { manifest, turboTasks: readPackageTurboTasks(dir) });
}

const workspaceDependencies = (name: string): string[] => {
  const manifest = workspacePackages.get(name)?.manifest;
  if (!manifest) return [];
  const declared = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  };
  return Object.entries(declared)
    .filter(([, version]) => version.startsWith("workspace:"))
    .map(([dependency]) => dependency)
    .filter((dependency) => workspacePackages.has(dependency));
};

const rootTasks = readJson<TurboJson>(rootTurboJsonPath).tasks ?? {};

// Package config wins per key over a root `pkg#task` block, which replaces the shared task outright.
const resolvedDependsOn = (packageName: string, task: string): string[] => {
  const packageTask = workspacePackages.get(packageName)?.turboTasks[task];
  if (packageTask?.dependsOn) return packageTask.dependsOn;
  const rootOverride = rootTasks[`${packageName}#${task}`];
  if (rootOverride) return rootOverride.dependsOn ?? [];
  return rootTasks[task]?.dependsOn ?? [];
};

const reachablePackagesFrom = (startPackage: string, startTask: string): Set<string> => {
  const visitedPackages = new Set<string>();
  const visitedTasks = new Set<string>();
  const queue: Array<[string, string]> = [[startPackage, startTask]];

  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const [packageName, task] = next;
    const taskId = `${packageName}#${task}`;
    if (visitedTasks.has(taskId)) continue;
    visitedTasks.add(taskId);
    visitedPackages.add(packageName);

    for (const dependency of resolvedDependsOn(packageName, task)) {
      if (dependency.startsWith("^")) {
        const dependencyTask = dependency.slice(1);
        for (const workspaceDependency of workspaceDependencies(packageName)) {
          queue.push([workspaceDependency, dependencyTask]);
        }
      } else if (dependency.includes("#")) {
        const separator = dependency.indexOf("#");
        const dependencyPackage = dependency.slice(0, separator);
        if (workspacePackages.has(dependencyPackage)) {
          queue.push([dependencyPackage, dependency.slice(separator + 1)]);
        }
      } else {
        queue.push([packageName, dependency]);
      }
    }
  }

  return visitedPackages;
};

const BUNDLE_ONLY_DEPENDENCIES = new Set([
  "@formbricks/js-core",
  "@formbricks/sdk-core",
  "@formbricks/web-shell",
]);

describe("apps/web typecheck reaches every workspace dependency it reads types from", () => {
  const reachable = reachablePackagesFrom("@formbricks/web", "typecheck");

  test("the graph walk reaches the built dependencies too", () => {
    expect([...reachable]).toEqual(
      expect.arrayContaining(["@formbricks/database", "@formbricks/surveys", "@formbricks/types"])
    );
  });

  test("every workspace dependency of apps/web is reachable from @formbricks/web#typecheck", () => {
    const missing = workspaceDependencies("@formbricks/web").filter(
      (dependency) => !BUNDLE_ONLY_DEPENDENCIES.has(dependency) && !reachable.has(dependency)
    );
    expect(
      missing,
      `apps/web depends on workspace package(s) its typecheck task does not depend on: ${missing.join(", ")}. ` +
        "Add them to @formbricks/web#typecheck dependsOn in turbo.json (e.g. @formbricks/<pkg>#typecheck " +
        "for a source-only package), or a change only there can replay a stale cached typecheck (ENG-3335)."
    ).toEqual([]);
  });
});
