import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Documents and enforces the caching policy for turbo.json tasks (see ENG-1682).
//
// Caching decisions:
//
//   test / test:coverage — cache: false
//     Tests are side-effectful (network, file system, timing) and produce no deterministic
//     outputs. Caching would hide flaky failures and regressions. This is the only thing that
//     keeps them uncached: the root `pnpm test` dropped `--no-cache` (ENG-7529) so the package
//     builds those tasks depend on are cached, and CI restores them from a run on `main`.
//
//   db:seed — cache: false
//     Seeding is stateful and target-dependent: a cached run against one database replays as a
//     hit against another and silently seeds nothing. Seed scripts are also non-deterministic
//     (idempotency guards, random data, ALLOW_SEED), so cache: false is the only safe default.
//
//   db:push — cache: false
//     Runs `prisma db push --accept-data-loss` — a destructive schema operation that
//     must never replay a cache hit.
//
//   db:migrate:dev, db:migrate:deploy — cache: false
//     Migration is an irreversible DB state change; caching would silently skip
//     migrations against a fresh database.
//
//   dev, go, clean, db:up, db:down, db:start, db:setup, storybook — cache: false
//     All are either persistent (dev server) or side-effectful (Docker, file ops).
//
// A root `<pkg>#<task>` block replaces the shared task outright — no field is inherited — so every
// override has to restate `cache: false` and `persistent: true` itself, or that one package silently
// caches its tests or treats a watch server as a task that finishes.
//
// @formbricks/database#db:migrate:dev, @formbricks/database#db:start — dependsOn ^build
//   Both scripts run `pnpm build` inside packages/database, outside the task graph. Without the edge
//   a fresh clone has no dist/ for the package's workspace dependencies and the build fails to resolve
//   `@formbricks/i18n-utils/canonical` (ENG-2878).

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const turboJsonPath = path.join(repoRoot, "turbo.json");
const webTurboJsonPath = path.join(repoRoot, "apps", "web", "turbo.json");

interface TurboTask {
  cache?: boolean;
  dependsOn?: string[];
  persistent?: boolean;
  env?: string[];
  passThroughEnv?: string[];
  inputs?: string[];
}

interface TurboJson {
  globalDependencies?: string[];
  globalEnv?: string[];
  globalPassThroughEnv?: string[];
  tasks: Record<string, TurboTask>;
}

const readTurboJson = (filePath: string): TurboJson =>
  JSON.parse(fs.readFileSync(filePath, "utf-8")) as TurboJson;

// Root files that feed a cached build output but live outside every package, so no package's
// `inputs` can reach them ($TURBO_DEFAULT$ is package-relative). Without a globalDependencies entry
// they are hashed by nothing and an edit replays a stale artifact:
//
//   prisma.config.mjs — drives `prisma generate` in @formbricks/database#build, whose
//     `generated/prisma/**` is a declared build output. Repointing `schema`, the generator block or
//     the datasource would otherwise reuse a client generated from the old config.
//   .nvmrc           — the Node version CI and local builds resolve the whole toolchain from.
//   turbo.json, pnpm-lock.yaml, pnpm-workspace.yaml — task graph and the resolved dependency set.
const REQUIRED_GLOBAL_DEPENDENCIES = [
  ".nvmrc",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "prisma.config.mjs",
  "turbo.json",
];

