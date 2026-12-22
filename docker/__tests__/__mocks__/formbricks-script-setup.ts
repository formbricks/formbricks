import { load } from "js-yaml";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect } from "vitest";
import {
  type RenderedDockerComposeConfig,
  createTempDir,
  dockerComposeTemplatePath,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  removeTempDirs,
  runDockerCompose,
  updateFormbricksWithoutIpv6,
  withRequiredComposeEnv,
} from "../formbricks-script-helpers";

export const legacyValkeyImage =
  "valkey/valkey@sha256:12ba4f45a7c3e1d0f076acd616cb230834e75a77e8516dde382720af32832d6d";
export const multiArchValkeyImage =
  "valkey/valkey@sha256:1789cb9924bde095461d6d1f4543deefa5929aaff7808a86f4b8f0f275a60b91";

export const parseEnvFile = (contents: string): Map<string, string> =>
  new Map(
    contents
      .trim()
      .split("\n")
      .map((line) => {
        const separatorIndex = line.indexOf("=");
        return [line.slice(0, separatorIndex), line.slice(separatorIndex + 1)];
      })
  );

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

export const writeGeneratedEnvFile = (envPath: string, postgresPassword = ""): void => {
  execFileSync(
    "bash",
    [
      "-lc",
      'source "$1"; write_generated_env_file "$2" "$3"',
      "bash",
      formbricksScriptPath,
      envPath,
      postgresPassword,
    ],
    { encoding: "utf8" }
  );
};

export const readExistingPostgresPassword = (
  envPath: string,
  composePath: string,
  processEnvironment: NodeJS.ProcessEnv = {}
): string => {
  const result = spawnSync(
    "bash",
    [
      "-c",
      'source "$1"; read_existing_postgres_password "$2" "$3"',
      "bash",
      formbricksScriptPath,
      envPath,
      composePath,
    ],
    {
      encoding: "utf8",
      env: getDockerComposeProcessEnv(processEnvironment),
      timeout: 20_000,
    }
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `Password discovery exited with status ${result.status}`);
  }

  return result.stdout;
};

export const getDotenvValue = (envContents: string, key: string): string => {
  const value = envContents
    .split("\n")
    .find((line) => line.startsWith(`${key}=`))
    ?.slice(key.length + 1);

  expect(value).toBeDefined();
  return value ?? "";
};

// What `docker compose config --format json formbricks` prints for the formbricks service's port bindings.
export const renderFormbricksPorts = (...ports: Record<string, unknown>[]): string =>
  `${JSON.stringify({ services: { formbricks: { ports } } }, null, 2)}\n`;
export const loopbackPort = {
  mode: "ingress",
  host_ip: "127.0.0.1",
  target: 3000,
  published: "3000",
  protocol: "tcp",
};

export const bindFormbricksPortToLoopback = (
  composePath: string,
  mode: "install" | "update",
  validationResult: "success" | "failure" = "success"
): string => {
  const validationLogPath = join(createTempDir(), "validation.log");

  execFileSync(
    "bash",
    [
      "-lc",
      `source "$1"
sudo() {
  printf '[%s] %s\\n' "$PWD" "$*" >> "$VALIDATION_LOG_PATH"
  [[ "$*" == *"--format json formbricks" ]] && printf '%s' "$RENDERED_JSON"
  [[ "$VALIDATION_RESULT" == "success" ]]
}
bind_formbricks_port_to_loopback "$2" "$3"`,
      "bash",
      formbricksScriptPath,
      composePath,
      mode === "update" ? "validate" : "",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        VALIDATION_LOG_PATH: validationLogPath,
        VALIDATION_RESULT: validationResult,
        RENDERED_JSON: renderFormbricksPorts(loopbackPort),
      },
    }
  );

  return validationLogPath;
};

export const getPublishedPorts = (composeContents: string, serviceName: string): string[] =>
  (load(composeContents) as { services: Record<string, { ports?: string[] }> }).services[serviceName]
    ?.ports ?? [];

