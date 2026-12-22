import { migrateAuthzedOpsEnvironment } from "./__mocks__/formbricks-authzed-ops-migration-setup";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  appSecrets,
  asReleased62,
  authzedOps62Head,
  backupSuffix,
  template,
  upgradeNoteUrl,
  withOneClickSecrets,
  writeCompose,
} from "./authzed-ops-fixtures";
import {
  type RenderedDockerComposeConfig,
  dockerComposeTestTimeout,
  getRenderedServiceEnvironment,
  getServiceBlock,
  runDockerCompose,
  withRequiredComposeEnv,
} from "./formbricks-script-helpers";

describe("docker/formbricks.sh authzed-ops environment migration (ENG-1825)", () => {
  const renderComposeFile = (composePath: string): RenderedDockerComposeConfig =>
    JSON.parse(
      runDockerCompose([
        "--profile",
        "authzed-ops",
        "-f",
        composePath,
        "--project-directory",
        dirname(composePath),
        "config",
        "--format",
        "json",
      ])
    ) as RenderedDockerComposeConfig;

  test("rewrites a 6.2 authzed-ops to the 6.3 service, keeps a backup with the file's mode, and is idempotent", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);
    const directory = dirname(composePath);

    const first = migrateAuthzedOpsEnvironment(composePath);

    expect(first.status).toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe(template());
    expect(readFileSync(`${composePath}${backupSuffix}`, "utf8")).toBe(original);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(statSync(`${composePath}${backupSuffix}`).mode & 0o777).toBe(0o600);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
    expect(first.validations).toBe(
      `[${directory}] docker compose config\n[${directory}] docker compose --profile authzed-ops config formbricks authzed-ops\n`
    );
    // authzed-initialize has the same shape with its own placeholder, and keeps it.
    const initialize = getServiceBlock(readFileSync(composePath, "utf8"), "authzed-initialize");
    expect(initialize).toBe(getServiceBlock(original, "authzed-initialize"));
    expect(initialize).toContain("<<: *formbricks-database");
    expect(initialize).toContain("ENCRYPTION_KEY: authzed-initialize-unused");

    const second = migrateAuthzedOpsEnvironment(composePath);

    expect(second.status).toBe(0);
    expect(second.stdout).toBe("");
    expect(second.validations).toBe("");
    expect(readFileSync(composePath, "utf8")).toBe(template());
    expect(readFileSync(`${composePath}${backupSuffix}`, "utf8")).toBe(original);
  });

  test("touches only authzed-ops, at the file's own indentation", () => {
    const service = (name: string, header: string) => `    ${name}:
        image: ghcr.io/formbricks/formbricks:latest
${header}            REDIS_URL: redis://localhost
`;
    const head62 = `        environment:
            <<: *formbricks-database
            ENCRYPTION_KEY: authzed-ops-unused
`;
    const anchors = `x-formbricks-database: &formbricks-database
    DATABASE_URL: postgresql://postgres@postgres/formbricks
x-environment: &environment
    environment: &app-environment
        ENCRYPTION_KEY: app-key
`;
    const head63 = `        # Upgrade preparation (\`--entrypoint formbricks-authzed-prepare\`) runs the app's database migrations, and
        # the 6.3 copy of legacy two-factor setups reads ENCRYPTION_KEY and the auth secret. This service therefore
        # takes the app's own environment and .env; only the values below override it.
        env_file:
            - path: .env
              required: false
        environment:
            <<: *app-environment
`;
    const composePath = writeCompose(
      `${anchors}services:\n${service("authzed-initialize", head62)}${service("authzed-ops", head62)}`
    );

    expect(migrateAuthzedOpsEnvironment(composePath).status).toBe(0);

    expect(readFileSync(composePath, "utf8")).toBe(
      `${anchors}services:\n${service("authzed-initialize", head62)}${service("authzed-ops", head63)}`
    );
  });

  test.each([
    ["the one-click installer's literal secrets", true],
    ["secrets in .env", false],
  ])(
    "gives a 6.2 authzed-ops the app's encryption key, auth secrets and .env, from %s",
    (_name, oneClick) => {
      const original = asReleased62(template());
      const composePath = writeCompose(oneClick ? withOneClickSecrets(original) : original);
      const envFromSecrets = Object.entries(appSecrets)
        .map(([name, value]) => `${name}=${value}\n`)
        .join("");
      writeFileSync(
        join(dirname(composePath), ".env"),
        // SMTP_HOST is not in x-environment, so only the env_file entry brings it into a container.
        withRequiredComposeEnv(
          `POSTGRES_PASSWORD=password\nSMTP_HOST=smtp.example.com\n${oneClick ? "" : envFromSecrets}`
        )
      );

      // The 6.2 service is the broken one this step exists for.
      expect(
        getRenderedServiceEnvironment(renderComposeFile(composePath), "authzed-ops").ENCRYPTION_KEY
      ).toBe("authzed-ops-unused");

      const result = migrateAuthzedOpsEnvironment(composePath, "docker");

      expect(result.status).toBe(0);
      for (const value of Object.values(appSecrets)) {
        expect(result.stdout).not.toContain(value);
        expect(result.stderr).not.toContain(value);
      }
      const rendered = renderComposeFile(composePath);
      const app = getRenderedServiceEnvironment(rendered, "formbricks");
      const ops = getRenderedServiceEnvironment(rendered, "authzed-ops");
      for (const [name, value] of Object.entries(appSecrets)) {
        expect(app[name]).toBe(value);
        expect(ops[name]).toBe(value);
      }
      expect(app.SMTP_HOST).toBe("smtp.example.com");
      expect(ops.SMTP_HOST).toBe("smtp.example.com");
      expect(ops.CUBEJS_API_SECRET).toBe("authzed-ops-unused");
      expect(getRenderedServiceEnvironment(rendered, "authzed-initialize").ENCRYPTION_KEY).toBe(
        "authzed-initialize-unused"
      );
    },
    dockerComposeTestTimeout
  );

  test("leaves a file already in the 6.3 shape byte-identical", () => {
    const composePath = writeCompose(withOneClickSecrets(template()));

    const result = migrateAuthzedOpsEnvironment(composePath, "stub-failing-profile");

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.validations).toBe("");
    expect(readFileSync(composePath, "utf8")).toBe(withOneClickSecrets(template()));
    expect(existsSync(`${composePath}${backupSuffix}`)).toBe(false);
  });

  test.each([
    [
      "sets its own encryption key",
      (contents: string) =>
        contents.replace("ENCRYPTION_KEY: authzed-ops-unused", "ENCRYPTION_KEY: ${ENCRYPTION_KEY}"),
    ],
    [
      "lists its environment",
      (contents: string) =>
        contents.replace(
          authzedOps62Head,
          "    environment:\n      - DATABASE_URL=postgresql://postgres@postgres/formbricks\n      - ENCRYPTION_KEY=authzed-ops-unused\n"
        ),
    ],
    [
      "merges a second anchor",
      (contents: string) =>
        contents.replace(
          "      <<: *formbricks-database\n      ENCRYPTION_KEY: authzed-ops-unused",
          "      <<: [*formbricks-database, *hub-runtime-environment]\n      ENCRYPTION_KEY: authzed-ops-unused"
        ),
    ],
    [
      "has no app-environment anchor to merge",
      (contents: string) => contents.replaceAll("app-environment", "web-environment"),
    ],
    [
      // The stock 6.2 service has none, so one the operator added may not be the app's .env.
      "loads an env_file of its own",
      (contents: string) => contents.replace(authzedOps62Head, `    env_file: ops.env\n${authzedOps62Head}`),
    ],
    [
      // Another service could extend it, and the rewrite would change that one too, unchecked.
      "carries an anchor",
      (contents: string) => contents.replace("\n  authzed-ops:\n", "\n  authzed-ops: &authzed-ops-base\n"),
    ],
  ])("warns and leaves authzed-ops alone when it %s", (_name, customize) => {
    const original = customize(asReleased62(template()));
    expect(original).not.toBe(asReleased62(template()));
    const composePath = writeCompose(original);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub-failing-profile");

    expect(result.status).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^⚠️ The authzed-ops service in .* is customized, so the update left it as it was\./
    );
    expect(lines[0]).toContain(`6.3 upgrade notes, ${upgradeNoteUrl}`);
    expect(result.validations).toBe("");
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(existsSync(`${composePath}${backupSuffix}`)).toBe(false);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
  });

  test("restores the 6.2 file when authzed-ops no longer renders", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub-failing-profile");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`Restored ${composePath} from ${composePath}${backupSuffix}.`);
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(statSync(composePath).mode & 0o777).toBe(0o600);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
  });
});