describe("turbo.json task caching policy", () => {
  const turboJson = readTurboJson(turboJsonPath);
  const webTurboJson = readTurboJson(webTurboJsonPath);

  const REQUIRED_UNCACHED = [
    "test",
    "test:coverage",
    "db:seed",
    "db:push",
    "db:migrate:dev",
    "db:migrate:deploy",
    "db:setup",
    "db:start",
    "db:up",
    "db:down",
    "clean",
    "dev",
    "go",
    "storybook",
  ];

  // `<pkg>#<task>` → `<task>`; a shared task name has no `#`.
  const sharedTaskName = (name: string): string => name.slice(name.indexOf("#") + 1);
  const packageOverrides = Object.entries(turboJson.tasks).filter(([name]) => name.includes("#"));

  test("side-effectful and test tasks are explicitly uncached", () => {
    const cachedButShouldNotBe: string[] = [];
    for (const taskName of REQUIRED_UNCACHED) {
      const task = turboJson.tasks[taskName];
      if (!task || task.cache !== false) {
        cachedButShouldNotBe.push(taskName);
      }
    }
    for (const [name, task] of packageOverrides) {
      if (REQUIRED_UNCACHED.includes(sharedTaskName(name)) && task.cache !== false) {
        cachedButShouldNotBe.push(name);
      }
    }
    expect(
      cachedButShouldNotBe,
      `These tasks must have "cache": false because they are either side-effectful ` +
        "(db operations, Docker, file deletion) or non-deterministic (tests). " +
        `Missing or cached: ${cachedButShouldNotBe.join(", ")}.`
    ).toEqual([]);
  });

  test("package overrides of a persistent task stay persistent", () => {
    const notPersistent = packageOverrides
      .filter(([name, task]) => turboJson.tasks[sharedTaskName(name)]?.persistent && task.persistent !== true)
      .map(([name]) => name);
    expect(notPersistent, `Restate "persistent": true in: ${notPersistent.join(", ")}.`).toEqual([]);
  });

  test("database tasks that build the package in their script depend on ^build", () => {
    for (const name of ["@formbricks/database#db:migrate:dev", "@formbricks/database#db:start"]) {
      expect(turboJson.tasks[name]?.dependsOn, `${name} must declare dependsOn ^build`).toContain("^build");
    }
  });

  test("db:seed declares DATABASE_URL so strict env mode does not strip it", () => {
    // Not a cache-key concern — db:seed is uncached. Env mode is strict, so anything the seed
    // script may read has to be declared; today it also loads ../../.env via dotenv, and this keeps
    // the task working if that wrapper ever goes away.
    const dbSeed = turboJson.tasks["db:seed"];
    expect(dbSeed?.env, "db:seed must declare an env array").toBeDefined();
    expect(dbSeed.env).toContain("DATABASE_URL");
  });

  test("no env var is global: each is declared on the tasks that read it", () => {
    // Env mode is strict, so globalEnv and globalPassThroughEnv reach every task in every package,
    // builds included. Both lists carried credentials (SEED_API_KEY, and the MIGRATE_ and SHADOW_
    // database URLs), so a build plugin in any package could read them (ENG-2322).
    expect(turboJson.globalEnv ?? [], "declare the var on the tasks that read it, not in globalEnv").toEqual(
      []
    );
    expect(
      turboJson.globalPassThroughEnv ?? [],
      "declare the var on the tasks that read it, not in globalPassThroughEnv"
    ).toEqual([]);
  });

  test.each([
    ["db:seed", ["SEED_API_KEY"]],
    ["db:migrate:deploy", ["MIGRATE_DATABASE_URL"]],
    ["db:migrate:dev", ["MIGRATE_DATABASE_URL", "SHADOW_DATABASE_URL"]],
    ["@formbricks/database#db:migrate:dev", ["MIGRATE_DATABASE_URL", "SHADOW_DATABASE_URL"]],
    ["db:setup", ["MIGRATE_DATABASE_URL", "SHADOW_DATABASE_URL"]],
    ["db:start", ["MIGRATE_DATABASE_URL", "SHADOW_DATABASE_URL"]],
    ["@formbricks/database#db:start", ["MIGRATE_DATABASE_URL", "SHADOW_DATABASE_URL"]],
    ["db:push", ["SHADOW_DATABASE_URL"]],
  ])("%s passes through the credential(s) that used to be global", (taskName, names) => {
    // Uncached tasks, so pass-through rather than env: a credential has no business in a task hash.
    // The pass-through keeps a shell-exported value (CI, a migration-only role) reaching them under
    // strict env mode. Most of these scripts also load ../../.env through dotenv; db:migrate:deploy
    // does not, and its DATABASE_URL fallback and ENCRYPTION_KEY were never declared on it.
    expect(turboJson.tasks[taskName]?.passThroughEnv, `${taskName} passThroughEnv`).toEqual(
      expect.arrayContaining(names)
    );
  });

  test("root files that shape build outputs are declared as globalDependencies", () => {
    const declared = turboJson.globalDependencies ?? [];
    const missing = REQUIRED_GLOBAL_DEPENDENCIES.filter((file) => !declared.includes(file));
    expect(
      missing,
      `These root files shape cached build outputs but are hashed by nothing: ${missing.join(", ")}. ` +
        "Add them to globalDependencies — package `inputs` are package-relative and cannot reach them."
    ).toEqual([]);
  });

  test("build task is cacheable (no cache: false)", () => {
    const buildTask = turboJson.tasks.build;
    expect(buildTask).toBeDefined();
    // build must NOT have cache: false — we want build outputs cached
    expect(buildTask.cache).toBeUndefined();
  });

  test("every build task that narrows inputs still starts from $TURBO_DEFAULT$", () => {
    // Without the $TURBO_DEFAULT$ sentinel, an `inputs` list of nothing but negations matches
    // nothing: Turbo hashes package.json alone and a source edit no longer busts the build cache,
    // so a cached artifact — including one holding a since-patched bug — replays forever.
    const missingSentinel = [
      ...Object.entries(turboJson.tasks),
      ...Object.entries(webTurboJson.tasks).map(
        ([name, task]) => [`apps/web/turbo.json#${name}`, task] as const
      ),
    ]
      .filter(([name]) => name.endsWith("build"))
      .filter(([, task]) => Array.isArray(task.inputs) && task.inputs.length > 0)
      .filter(([, task]) => !task.inputs!.includes("$TURBO_DEFAULT$"))
      .map(([name]) => name);

    expect(
      missingSentinel,
      `These build tasks declare inputs without "$TURBO_DEFAULT$": ${missingSentinel.join(", ")}. ` +
        "A negation-only inputs list hashes package.json and nothing else."
    ).toEqual([]);
  });

  test("the web build task repeats every input exclusion from the shared build task", () => {
    // Third instance of the same override trap (see turbo-build-env.test.ts): declaring `inputs` in
    // apps/web/turbo.json replaces the shared list, so an exclusion added to the root build task
    // would silently never reach the web build.
    const webInputs = webTurboJson.tasks.build?.inputs;
    if (!webInputs) return; // no override, nothing to drift

    const missing = (turboJson.tasks.build?.inputs ?? []).filter((p) => !webInputs.includes(p));
    expect(
      missing,
      `Shared build task declares input pattern(s) the web build task drops: ${missing.join(", ")}. ` +
        "apps/web/turbo.json tasks.build.inputs overrides the shared list, so it must repeat these."
    ).toEqual([]);
  });

  test("build task inputs exclude test files without excluding production source", () => {
    const inputs = turboJson.tasks.build?.inputs;
    expect(inputs, "build task must declare inputs to exclude test files from cache key").toBeDefined();

    const hasTestExclusion = inputs!.some((p) => p.startsWith("!") && p.includes("test"));
    expect(
      hasTestExclusion,
      "build.inputs must exclude test files (e.g. !**/*.test.*) so changing a test does not bust build cache"
    ).toBe(true);

    // `**/integration/**` reads like a test-harness pattern but also matches production source
    // (packages/types/integration/*, apps/web/lib/integration/*). Directory-name exclusions that
    // broad have to be scoped to the one package that owns the harness.
    expect(
      inputs!.filter((p) => p.startsWith("!") && p.includes("**/integration/")),
      "Exclude the integration-test harness from the owning package's turbo.json, not workspace-wide"
    ).toEqual([]);
  });
});
