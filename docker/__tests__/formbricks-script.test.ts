import {
  getDotenvValue,
  readExistingPostgresPassword,
  renderDockerCompose,
  writeGeneratedEnvFile,
} from "./__mocks__/formbricks-script-setup";
import { load } from "js-yaml";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  createTempDir,
  dockerComposeTemplatePath,
  dockerComposeTest,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  getRenderedServiceEnvironment,
  getServiceBlock,
} from "./formbricks-script-helpers";

describe("docker/docker-compose.yml Cube configuration", () => {
  test("disables external pre-aggregations by default while allowing an operator override", () => {
    const composeContents = readFileSync(dockerComposeTemplatePath, "utf8");
    const cubeBlock = getServiceBlock(composeContents, "cube");

    expect(cubeBlock).toContain("      CUBEJS_EXTERNAL_DEFAULT: ${CUBEJS_EXTERNAL_DEFAULT:-false}");
  });

  test("every deployment runs the image docker/cube-image publishes, with no shell command", () => {
    const readRepoFile = (path: string) =>
      readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");
    const { dependencies } = JSON.parse(readRepoFile("docker/cube-image/package.json")) as {
      dependencies: Record<string, string>;
    };
    const cubeVersion = dependencies["@cubejs-backend/server"];
    const tag = `${cubeVersion}-${readRepoFile("docker/cube-image/REVISION").trim()}`;
    type TCubeService = { command?: unknown; image?: string };
    const compose = load(readFileSync(dockerComposeTemplatePath, "utf8")) as {
      services?: Record<string, TCubeService>;
    };
    const devCompose = load(readRepoFile("docker-compose.dev.yml")) as {
      services?: Record<string, TCubeService>;
    };
    type TChartCube = { cube?: { image?: { repository?: string; tag?: string } } };
    const chartValues = load(readRepoFile("charts/formbricks/values.yaml")) as TChartCube;
    const envoyDefaults = load(readRepoFile("charts/formbricks/defaults/02-envoy.yaml")) as TChartCube;

    expect(compose.services?.cube?.image).toBe(`ghcr.io/formbricks/cube:${tag}`);
    expect(chartValues.cube?.image).toMatchObject({ repository: "ghcr.io/formbricks/cube", tag });
    expect(envoyDefaults.cube?.image).toMatchObject({ repository: "ghcr.io/formbricks/cube", tag });
    // The v3 contract job pulls a published Cube, so its pin may trail the bundled tag (a bump PR can't
    // pull a tag cube-image.yml publishes only from main), but it stays digest-pinned and never ahead.
    const ciPin = /ghcr\.io\/formbricks\/cube:(\d+)\.(\d+)\.(\d+)-(\d+)@sha256:[a-f0-9]{64}\}/.exec(
      readRepoFile("scripts/start-cube-ci.sh")
    );
    expect(ciPin).not.toBeNull();
    const toParts = (parts: string[]): number[] => parts.map(Number);
    const ciParts = toParts(ciPin?.slice(1) ?? []);
    const bundledParts = toParts(tag.split(/[.-]/));
    const firstDiff = ciParts.findIndex((part, i) => part !== bundledParts[i]);
    expect(firstDiff === -1 || ciParts[firstDiff] < bundledParts[firstDiff]).toBe(true);
    // Dev mode needs the embedded Cube Store only upstream ships, so dev runs upstream at the same version.
    expect(devCompose.services?.cube?.image).toBe(`cubejs/cube:v${cubeVersion}`);
    // The image has no shell and its entrypoint is node, so a `sh -c` command fails with "Cannot find
    // module '/cube/conf/sh'". The image's own CMD starts Cube.
    expect(compose.services?.cube?.command).toBeUndefined();
  });
});

