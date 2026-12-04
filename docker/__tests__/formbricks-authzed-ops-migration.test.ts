import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  appSecrets,
  asReleased62,
  authzedOps62Head,
  backupSuffix,
  matchingBindings,
  template,
  upgradeNoteUrl,
  withOneClickSecrets,
  writeCompose,
} from "./authzed-ops-fixtures";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTest,
  dockerComposeTestTimeout,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  getRenderedServiceEnvironment,
  getServiceBlock,
  removeTempDirs,
  runDockerCompose,
  withRequiredComposeEnv,
} from "./formbricks-script-helpers";

afterEach(removeTempDirs);

describe("docker/formbricks.sh authzed-ops environment migration (ENG-1825)", () => {
  // "docker" runs the real `docker compose`; the others stub it, failing every call or only the one that renders
  // authzed-ops with its profile on. `inject` is shell run after the stubs, to wrap a command the step runs.
  const migrateAuthzedOpsEnvironment = (
    composePath: string,
    docker: "docker" | "stub" | "stub-failing-profile" = "stub",
    inject = ""
  ) => {
    const validationLogPath = join(createTempDir(), "validation.log");
    const sudo =
      docker === "docker"
        ? 'sudo() { printf "[%s] %s\\n" "$PWD" "$*" >> "$VALIDATION_LOG_PATH"; "$@"; }'
        : `sudo() {
  printf '[%s] %s\\n' "$PWD" "$*" >> "$VALIDATION_LOG_PATH"
  [[ "$*" != *"--profile authzed-ops"* ]] && return 0
  [[ "$FAIL_PROFILE" != "1" ]] && printf '%s' "$BINDINGS"
}`;
    const result = spawnSync(
      "bash",
      [
        "-c",
        `source "$1"\n${sudo}\n${inject}\nmigrate_authzed_ops_environment "$2"`,
        "bash",
        formbricksScriptPath,
        composePath,
      ],
      {
        encoding: "utf8",
        env: getDockerComposeProcessEnv({
          VALIDATION_LOG_PATH: validationLogPath,
          FAIL_PROFILE: docker === "stub-failing-profile" ? "1" : "0",
          BINDINGS: matchingBindings,
        }),
        timeout: 20_000,
      }
    );
    const validations = existsSync(validationLogPath) ? readFileSync(validationLogPath, "utf8") : "";
    return { ...result, validations };
  };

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

  // A run stopped after it put the rewrite in place and before it checked it: the next run must not take the
  // unchecked 6.3 shape as done.
  test.each([
    ["checks the rewrite again and keeps it", "stub", 0],
    ["checks the rewrite again and restores the 6.2 file", "stub-failing-profile", 1],
  ] as const)("after an interrupted run, starts again from the 6.2 file, %s", (_name, docker, status) => {
    const original = asReleased62(template());
    const composePath = writeCompose(template());
    writeFileSync(`${composePath}${backupSuffix}.unchecked`, original);
    chmodSync(`${composePath}${backupSuffix}.unchecked`, 0o600);

    const result = migrateAuthzedOpsEnvironment(composePath, docker);

    expect(result.status).toBe(status);
    expect(result.stdout).toContain("An earlier update stopped before it checked the authzed-ops service");
    expect(result.validations).toContain(
      "docker compose --profile authzed-ops config formbricks authzed-ops"
    );
    expect(readFileSync(composePath, "utf8")).toBe(status === 0 ? template() : original);
    expect(existsSync(`${composePath}${backupSuffix}.unchecked`)).toBe(false);
    expect(existsSync(`${composePath}${backupSuffix}`)).toBe(status === 0);
  });

  // The file is still the interrupted rewrite when checked, and is saved while the 6.2 file goes back.
  test("after an interrupted run, keeps a file saved while it restores the 6.2 file, and stops", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(template());
    writeFileSync(`${composePath}${backupSuffix}.unchecked`, original);
    const saved = "# saved during the restore\n";

    const result = migrateAuthzedOpsEnvironment(
      composePath,
      "stub",
      `cksum() { [[ -e '${composePath}' ]] || printf '# saved during the restore\\n' > '${composePath}'; command cksum "$@"; }`
    );

    expect(result.status).toBe(3);
    expect(result.stdout).toContain(`${composePath} changed while the update checked it`);
    expect(result.stdout).toContain(`Keep the version you want as ${composePath}`);
    expect(readFileSync(composePath, "utf8")).toBe(saved);
    expect(readFileSync(`${composePath}${backupSuffix}.unchecked`, "utf8")).toBe(original);
  });

  test("after an interrupted run, leaves a file changed since alone and stops", () => {
    const original = asReleased62(template());
    const edited = `${template()}# edited by hand\n`;
    const composePath = writeCompose(edited);
    writeFileSync(`${composePath}${backupSuffix}.unchecked`, original);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub");

    expect(result.status).toBe(3);
    expect(result.stdout).toContain(`${composePath} has changed since`);
    expect(readFileSync(composePath, "utf8")).toBe(edited);
    expect(readFileSync(`${composePath}${backupSuffix}.unchecked`, "utf8")).toBe(original);
    expect(existsSync(`${composePath}.tmp`)).toBe(false);
  });

  test("puts the 6.2 file back when the backup's path is taken by a directory", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);
    mkdirSync(`${composePath}${backupSuffix}`);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`Restored ${composePath} from ${composePath}${backupSuffix}.unchecked.`);
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(existsSync(`${composePath}${backupSuffix}.unchecked`)).toBe(false);
    expect(existsSync(`${composePath}.restore.tmp`)).toBe(false);
  });

  // Copied beside the file and renamed onto it: the restored file is a new one, never the old one written over.
  test("restores a Compose file by renaming a copy onto it", () => {
    const composePath = writeCompose("services: {}\n# rewritten\n");
    const backupPath = `${composePath}.backup`;
    writeFileSync(backupPath, "services: {}\n# original\n");
    const before = statSync(composePath).ino;

    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"\nrestore_compose_files "$2" "$3"',
        "bash",
        formbricksScriptPath,
        composePath,
        backupPath,
      ],
      {
        encoding: "utf8",
        timeout: 20_000,
      }
    );

    expect(result.status).toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe("services: {}\n# original\n");
    expect(statSync(composePath).ino).not.toBe(before);
    expect(existsSync(`${composePath}.restore.tmp`)).toBe(false);
  });

  test("leaves the file alone when the earlier run's backup isn't a file", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);
    mkdirSync(`${composePath}${backupSuffix}.unchecked`);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("is in the way and isn't a file");
    expect(readFileSync(composePath, "utf8")).toBe(original);
  });

  test("after a run stopped before its rewrite was in place, rewrites the file as usual", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);
    writeFileSync(`${composePath}${backupSuffix}.unchecked`, original);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub");

    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("An earlier update stopped");
    expect(readFileSync(composePath, "utf8")).toBe(template());
    expect(existsSync(`${composePath}${backupSuffix}.unchecked`)).toBe(false);
    expect(readFileSync(`${composePath}${backupSuffix}`, "utf8")).toBe(original);
  });

  // The rewrite is made from a snapshot: a file saved after it was taken must not be replaced by a rewrite of the
  // file before, nor backed up with an edit the rewrite lacks.
  test.each([
    [
      "while the rewrite is made",
      'awk() { command awk "$@"; local s=$?; [[ "$2" == *.snapshot ]] && printf "# saved\\n" >> "$COMPOSE_PATH"; return $s; }',
      "",
    ],
    [
      "just before the backup is taken",
      'cp() { [[ "${@: -1}" == *.unchecked.tmp ]] && printf "# saved\\n" >> "$2"; command cp "$@"; }',
      "docker compose config",
    ],
  ])("leaves a file saved %s as the operator saved it, and stops", (_name, wrap, validated) => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);

    const result = migrateAuthzedOpsEnvironment(composePath, "stub", `COMPOSE_PATH="$2"\n${wrap}`);

    expect(result.status).toBe(3);
    expect(result.stdout).toContain(
      `${composePath} changed while this update rewrote its authzed-ops service`
    );
    expect(readFileSync(composePath, "utf8")).toBe(`${original}# saved\n`);
    // Saved before the rewrite went in, the file is never checked; saved after the snapshot, it is put back after.
    if (validated) expect(result.validations).toContain(validated);
    else expect(result.validations).toBe("");
    expect(readdirSync(dirname(composePath))).toEqual(["docker-compose.yml"]);
  });

  // A run killed while it copies the backup must not leave a partial copy that the next run reads as the backup of
  // a rewrite: the next run stops on a backup it cannot match, so the copy goes beside it and is renamed in whole.
  test("a run killed while it backs up the file leaves no backup, and the next run rewrites the file", () => {
    const original = asReleased62(template());
    const composePath = writeCompose(original);

    const killed = migrateAuthzedOpsEnvironment(
      composePath,
      "stub",
      'cp() { if [[ "${@: -1}" == *.unchecked* && "${@: -1}" != *.snapshot ]]; then head -c 100 "$2" > "${@: -1}"; kill -KILL $$; fi; command cp "$@"; }'
    );

    expect(killed.signal).toBe("SIGKILL");
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(existsSync(`${composePath}${backupSuffix}.unchecked`)).toBe(false);

    const next = migrateAuthzedOpsEnvironment(composePath);

    expect(next.status).toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe(template());
    expect(readFileSync(`${composePath}${backupSuffix}`, "utf8")).toBe(original);
  });

  dockerComposeTest(
    "restores the 6.2 file when an override gives the app a key authzed-ops would not get, without printing it",
    () => {
      const original = asReleased62(template());
      const composePath = writeCompose(original);
      const directory = dirname(composePath);
      const envFromSecrets = Object.entries(appSecrets)
        .map(([name, value]) => `${name}=${value}\n`)
        .join("");
      const overrideSecret = "c".repeat(64);
      writeFileSync(
        join(directory, ".env"),
        withRequiredComposeEnv(`POSTGRES_PASSWORD=password\n${envFromSecrets}`)
      );
      // Compose merges this file into the project on its own, and service by service.
      writeFileSync(
        join(directory, "docker-compose.override.yml"),
        `services:\n  formbricks:\n    environment:\n      BETTER_AUTH_SECRET: ${overrideSecret}\n`
      );

      const result = migrateAuthzedOpsEnvironment(composePath, "docker");

      expect(result.status).toBe(1);
      expect(result.stdout).toContain("❌ The authzed-ops service would not get the formbricks service's");
      expect(result.stdout).toContain(`Restored ${composePath} from ${composePath}${backupSuffix}.`);
      for (const value of [...Object.values(appSecrets), overrideSecret]) {
        expect(result.stdout).not.toContain(value);
        expect(result.stderr).not.toContain(value);
      }
      expect(readFileSync(composePath, "utf8")).toBe(original);
      expect(existsSync(`${composePath}.tmp`)).toBe(false);
    }
  );
});
