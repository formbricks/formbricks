import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/** Fixtures and runners the `docker/formbricks.sh` suites share. Each suite removes its temp dirs with `removeTempDirs`. */

export const formbricksScriptPath = fileURLToPath(new URL("../formbricks.sh", import.meta.url));

export const dockerComposeTemplatePath = fileURLToPath(new URL("../docker-compose.yml", import.meta.url));

const tempDirs: string[] = [];

const dockerComposeOverrideKeys = [
  "POSTGRES_PASSWORD",
  "POSTGRES_PASSWORD_URL_ENCODED",
  "HUB_DATABASE_URL",
  "HUB_IMAGE_REF",
  "TAXONOMY_SERVICE_URL",
  "TAXONOMY_SERVICE_TOKEN",
  "HUB_INTERNAL_API_TOKEN",
  "CUBEJS_DB_PASS",
  "AUTHZED_TOKEN",
  "AUTHZED_DATABASE_PASSWORD",
  "AUTHZED_ENDPOINT",
  "AUTHZED_SYSTEM_KEY",
  "FORMBRICKS_UNSET_PASSWORD_SENTINEL",
  // Compose prefers a shell value over .env, so one exported on the developer's machine would win over a fixture's.
  "EMAIL_VERIFICATION_DISABLED",
  "PASSWORD_RESET_DISABLED",
  "REDIS_URL",
  "ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "NEXTAUTH_SECRET",
  // These pick the project's files, so one exported on the developer's machine would render their project instead.
  "COMPOSE_FILE",
  "COMPOSE_ENV_FILES",
  "COMPOSE_PROFILES",
  "COMPOSE_PROJECT_NAME",
  // Set, it makes Compose skip the fixture's .env, so a required variable fails the render first.
  "COMPOSE_DISABLE_ENV_FILE",
];

export const dockerComposeTestTimeout = 30_000;

// Runs update_formbricks as on a host without IPv6, so its commands do not depend on the machine running the test.
// The IPv6 network step has its own tests (ENG-3897).
export const updateFormbricksWithoutIpv6 = 'source "$1"; host_has_ipv6() { return 1; }; update_formbricks';

export const dockerComposeTest = (name: string, testFunction: () => void): void => {
  test(name, testFunction, dockerComposeTestTimeout);
};

export type RenderedDockerComposeConfig = {
  services: Record<
    string,
    {
      depends_on?: Record<string, { condition?: string }>;
      entrypoint?: string[];
      environment?: Record<string, string>;
      healthcheck?: { disable?: boolean };
      image?: string;
      ports?: unknown[];
      restart?: string;
    }
  >;
};

export const createTempDir = (): string => {
  const tempDir = mkdtempSync(join(tmpdir(), "formbricks-script-"));
  tempDirs.push(tempDir);
  return tempDir;
};

export const getDockerComposeProcessEnv = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
  const environment = { ...process.env };

  for (const key of dockerComposeOverrideKeys) {
    delete environment[key];
  }

  for (const key of Object.keys(environment)) {
    if (/^(SENTIMENT|EMOTIONS|TRANSLATION|EMBEDDING)_/.test(key)) {
      delete environment[key];
    }
  }

  return { ...environment, ...overrides };
};

export const runDockerCompose = (args: string[], environment: NodeJS.ProcessEnv = {}): string => {
  const result = spawnSync("docker", ["compose", ...args], {
    encoding: "utf8",
    env: getDockerComposeProcessEnv(environment),
    timeout: 20_000,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `Docker Compose exited with status ${result.status}`);
  }

  return result.stdout;
};

export const withRequiredComposeEnv = (envContents: string): string => {
  const requiredValues = [
    ["AUTHZED_TOKEN", "test-authzed-token"],
    ["AUTHZED_DATABASE_PASSWORD", "test-authzed-database-password"],
  ];
  const missingValues = requiredValues
    .filter(([key]) => !new RegExp(`^${key}=`, "m").test(envContents))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  return [envContents.trimEnd(), missingValues].filter(Boolean).join("\n") + "\n";
};

export const getRenderedServiceEnvironment = (
  config: RenderedDockerComposeConfig,
  serviceName: string
): Record<string, string> => {
  const environment = config.services[serviceName]?.environment;

  expect(environment).toBeDefined();
  return environment ?? {};
};

export const getServiceBlock = (composeContents: string, serviceName: string): string => {
  const lines = composeContents.split("\n");
  const startIndex = lines.findIndex((line) => line === `  ${serviceName}:`);

  expect(startIndex).toBeGreaterThanOrEqual(0);

  const endIndex = lines.findIndex((line, index) => index > startIndex && /^ {2}[A-Za-z0-9_-]+:/.test(line));

  return lines.slice(startIndex, endIndex === -1 ? undefined : endIndex).join("\n");
};

export const removeTempDirs = (): void => {
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
};

export const writeDockerComposeTemplate = (): string => {
  const tempDir = createTempDir();
  const composePath = join(tempDir, "docker-compose.yml");

  writeFileSync(composePath, readFileSync(dockerComposeTemplatePath, "utf8"));

  return composePath;
};

export const writeDockerComposeFixture = (envContents: string): { composePath: string; envPath: string } => {
  const composePath = writeDockerComposeTemplate();
  const envPath = join(dirname(composePath), ".env");

  writeFileSync(envPath, withRequiredComposeEnv(envContents));

  return { composePath, envPath };
};

export const renderDockerCompose = (
  envContents: string,
  processEnvironment: NodeJS.ProcessEnv = {}
): RenderedDockerComposeConfig => {
  const { composePath, envPath } = writeDockerComposeFixture(envContents);

  return JSON.parse(
    runDockerCompose(
      [
        "--env-file",
        envPath,
        "--profile",
        "authzed-ops",
        "-f",
        composePath,
        "--project-directory",
        dirname(composePath),
        "config",
        "--format",
        "json",
      ],
      processEnvironment
    )
  ) as RenderedDockerComposeConfig;
};
