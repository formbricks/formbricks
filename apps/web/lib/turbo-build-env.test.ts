import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Guards the coupling between next.config.mjs and the web build task (see ENG-1663): every env var
// read in next.config.mjs shapes the build output, so it must be part of Turborepo's cache key. A
// var that is missing from the web build task's `env` (or filed under `passThroughEnv`) makes
// Turborepo — the local cache and the CI build-output cache alike — replay stale builds when the
// var's value changes.
//
// Web-only vars live in apps/web/turbo.json (ENG-1682) so that changing one does not bust every
// package's build cache, and so that editing them does not touch the root turbo.json, which is a
// `globalDependencies` entry and therefore invalidates the whole graph.
//
// The load-bearing detail: Turbo resolves a package config's task against the root task **per key
// and without merging list values**. `env` and `passThroughEnv` declared in apps/web/turbo.json
// therefore REPLACE the root `build` lists rather than extending them — anything the shared task
// declares has to be repeated in the web task or the web build silently loses it. The superset
// tests below are what keep that from regressing.
//
// Precedence per key, highest first: apps/web/turbo.json `build` → root `@formbricks/web#build` →
// root `build`. Verified empirically against turbo 2.9.14 with
// `turbo run build --dry=json --filter=@formbricks/web`: a root `@formbricks/web#build` override
// beats the shared task but loses to the package config, and it applies per key, so it still supplies
// any key the package config omits.

const here = path.dirname(fileURLToPath(import.meta.url));
const nextConfigPath = path.resolve(here, "..", "next.config.mjs");
const repoRoot = path.resolve(here, "..", "..", "..");
const rootTurboJsonPath = path.join(repoRoot, "turbo.json");
const webTurboJsonPath = path.join(repoRoot, "apps", "web", "turbo.json");

// Matches `process.env.X` and `process.env["X"]`/`process.env['X']`. Destructuring
// (`const { X } = process.env`) is intentionally not detected — next.config.mjs must read env vars
// directly (see the note in that file) so this guardrail stays reliable.
const getProcessEnvReads = (source: string): string[] => {
  const reads = new Set<string>();
  const pattern = /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\])/g;
  for (const match of source.matchAll(pattern)) {
    reads.add(match[1] ?? match[2]);
  }
  return [...reads].sort();
};

interface TaskConfig {
  env?: string[];
  passThroughEnv?: string[];
}

const readTasks = (filePath: string): Record<string, TaskConfig> =>
  (JSON.parse(fs.readFileSync(filePath, "utf-8")) as { tasks?: Record<string, TaskConfig> }).tasks ?? {};