afterEach(removeTempDirs);

export const duplicateRender = renderFormbricksPorts(loopbackPort, { ...loopbackPort, host_ip: "0.0.0.0" });

export const bareOverride = `services:
  formbricks:
    ports:
      - 3000:3000
`;

export const runUpdate = ({
  failPortValidation = false,
  failUpgradeCheck = false,
  withOverride = false,
  overrideContents = "services: {}\n",
  renderedFormbricks = renderFormbricksPorts(loopbackPort),
  engineVersion = "",
  extraFiles = {},
  envExtra = "",
  failRestore = false,
  editDuringValidation = false,
}: {
  failPortValidation?: boolean;
  failUpgradeCheck?: boolean;
  withOverride?: boolean;
  overrideContents?: string;
  renderedFormbricks?: string;
  engineVersion?: string;
  extraFiles?: Record<string, string>;
  envExtra?: string;
  failRestore?: boolean;
  /** The operator saves docker-compose.yml while the update renders the narrowed project. */
  editDuringValidation?: boolean;
} = {}) => {
  const tempDir = createTempDir();
  const installationDir = join(tempDir, "formbricks");
  const binDir = join(tempDir, "bin");
  const commandLog = join(tempDir, "commands.log");
  const composePath = join(installationDir, "docker-compose.yml");
  const composeContents = `services:
  authzed-ops:
  spicedb:
  hub-worker:
  formbricks:
    image: ghcr.io/formbricks/formbricks:latest
    ports:
      - 3000:3000
`;
  mkdirSync(installationDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(composePath, composeContents);
  if (withOverride) writeFileSync(join(installationDir, "docker-compose.override.yml"), overrideContents);
  writeFileSync(join(tempDir, "rendered.json"), renderedFormbricks);
  for (const [name, contents] of Object.entries(extraFiles))
    writeFileSync(join(installationDir, name), contents);
  writeFileSync(
    join(installationDir, ".env"),
    `FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n${envExtra}`
  );
  if (failRestore) {
    writeFileSync(
      join(binDir, "cp"),
      '#!/bin/sh\ncase "$2" in *.before-loopback-port) exit 1 ;; esac\nexec /bin/cp "$@"\n',
      { mode: 0o700 }
    );
  }
  writeFileSync(
    join(binDir, "sudo"),
    `#!/bin/sh
printf "%s\\n" "$*" >> "$COMMAND_LOG"
case "$*" in
  *"config --services") printf "authzed-ops\\nspicedb\\nhub-worker\\nformbricks\\n" ;;
  "docker compose config")
    [ "$EDIT_DURING_VALIDATION" = "1" ] && printf "# saved during the check\\n" >> docker-compose.yml
    [ "$FAIL_PORT_VALIDATION" = "1" ] && exit 1 ;;
  *"upgrade check") [ "$FAIL_UPGRADE_CHECK" = "1" ] && exit 1 ;;
  *"docker version"*) [ -n "$ENGINE_VERSION" ] && printf "%s\\n" "$ENGINE_VERSION" ;;
  *"--format json formbricks") cat "$RENDERED_JSON" ;;
esac
exit 0
`,
    { mode: 0o700 }
  );

  const result = spawnSync("bash", ["-c", updateFormbricksWithoutIpv6, "bash", formbricksScriptPath], {
    cwd: tempDir,
    encoding: "utf8",
    env: {
      ...process.env,
      COMMAND_LOG: commandLog,
      FAIL_PORT_VALIDATION: failPortValidation ? "1" : "0",
      EDIT_DURING_VALIDATION: editDuringValidation ? "1" : "0",
      FAIL_UPGRADE_CHECK: failUpgradeCheck ? "1" : "0",
      ENGINE_VERSION: engineVersion,
      RENDERED_JSON: join(tempDir, "rendered.json"),
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
    },
  });

  return { result, composePath, composeContents, commands: readFileSync(commandLog, "utf8") };
};
