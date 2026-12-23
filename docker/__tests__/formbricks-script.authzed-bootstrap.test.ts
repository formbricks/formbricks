import { legacyValkeyImage } from "./__mocks__/formbricks-script-setup";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  createTempDir,
  formbricksScriptPath,
  updateFormbricksWithoutIpv6,
} from "./formbricks-script-helpers";

describe("docker/formbricks.sh AuthZed setup", () => {
  // The check's JSON stays the last line on stdout, for anyone who parses it; the operator's next step goes to stderr.
  const checkOutput = '{"schema":{"status":"drifted"},"status":"blocked"}';
  const prepareGuide = "https://formbricks.com/docs/self-hosting/upgrade/prepare#docker-and-one-click";
  const updateWithUpgradeCheckExiting = (checkExitCode: number) => {
    const tempDir = createTempDir();
    const installationDir = join(tempDir, "formbricks");
    const binDir = join(tempDir, "bin");
    mkdirSync(installationDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(
      join(installationDir, "docker-compose.yml"),
      "services:\n  authzed-ops:\n  hub-worker:\n  spicedb:\n"
    );
    writeFileSync(join(installationDir, ".env"), "FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n");
    writeFileSync(
      join(binDir, "sudo"),
      `#!/bin/sh\ncase "$*" in *"config --services") printf "authzed-ops\\nhub-worker\\nspicedb\\n" ;; *"upgrade check") echo '${checkOutput}'; exit "$CHECK_EXIT_CODE" ;; esac\n`,
      { mode: 0o700 }
    );
    return spawnSync("bash", ["-c", updateFormbricksWithoutIpv6, "bash", formbricksScriptPath], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        CHECK_EXIT_CODE: String(checkExitCode),
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
      },
    });
  };

  // Runs the first startup against a stub Docker CLI. FAIL_ON names the command that fails; EXITED is what
  // `compose ps` then reports, one "<service> <exit code>" per line. Commands log as "<docker|sudo> <args>".
  const startFormbricksStack = ({
    dockerCommand = "docker",
    exited = "",
    failOn = "",
    stdin = "input the installer still needs\n",
  }: {
    dockerCommand?: "docker" | "sudo docker";
    exited?: string;
    failOn?: string;
    stdin?: string;
  } = {}) => {
    const tempDir = createTempDir();
    const binDir = join(tempDir, "bin");
    const commandLog = join(tempDir, "commands.log");
    mkdirSync(binDir);
    const stub = (name: string) => `#!/usr/bin/env bash
if [[ "$1" == docker ]]; then shift; fi
printf '${name} %s\\n' "$*" >> "$COMMAND_LOG"
# Anything that reads stdin would swallow whatever setup input follows it.
if [[ "$*" == *" run "* ]]; then cat >/dev/null; fi
if [[ "$*" == "compose ps "* ]]; then printf '%b' "$EXITED"; exit 0; fi
if [[ -n "$FAIL_ON" && "$*" == *"$FAIL_ON"* ]]; then exit 3; fi
`;
    writeFileSync(join(binDir, "docker"), stub("docker"), { mode: 0o700 });
    writeFileSync(join(binDir, "sudo"), stub("sudo"), { mode: 0o700 });

    const result = spawnSync(
      "bash",
      [
        "-c",
        `source "$1"; formbricks_docker_command=(${dockerCommand}); start_formbricks_stack; read -r line; echo "remaining input: $line"`,
        "bash",
        formbricksScriptPath,
      ],
      {
        input: stdin,
        cwd: tempDir,
        encoding: "utf8",
        env: {
          ...process.env,
          COMMAND_LOG: commandLog,
          EXITED: exited,
          FAIL_ON: failOn,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
        },
      }
    );
    const commands = existsSync(commandLog) ? readFileSync(commandLog, "utf8").trim().split("\n") : [];
    return { ...result, commands };
  };

  // Runs the script against stub docker and sudo binaries. `reaches` says which of them gets to a daemon.
  // Returns the Compose commands only, so the daemon probes do not hide which command did the work.
  const runFormbricksCommand = (args: string[], reaches: "docker" | "sudo" | "none" = "sudo") => {
    const tempDir = createTempDir();
    const binDir = join(tempDir, "bin");
    const commandLog = join(tempDir, "commands.log");
    mkdirSync(binDir);
    mkdirSync(join(tempDir, "formbricks"));
    for (const name of ["docker", "sudo"]) {
      writeFileSync(
        join(binDir, name),
        `#!/bin/sh\nprintf '${name} %s\\n' "$*" >> "$COMMAND_LOG"\ncase "$*" in *info) [ "$REACHES" = ${name} ] || exit 1 ;; esac\n`,
        { mode: 0o700 }
      );
    }

    const result = spawnSync("bash", [formbricksScriptPath, ...args], {
      cwd: tempDir,
      encoding: "utf8",
      input: "",
      env: {
        ...process.env,
        COMMAND_LOG: commandLog,
        REACHES: reaches,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
      },
    });
    const commands = existsSync(commandLog)
      ? readFileSync(commandLog, "utf8")
          .trim()
          .split("\n")
          .filter((command) => command.includes(" compose "))
      : [];
    return { ...result, commands };
  };

  test("leaves the Compose file untouched when a later gate stops the update", () => {
    const tempDir = createTempDir();
    const installationDir = join(tempDir, "formbricks");
    const binDir = join(tempDir, "bin");
    const composePath = join(installationDir, "docker-compose.yml");
    // No hub-worker, so the warning path runs, and no AuthZed services, so the AuthZed gate stops the update.
    const composeContents = `services:
  redis:
    image: ${legacyValkeyImage}
`;
    mkdirSync(installationDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(composePath, composeContents);
    writeFileSync(join(installationDir, ".env"), "FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n");
    writeFileSync(
      join(binDir, "sudo"),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$COMMAND_LOG"\ncase "$*" in *"config --services") printf "redis\\n" ;; esac\n',
      { mode: 0o700 }
    );

    const result = spawnSync("bash", ["-c", updateFormbricksWithoutIpv6, "bash", formbricksScriptPath], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        COMMAND_LOG: join(tempDir, "commands.log"),
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
      },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("does not yet contain the AuthZed v6 Compose services");
    // That gate runs before the Valkey rewrite, so a stopped update leaves the file exactly as it was.
    expect(readFileSync(composePath, "utf8")).toBe(composeContents);
    expect(existsSync(`${composePath}.before-valkey-8.1.9`)).toBe(false);
  });

  test("blocks an update before pulling images when Compose cannot be rendered", () => {
    const tempDir = createTempDir();
    const installationDir = join(tempDir, "formbricks");
    const binDir = join(tempDir, "bin");
    const commandLog = join(tempDir, "commands.log");
    mkdirSync(installationDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(installationDir, "docker-compose.yml"), "services:\n  hub-worker:\n");
    writeFileSync(join(installationDir, ".env"), "FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n");
    writeFileSync(
      join(binDir, "sudo"),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$COMMAND_LOG"\ncase "$*" in *"config --services") exit 2 ;; esac\n',
      { mode: 0o700 }
    );

    const result = spawnSync("bash", ["-c", updateFormbricksWithoutIpv6, "bash", formbricksScriptPath], {
      cwd: tempDir,
      encoding: "utf8",
      env: {
        ...process.env,
        COMMAND_LOG: commandLog,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
      },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not render docker-compose.yml");
    expect(readFileSync(commandLog, "utf8")).toBe("docker compose config --services\n");
  });

  test.each([
    { checkExitCode: 0, migrationExitCode: 0 },
    { checkExitCode: 2, migrationExitCode: 0 },
    { checkExitCode: 0, migrationExitCode: 1 },
  ])(
    "checks before stopping, migrates before starting, and stops on failure: %j",
    ({ checkExitCode, migrationExitCode }) => {
      const tempDir = createTempDir();
      const installationDir = join(tempDir, "formbricks");
      const binDir = join(tempDir, "bin");
      const commandLog = join(tempDir, "commands.log");
      mkdirSync(installationDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });
      writeFileSync(
        join(installationDir, "docker-compose.yml"),
        "services:\n  authzed-ops:\n  hub-worker:\n  spicedb:\n"
      );
      writeFileSync(join(installationDir, ".env"), "FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n");
      writeFileSync(
        join(binDir, "sudo"),
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$COMMAND_LOG"\ncase "$*" in *"config --services") printf "authzed-ops\\nhub-worker\\nspicedb\\n" ;; *"upgrade check") exit "$CHECK_EXIT_CODE" ;; *"run --rm --no-deps formbricks-migrate") exit "$MIGRATION_EXIT_CODE" ;; esac\n',
        {
          mode: 0o700,
        }
      );

      const result = spawnSync("bash", ["-c", updateFormbricksWithoutIpv6, "bash", formbricksScriptPath], {
        cwd: tempDir,
        encoding: "utf8",
        env: {
          ...process.env,
          CHECK_EXIT_CODE: String(checkExitCode),
          MIGRATION_EXIT_CODE: String(migrationExitCode),
          COMMAND_LOG: commandLog,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
        },
      });

      expect(result.status).toBe(checkExitCode || migrationExitCode);
      const commands = readFileSync(commandLog, "utf8").trim().split("\n");
      expect(commands).toEqual([
        "docker compose config --services",
        "docker compose pull",
        "docker compose --profile authzed-ops run --rm --no-deps authzed-ops upgrade check",
        ...(checkExitCode === 0
          ? [
              "docker version --format {{.Server.Version}}",
              "docker compose down",
              "docker compose up -d --wait postgres",
              "docker compose run --rm --no-deps formbricks-migrate",
              ...(migrationExitCode === 0 ? ["docker compose up -d"] : []),
            ]
          : []),
      ]);
    }
  );

  test.each([
    {
      checkExitCode: 2,
      hint: /upgrade check blocked this update[\s\S]*SpiceDB that is not healthy must be fixed first/,
    },
    { checkExitCode: 1, hint: /upgrade check could not finish \(exit code 1\)/ },
  ])(
    "tells the operator what to do when the upgrade check stops the update: %j",
    ({ checkExitCode, hint }) => {
      const result = updateWithUpgradeCheckExiting(checkExitCode);

      expect(result.status).toBe(checkExitCode);
      expect(result.stdout.trim().split("\n").at(-1)).toBe(checkOutput);
      expect(result.stderr).toMatch(hint);
      expect(result.stderr).toContain("The running containers were not changed");
      expect(result.stderr).toContain(prepareGuide);
    }
  );

  test("prints no preparation hint when the upgrade check passes", () => {
    const result = updateWithUpgradeCheckExiting(0);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(checkOutput);
    expect(`${result.stdout}${result.stderr}`).not.toContain(prepareGuide);
  });

  test("runs the first startup in order without letting Compose read the installer's input", () => {
    const result = startFormbricksStack();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("remaining input: input the installer still needs");
    expect(result.commands).toEqual([
      "docker compose up -d postgres authzed-db-bootstrap spicedb-migrate spicedb formbricks-migrate",
      "docker compose wait formbricks-migrate",
      "docker compose --profile authzed-ops run --rm --interactive=false -T authzed-ops upgrade prepare",
      "docker compose --profile authzed-ops run --rm --interactive=false -T authzed-ops upgrade check",
      "docker compose up -d",
    ]);
  });

  test("names the failed migration and how to read its logs, and stops before AuthZed and the app", () => {
    const result = startFormbricksStack({
      failOn: "wait formbricks-migrate",
      exited: "authzed-db-bootstrap 0\\nspicedb-migrate 0\\nformbricks-migrate 1\\n",
    });

    expect(result.status).toBe(3);
    expect(result.stderr).toContain(
      "Formbricks setup stopped while running the Formbricks database migration (exit code 3)."
    );
    expect(result.stderr).toContain("./formbricks.sh logs formbricks-migrate");
    expect(result.stderr).not.toContain("logs spicedb-migrate");
    expect(result.commands.some((command) => command.includes("upgrade prepare"))).toBe(false);
    expect(result.commands).not.toContain("docker compose up -d");
  });

  test("names a dependency that failed while the first services started", () => {
    const result = startFormbricksStack({
      failOn: "up -d postgres",
      exited: "authzed-db-bootstrap 0\\nspicedb-migrate 1\\n",
    });

    expect(result.status).toBe(3);
    expect(result.stderr).toContain("Formbricks setup stopped while starting the database and SpiceDB");
    expect(result.stderr).toContain("./formbricks.sh logs spicedb-migrate");
    expect(result.commands).toHaveLength(2);
    expect(result.commands[1]).toMatch(/^docker compose ps /);
  });

  test("points to status and logs when no service container exited with an error", () => {
    const result = startFormbricksStack({ failOn: "upgrade check", exited: "formbricks-migrate 0\\n" });

    expect(result.status).toBe(3);
    expect(result.stderr).toContain("checking the AuthZed permission graph");
    expect(result.stderr).toContain("'./formbricks.sh status'");
    expect(result.commands).not.toContain("docker compose up -d");
  });

  test("starts through sudo when preflight selected it for an existing Docker installation", () => {
    const result = startFormbricksStack({ dockerCommand: "sudo docker" });

    expect(result.status).toBe(0);
    expect(result.commands).toHaveLength(5);
    expect(result.commands.every((command) => command.startsWith("sudo compose "))).toBe(true);
  });

  test("status lists every service container, including exited ones", () => {
    const result = runFormbricksCommand(["status"]);

    expect(result.status).toBe(0);
    expect(result.commands).toEqual(["sudo docker compose ps --all"]);
  });

  test("logs passes the named services to Compose", () => {
    const result = runFormbricksCommand(["logs", "--tail", "200", "formbricks-migrate"]);

    expect(result.status).toBe(0);
    expect(result.commands).toEqual(["sudo docker compose logs --tail 200 formbricks-migrate"]);
  });

  test("status and logs ask the daemon plain docker reaches, as the installer did", () => {
    expect(runFormbricksCommand(["status"], "docker").commands).toEqual(["docker compose ps --all"]);
    expect(runFormbricksCommand(["logs", "formbricks-migrate"], "docker").commands).toEqual([
      "docker compose logs formbricks-migrate",
    ]);
  });

  test("logs says so when no Docker daemon is reachable", () => {
    const result = runFormbricksCommand(["logs"], "none");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not reach the Docker daemon");
    expect(result.commands).toEqual([]);
  });

  test("rejects an unknown command instead of starting an installation", () => {
    const result = runFormbricksCommand(["statsu"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown command: statsu");
    expect(result.stderr).toContain("Usage: ./formbricks.sh");
    expect(result.stdout).not.toContain("Welcome");
    expect(result.commands).toEqual([]);
  });

  test("pins and verifies the downloaded bootstrap helper before making it executable", () => {
    const script = readFileSync(formbricksScriptPath, "utf8");
    const downloadStart = script.indexOf(
      'authzed_bootstrap_commit="10d5ad908491a8a818aef3c6ada91fa4fdc30b03"'
    );
    const checksumStart = script.indexOf("sha256sum --check --status -", downloadStart);
    const chmodStart = script.indexOf("chmod 700 authzed-postgres-bootstrap.sh", checksumStart);

    expect(downloadStart).toBeGreaterThanOrEqual(0);
    expect(script.slice(downloadStart, checksumStart)).not.toContain(
      "formbricks/stable/docker/authzed-postgres-bootstrap.sh"
    );
    expect(script.slice(downloadStart, checksumStart)).toContain(
      "70975701cdf0dcffef5d3573a7514360e87428bb07cc4bfb4dbf47ae0c2e93a5"
    );
    expect(checksumStart).toBeGreaterThan(downloadStart);
    expect(chmodStart).toBeGreaterThan(checksumStart);
  });
});