describe("web build env stays in sync with next.config.mjs", () => {
  const nextConfigSource = fs.readFileSync(nextConfigPath, "utf-8");
  const rootTasks = readTasks(rootTurboJsonPath);
  const webTasks = readTasks(webTurboJsonPath);

  const sharedBuildTask = rootTasks.build ?? {};

  // Resolved per key rather than per task, matching Turbo (see the precedence note above): picking a
  // whole task object would report an empty list for any key the package config happens to omit.
  const resolveWebBuild = (key: keyof TaskConfig): string[] =>
    webTasks.build?.[key] ?? rootTasks["@formbricks/web#build"]?.[key] ?? sharedBuildTask[key] ?? [];

  const webBuildEnv = resolveWebBuild("env");
  const webPassThroughEnv = resolveWebBuild("passThroughEnv");
  const sharedBuildEnv = sharedBuildTask.env ?? [];
  const sharedPassThroughEnv = sharedBuildTask.passThroughEnv ?? [];

  // Credential-bearing vars the shared build task must not hand to every package build: database,
  // Redis and SAML URLs, storage keys, encryption key, AuthZed's system key and token, and the OTLP
  // exporter headers (which can carry an authorization token). Web's full runtime env keeps them for
  // its build; @formbricks/database#build and #generate declare DATABASE_URL in their own env.
  const SHARED_BUILD_CREDENTIALS = [
    "AUTHZED_SYSTEM_KEY",
    "AUTHZED_TOKEN",
    "DATABASE_URL",
    "ENCRYPTION_KEY",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "REDIS_URL",
    "S3_ACCESS_KEY",
    "S3_SECRET_KEY",
    "SAML_DATABASE_URL",
  ];

  test("every process.env read in next.config.mjs is hashed by the web build task", () => {
    const reads = getProcessEnvReads(nextConfigSource);
    expect(reads.length).toBeGreaterThan(0);

    const missing = reads.filter((name) => !webBuildEnv.includes(name));
    expect(
      missing,
      `next.config.mjs reads env var(s) not hashed by the web build task: ${missing.join(", ")}. ` +
        "Add them to apps/web/turbo.json tasks.build.env (NOT passThroughEnv), or cached builds go stale."
    ).toEqual([]);
  });

  test("changes to the configured signup domains invalidate cached build validation", () => {
    expect(webBuildEnv).toContain("IS_FORMBRICKS_CLOUD");
    expect(webBuildEnv).toContain("SIGNUP_BLOCKED_DOMAINS");
  });

  test("no var is listed in both env and passThroughEnv in the web build task", () => {
    const overlap = webBuildEnv.filter((name) => webPassThroughEnv.includes(name));
    expect(overlap).toEqual([]);
  });

  test("the web build task repeats every hashed env var from the shared build task", () => {
    // Turbo overrides rather than merges, so a var only on the shared task is NOT part of the web
    // build's cache key.
    const missing = sharedBuildEnv.filter((name) => !webBuildEnv.includes(name));
    expect(
      missing,
      `Shared build task hashes env var(s) the web build task drops: ${missing.join(", ")}. ` +
        "apps/web/turbo.json tasks.build.env overrides the shared list, so it must repeat these."
    ).toEqual([]);
  });

  test("the web build task repeats every passThroughEnv var from the shared build task", () => {
    // Same override trap, with a sharper failure mode: env mode is strict, so a var missing here is
    // stripped from the web build's environment entirely and the build fails or misconfigures.
    const missing = sharedPassThroughEnv.filter((name) => !webPassThroughEnv.includes(name));
    expect(
      missing,
      `Shared build task passes through var(s) the web build task drops: ${missing.join(", ")}. ` +
        "apps/web/turbo.json tasks.build.passThroughEnv overrides the shared list, so it must repeat these."
    ).toEqual([]);
  });

  test("the shared build task hashes only vars that are not web-specific", () => {
    // A web-only var on the shared task busts every package's build cache when it changes. Which
    // vars are genuinely shared is a judgement call, so this pins the reviewed set explicitly.
    expect([...sharedBuildEnv].sort((a, b) => a.localeCompare(b))).toEqual(["NODE_ENV", "S3_ENDPOINT_URL"]);
  });

  test("the shared build task passes through only non-credential vars shared by package builds", () => {
    // Strict env mode makes this list the allowlist handed to every package build that inherits the
    // shared task. Credentials belong on the tasks that need them: @formbricks/database#build and
    // #generate declare DATABASE_URL in their own env, and apps/web/turbo.json repeats the web
    // build's full runtime env. Pinning the reviewed set here keeps a credential from creeping back
    // into every package build (ENG-2322).
    expect([...sharedPassThroughEnv].sort()).toEqual([
      "AUTHZED_CONSISTENCY",
      "AUTHZED_ENABLED",
      "AUTHZED_ENDPOINT",
      "AUTHZED_INSECURE",
      "BETTER_AUTH_TRUSTED_ORIGINS",
      "DEBUG",
      "ENVIRONMENT",
      "FORMBRICKS_UPGRADE_MODE",
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "LOG_LEVEL",
      "MCP_DCR_ALLOWED_REDIRECT_URIS",
      "MCP_OAUTH_JWKS_URL",
      "NEXT_PHASE",
      "NEXT_RUNTIME",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_PROTOCOL",
      "OTEL_LOGS_ENABLED",
      "OTEL_RESOURCE_ATTRIBUTES",
      "OTEL_SERVICE_NAME",
      "OTEL_TRACES_SAMPLER",
      "OTEL_TRACES_SAMPLER_ARG",
      "PROMETHEUS_ENABLED",
      "PROMETHEUS_EXPORTER_PORT",
      "REDIS_TLS_CA",
      "S3_BUCKET_NAME",
      "S3_FORCE_PATH_STYLE",
      "S3_REGION",
      "SURVEY_VISIBILITY_FORCE_DISABLED",
      "SURVEY_WORKSPACE_LIMIT",
      "TELEMETRY_DISABLED",
      "VERSION",
      "npm_package_version",
    ]);
  });

  test("credential-bearing vars stay off the shared build task and on the tasks that need them", () => {
    const leaked = SHARED_BUILD_CREDENTIALS.filter((name) => sharedPassThroughEnv.includes(name));
    expect(
      leaked,
      `The shared build task hands credential-bearing var(s) to every package build: ${leaked.join(", ")}. ` +
        "Declare them only on the tasks that need them (ENG-2322)."
    ).toEqual([]);

    for (const name of SHARED_BUILD_CREDENTIALS) {
      expect(
        webPassThroughEnv,
        `@formbricks/web#build must keep passing through ${name} — strict env mode strips it from ` +
          "the web build otherwise (apps/web/turbo.json tasks.build.passThroughEnv)."
      ).toContain(name);
    }

    // A `pkg#build` (or `pkg#build:dev`) entry in the root turbo.json, or `build` / `build:dev` in a
    // package turbo.json, replaces the shared task's `env` and `passThroughEnv` when it declares
    // them, so a credential re-added there escapes the check above. Package dirs are the
    // pnpm-workspace.yaml globs. Web keeps every credential and the database package only
    // DATABASE_URL; a wildcard entry fails outright, since it can match any credential.
    const BUILD_TASK = /^build(:dev)?$/;
    const workspaceDirs = ["apps", "packages"].flatMap((root) =>
      fs
        .readdirSync(path.join(repoRoot, root), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(root, entry.name))
    );
    const buildOverrides: [string, TaskConfig | undefined][] = [
      ...Object.entries(rootTasks).filter(([name]) => BUILD_TASK.test(name.split("#")[1] ?? "")),
      ...[...workspaceDirs, "docker"]
        .map((dir) => path.join(dir, "turbo.json"))
        .filter((relPath) => fs.existsSync(path.join(repoRoot, relPath)))
        .flatMap((relPath) =>
          Object.entries(readTasks(path.join(repoRoot, relPath)))
            .filter(([name]) => BUILD_TASK.test(name))
            .map(([name, task]): [string, TaskConfig] => [`${relPath} ${name}`, task])
        ),
    ];
    const allowedCredentials = (owner: string): string[] => {
      if (owner.startsWith("@formbricks/web#") || owner.startsWith(path.join("apps", "web", "turbo.json")))
        return SHARED_BUILD_CREDENTIALS;
      if (owner.startsWith("@formbricks/database#")) return ["DATABASE_URL"];
      return [];
    };
    for (const [owner, task] of buildOverrides) {
      const declared = [...(task?.env ?? []), ...(task?.passThroughEnv ?? [])];
      const allowed = allowedCredentials(owner);
      expect(
        declared.filter(
          (name) => name.includes("*") || (SHARED_BUILD_CREDENTIALS.includes(name) && !allowed.includes(name))
        ),
        `${owner} hands credential-bearing or wildcard var(s) to a package build (ENG-2322)`
      ).toEqual([]);
    }

    for (const taskName of ["@formbricks/database#build", "@formbricks/database#generate"]) {
      expect(
        rootTasks[taskName]?.env,
        `${taskName} must declare DATABASE_URL in its env — strict env mode strips it from the ` +
          "Prisma client build/generation otherwise."
      ).toContain("DATABASE_URL");
    }
  });
});