describe("docker/docker-compose.yml Hub worker configuration", () => {
  dockerComposeTest("runs the worker with the same image, database, and migration gate as Hub", () => {
    const config = renderDockerCompose("POSTGRES_PASSWORD=test-password\n");
    const hub = config.services.hub;
    const hubMigrate = config.services["hub-migrate"];
    const hubWorker = config.services["hub-worker"];

    expect(hubWorker, "the hub-worker service is missing from docker-compose.yml").toBeTypeOf("object");
    expect(hubWorker.image).toBe(hub.image);
    expect(hubWorker.image).toBe(hubMigrate.image);
    expect(hubWorker.entrypoint).toEqual(["/app/hub-worker"]);
    expect(hubWorker.restart).toBe("always");
    expect(hubWorker.ports ?? []).toEqual([]);
    expect(hubWorker.healthcheck).toEqual({ disable: true });
    expect(hubWorker.depends_on).toMatchObject({
      "hub-migrate": { condition: "service_completed_successfully" },
      postgres: { condition: "service_healthy" },
    });
    expect(hubWorker.depends_on).not.toHaveProperty("hub");
    expect(getRenderedServiceEnvironment(config, "hub-worker").DATABASE_URL).toBe(
      getRenderedServiceEnvironment(config, "hub").DATABASE_URL
    );
    expect(getRenderedServiceEnvironment(config, "hub-worker")).not.toHaveProperty("API_KEY");
  });

  dockerComposeTest("applies Hub image and database overrides to the API, migration, and worker", () => {
    const hubDatabaseUrl = "postgresql://hub:secret@database.example.com:5432/hub?sslmode=require";
    const config = renderDockerCompose(
      `POSTGRES_PASSWORD=test-password
HUB_DATABASE_URL=${hubDatabaseUrl}
HUB_IMAGE_REF=:0.8.5
TAXONOMY_SERVICE_URL=http://taxonomy:8000
TAXONOMY_SERVICE_TOKEN=test-taxonomy-token
HUB_INTERNAL_API_TOKEN=test-hub-internal-token
`
    );

    for (const serviceName of ["hub", "hub-migrate", "hub-worker"]) {
      expect(config.services[serviceName].image).toBe("ghcr.io/formbricks/hub:0.8.5");
      expect(getRenderedServiceEnvironment(config, serviceName).DATABASE_URL).toBe(hubDatabaseUrl);
    }

    const hubEnvironment = getRenderedServiceEnvironment(config, "hub");
    const workerEnvironment = getRenderedServiceEnvironment(config, "hub-worker");
    for (const variableName of ["TAXONOMY_SERVICE_URL", "TAXONOMY_SERVICE_TOKEN", "HUB_INTERNAL_API_TOKEN"]) {
      expect(workerEnvironment[variableName]).toBe(hubEnvironment[variableName]);
    }
  });
});

describe("Docker self-hosting credentials", () => {
  dockerComposeTest("rejects a missing PostgreSQL password", () => {
    expect(() => renderDockerCompose("")).toThrow(/POSTGRES_PASSWORD.*missing a value/);
  });

  dockerComposeTest("renders a URL-safe PostgreSQL password into every bundled database client", () => {
    const password = "url-safe-password";
    const config = renderDockerCompose(`POSTGRES_PASSWORD=${password}\n`);
    const formbricksDatabaseUrl = `postgresql://postgres:${password}@postgres:5432/formbricks?schema=public`;
    const hubDatabaseUrl = `postgresql://postgres:${password}@postgres:5432/formbricks?sslmode=disable`;
    const postgresAdminUrl = `postgresql://postgres:${password}@postgres:5432/postgres?sslmode=disable`;

    expect(getRenderedServiceEnvironment(config, "postgres").POSTGRES_PASSWORD).toBe(password);
    expect(getRenderedServiceEnvironment(config, "authzed-db-bootstrap").POSTGRES_ADMIN_URL).toBe(
      postgresAdminUrl
    );
    expect(getRenderedServiceEnvironment(config, "formbricks-migrate").DATABASE_URL).toBe(
      formbricksDatabaseUrl
    );
    expect(getRenderedServiceEnvironment(config, "formbricks").DATABASE_URL).toBe(formbricksDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "authzed-ops").DATABASE_URL).toBe(formbricksDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "authzed-initialize").DATABASE_URL).toBe(
      formbricksDatabaseUrl
    );
    expect(getRenderedServiceEnvironment(config, "hub-migrate").DATABASE_URL).toBe(hubDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "hub").DATABASE_URL).toBe(hubDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "hub-worker").DATABASE_URL).toBe(hubDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "cube").CUBEJS_DB_PASS).toBe(password);
  });

  // Upgrade preparation runs the app's migrations in authzed-ops, and the 6.3 copy of legacy two-factor
  // setups reads these keys: a placeholder there stops the preparation of every install with one to copy.
  dockerComposeTest(
    "gives authzed-ops the app's encryption key and auth secrets, from .env and the shell",
    () => {
      const fromEnvFile = renderDockerCompose(
        "POSTGRES_PASSWORD=password\nENCRYPTION_KEY=env-encryption-key\nBETTER_AUTH_SECRET=env-auth-secret\nNEXTAUTH_SECRET=env-legacy-secret\n"
      );
      const shellKeys = {
        ENCRYPTION_KEY: "shell-encryption-key",
        BETTER_AUTH_SECRET: "shell-auth-secret",
        NEXTAUTH_SECRET: "shell-legacy-secret",
      };
      const fromShell = renderDockerCompose("POSTGRES_PASSWORD=password\n", shellKeys);
      const cases = [
        {
          config: fromEnvFile,
          keys: {
            ENCRYPTION_KEY: "env-encryption-key",
            BETTER_AUTH_SECRET: "env-auth-secret",
            NEXTAUTH_SECRET: "env-legacy-secret",
          },
        },
        { config: fromShell, keys: shellKeys },
      ];

      for (const { config, keys } of cases) {
        for (const serviceName of ["formbricks", "authzed-ops"]) {
          expect(getRenderedServiceEnvironment(config, serviceName)).toMatchObject(keys);
        }
        const ops = getRenderedServiceEnvironment(config, "authzed-ops");
        expect(ops.CUBEJS_API_SECRET).toBe("authzed-ops-unused");
        expect(ops.REDIS_URL).toBe("redis://localhost");
      }
    }
  );

  dockerComposeTest("renders encoded connection URLs while retaining the raw PostgreSQL password", () => {
    const rawPassword = "legacy:p@ss/word?#";
    const encodedPassword = "legacy%3Ap%40ss%2Fword%3F%23";
    const config = renderDockerCompose(
      `POSTGRES_PASSWORD=${rawPassword}\nPOSTGRES_PASSWORD_URL_ENCODED=${encodedPassword}\n`
    );
    const formbricksDatabaseUrl = `postgresql://postgres:${encodedPassword}@postgres:5432/formbricks?schema=public`;
    const hubDatabaseUrl = `postgresql://postgres:${encodedPassword}@postgres:5432/formbricks?sslmode=disable`;
    const postgresAdminUrl = `postgresql://postgres:${encodedPassword}@postgres:5432/postgres?sslmode=disable`;

    expect(getRenderedServiceEnvironment(config, "postgres").POSTGRES_PASSWORD).toBe(rawPassword);
    expect(getRenderedServiceEnvironment(config, "authzed-db-bootstrap").POSTGRES_ADMIN_URL).toBe(
      postgresAdminUrl
    );
    expect(getRenderedServiceEnvironment(config, "formbricks-migrate").DATABASE_URL).toBe(
      formbricksDatabaseUrl
    );
    expect(getRenderedServiceEnvironment(config, "formbricks").DATABASE_URL).toBe(formbricksDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "authzed-ops").DATABASE_URL).toBe(formbricksDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "authzed-initialize").DATABASE_URL).toBe(
      formbricksDatabaseUrl
    );
    expect(getRenderedServiceEnvironment(config, "hub-migrate").DATABASE_URL).toBe(hubDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "hub").DATABASE_URL).toBe(hubDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "hub-worker").DATABASE_URL).toBe(hubDatabaseUrl);
    expect(getRenderedServiceEnvironment(config, "cube").CUBEJS_DB_PASS).toBe(rawPassword);
  });

  test("writes generated credentials to a private local environment file", () => {
    const tempDir = createTempDir();
    const envPath = join(tempDir, ".env");
    const secondEnvPath = join(tempDir, ".env.second");

    writeGeneratedEnvFile(envPath);
    writeGeneratedEnvFile(secondEnvPath);

    const envContents = readFileSync(envPath, "utf8");
    const secondEnvContents = readFileSync(secondEnvPath, "utf8");
    const serializedPostgresPassword = getDotenvValue(envContents, "POSTGRES_PASSWORD");
    const serializedSecondPostgresPassword = getDotenvValue(secondEnvContents, "POSTGRES_PASSWORD");
    const postgresPassword = serializedPostgresPassword.slice(1, -1);
    const secondPostgresPassword = serializedSecondPostgresPassword.slice(1, -1);

    expect(serializedPostgresPassword).toMatch(/^"[a-f0-9]{64}"$/);
    expect(serializedSecondPostgresPassword).toMatch(/^"[a-f0-9]{64}"$/);
    expect(envContents).toContain(`POSTGRES_PASSWORD_URL_ENCODED=${postgresPassword}`);
    expect(envContents).toMatch(/^HUB_API_KEY=[a-f0-9]{64}$/m);
    expect(envContents).toMatch(/^CUBEJS_API_SECRET=[a-f0-9]{64}$/m);
    expect(envContents).toMatch(/^AUTHZED_TOKEN=[a-f0-9]{64}$/m);
    expect(envContents).toMatch(/^AUTHZED_DATABASE_PASSWORD=[a-f0-9]{64}$/m);
    expect(envContents).toContain(`
CUBEJS_JWT_ISSUER=formbricks-web
CUBEJS_JWT_AUDIENCE=formbricks-cube
`);
    expect(secondPostgresPassword).not.toBe(postgresPassword);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    expect(statSync(secondEnvPath).mode & 0o777).toBe(0o600);
  });

  test("leaves the existing password empty when no deployment artifacts exist", () => {
    const tempDir = createTempDir();

    expect(readExistingPostgresPassword(join(tempDir, ".env"), join(tempDir, "docker-compose.yml"))).toBe("");
  });

  test("reuses sudo Docker Compose access selected by installer preflight", () => {
    const tempDir = createTempDir();
    const binPath = join(tempDir, "bin");
    const dockerPath = join(binPath, "docker");
    const sudoPath = join(binPath, "sudo");
    const callLogPath = join(tempDir, "docker-calls.log");
    const envPath = join(tempDir, ".env");
    const composePath = join(tempDir, "docker-compose.yml");

    mkdirSync(binPath);
    writeFileSync(envPath, "POSTGRES_PASSWORD=legacy-password\n");
    writeFileSync(composePath, "services:\n  postgres:\n    image: pgvector/pgvector:pg18\n");
    writeFileSync(
      dockerPath,
      `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$FORMBRICKS_DOCKER_CALL_LOG"
exit 1
`
    );
    writeFileSync(
      sudoPath,
      `#!/bin/sh
printf 'sudo %s\\n' "$*" >> "$FORMBRICKS_DOCKER_CALL_LOG"
if [ "$1 $2" = "docker info" ]; then
  exit 0
fi
if [ "$1 $2 $3" = "docker compose version" ]; then
  exit 0
fi
if [ "$1 $2" = "docker compose" ]; then
  printf '%s' '{"services":{"postgres":{"environment":{"POSTGRES_PASSWORD":"legacy-password"}}}}'
  exit 0
fi
exit 1
`
    );
    chmodSync(dockerPath, 0o755);
    chmodSync(sudoPath, 0o755);

    const recoveredPassword = execFileSync(
      "bash",
      [
        "-c",
        'source "$1"; configure_formbricks_docker_command; run_formbricks_docker_compose version >/dev/null; read_existing_postgres_password "$2" "$3"',
        "bash",
        formbricksScriptPath,
        envPath,
        composePath,
      ],
      {
        encoding: "utf8",
        env: getDockerComposeProcessEnv({
          FORMBRICKS_DOCKER_CALL_LOG: callLogPath,
          PATH: `${binPath}:${process.env.PATH ?? ""}`,
        }),
      }
    );
    const callLog = readFileSync(callLogPath, "utf8");

    expect(recoveredPassword).toBe("legacy-password");
    expect(callLog).toContain("docker info");
    expect(callLog).toContain("sudo docker info");
    expect(callLog).toContain("sudo docker compose version");
    expect(callLog).toContain("sudo docker compose --env-file");
  });
});
