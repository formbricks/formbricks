import "./__mocks__/formbricks-script-setup";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  createTempDir,
  formbricksScriptPath,
  updateFormbricksWithoutIpv6,
} from "./formbricks-script-helpers";

describe("docker/formbricks.sh Cube model refresh (ENG-3951)", () => {
  const releaseUrl = "https://raw.githubusercontent.com/formbricks/formbricks/stable/docker";
  const previousModel = { config: "// previous cube.js\n", schema: "// previous model\n" };
  const releaseModel = { config: "// release cube.js\n", schema: "// release FeedbackRecords.js\n" };

  // An update that passes every gate, from an installation that may or may not run the bundled Cube.
  const runUpdate = ({
    withCubeFiles,
    downloadFails = "",
    replaceFails = "",
    restoreFails = "",
    backupBlocked = false,
    formbricksImage = "ghcr.io/formbricks/formbricks:latest",
  }: {
    withCubeFiles: boolean;
    // Fails every download whose URL contains this.
    downloadFails?: string;
    // Fails moving a file onto this path, relative to the installation.
    replaceFails?: string;
    // Fails copying a file onto this path, relative to the installation.
    restoreFails?: string;
    backupBlocked?: boolean;
    formbricksImage?: string;
  }) => {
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
    if (withCubeFiles) {
      mkdirSync(join(installationDir, "cube", "schema"), { recursive: true });
      writeFileSync(join(installationDir, "cube", "cube.js"), previousModel.config);
      writeFileSync(join(installationDir, "cube", "schema", "FeedbackRecords.js"), previousModel.schema);
    }
    if (backupBlocked) {
      // A file where the backup directory belongs, so no backup can be written.
      writeFileSync(join(installationDir, "cube", "previous"), "not a directory\n");
    }
    // The operator keeps the updater next to the installation. This copy runs through /usr/bin/env, which every
    // test host has, unlike the /bin/env the released script names.
    writeFileSync(
      join(tempDir, "formbricks.sh"),
      readFileSync(formbricksScriptPath, "utf8").replace(/^#!.*\n/, "#!/usr/bin/env bash\n"),
      { mode: 0o700 }
    );
    writeFileSync(
      join(binDir, "sudo"),
      [
        "#!/bin/sh",
        'printf "%s\\n" "$*" >> "$COMMAND_LOG"',
        'case "$*" in',
        '  *"config --services") printf "authzed-ops\\nhub-worker\\nspicedb\\n" ;;',
        '  *"config --images") printf "pgvector/pgvector:pg18\\n%s\\n%s\\n" "$FORMBRICKS_IMAGE" "$FORMBRICKS_IMAGE" ;;',
        "esac",
        "",
      ].join("\n"),
      { mode: 0o700 }
    );
    // Serves the release's copy of whatever file is requested, or fails like an unreachable GitHub.
    writeFileSync(
      join(binDir, "curl"),
      [
        "#!/bin/sh",
        'for arg; do url="$arg"; done',
        'printf "curl %s\\n" "$url" >> "$COMMAND_LOG"',
        'if [ -n "$DOWNLOAD_FAILS" ]; then case "$url" in *"$DOWNLOAD_FAILS"*) exit 22 ;; esac; fi',
        'while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done',
        'printf "// release %s\\n" "${url##*/}" > "$out"',
        "",
      ].join("\n"),
      { mode: 0o700 }
    );
    writeFileSync(
      join(binDir, "mv"),
      '#!/bin/sh\nfor arg; do target="$arg"; done\n[ -n "$MV_FAILS" ] && [ "$target" = "$MV_FAILS" ] && exit 1\nexec /bin/mv "$@"\n',
      { mode: 0o700 }
    );
    writeFileSync(
      join(binDir, "cp"),
      '#!/bin/sh\nfor arg; do target="$arg"; done\n[ -n "$CP_FAILS" ] && [ "$target" = "$CP_FAILS" ] && exit 1\nexec /bin/cp "$@"\n',
      { mode: 0o700 }
    );

    const env = {
      ...process.env,
      COMMAND_LOG: commandLog,
      FORMBRICKS_IMAGE: formbricksImage,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
    };
    const result = spawnSync("bash", ["-c", updateFormbricksWithoutIpv6, "bash", formbricksScriptPath], {
      cwd: tempDir,
      encoding: "utf8",
      env: { ...env, DOWNLOAD_FAILS: downloadFails, MV_FAILS: replaceFails, CP_FAILS: restoreFails },
    });

    // Runs a printed command the way an operator would: pasted where they started the updater, once the cause
    // of the failure is gone.
    const runAsOperator = (command: string) =>
      spawnSync("bash", ["-c", command], { cwd: tempDir, encoding: "utf8", env });
    const readCommands = () => readFileSync(commandLog, "utf8").trim().split("\n");
    const read = (path: string) => readFileSync(join(installationDir, path), "utf8");

    return {
      result,
      installationDir,
      runAsOperator,
      readCommands,
      read,
      commands: readCommands(),
      model: () => ({ config: read("cube/cube.js"), schema: read("cube/schema/FeedbackRecords.js") }),
    };
  };

  const retryCommandFor = (stdout: string): string => {
    const lines = stdout.split("\n");
    const warning = lines.findIndex((line) => line.includes("Cube model was left as it was"));
    expect(warning).toBeGreaterThanOrEqual(0);
    return lines[warning + 1].trim();
  };

  test("serves the release's model after the update and keeps the previous files", () => {
    const { result, installationDir, commands, read, model } = runUpdate({ withCubeFiles: true });

    expect(result.status).toBe(0);
    expect(model()).toEqual(releaseModel);
    expect(read("cube/previous/cube.js")).toBe(previousModel.config);
    expect(read("cube/previous/schema/FeedbackRecords.js")).toBe(previousModel.schema);
    // Cube mounts cube/schema as its model directory, so a backup or download left there would load too.
    expect(readdirSync(join(installationDir, "cube", "schema"))).toEqual(["FeedbackRecords.js"]);
    expect(existsSync(join(installationDir, "cube", ".download"))).toBe(false);
    // While the stack is down, which is only after every gate, so Cube's next start reads the new model.
    for (const cubeFile of ["cube/cube.js", "cube/schema/FeedbackRecords.js"]) {
      const download = commands.indexOf(`curl ${releaseUrl}/${cubeFile}`);
      expect(download).toBeGreaterThan(commands.indexOf("docker compose down"));
      expect(download).toBeLessThan(commands.indexOf("docker compose up -d --wait postgres"));
    }
  });

  test("keeps the whole model when only the second download fails, and the retry refreshes both", () => {
    const { result, installationDir, commands, runAsOperator, readCommands, read, model } = runUpdate({
      withCubeFiles: true,
      downloadFails: "FeedbackRecords.js",
    });

    expect(result.status).toBe(0);
    expect(commands).toContain(`curl ${releaseUrl}/cube/cube.js`);
    expect(result.stdout).toContain("Could not download cube/schema/FeedbackRecords.js from stable");
    expect(model()).toEqual(previousModel);
    expect(existsSync(join(installationDir, "cube", "previous"))).toBe(false);
    expect(existsSync(join(installationDir, "cube", ".download"))).toBe(false);
    expect(commands.at(-1)).toBe("docker compose up -d");

    const retry = runAsOperator(retryCommandFor(result.stdout));
    expect(retry.status).toBe(0);
    expect(model()).toEqual(releaseModel);
    expect(read("cube/previous/schema/FeedbackRecords.js")).toBe(previousModel.schema);
    expect(readCommands().at(-1)).toBe("docker compose up -d --force-recreate cube");
  });

  test("puts cube.js back when the model file cannot be replaced", () => {
    const { result, installationDir, commands, model } = runUpdate({
      withCubeFiles: true,
      replaceFails: "cube/schema/FeedbackRecords.js",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Could not replace cube/schema/FeedbackRecords.js");
    expect(model()).toEqual(previousModel);
    expect(readdirSync(join(installationDir, "cube", "schema"))).toEqual(["FeedbackRecords.js"]);
    expect(existsSync(join(installationDir, "cube", ".download"))).toBe(false);
    expect(commands.at(-1)).toBe("docker compose up -d");
  });

  test("says how to fix a model it could neither replace nor restore, and still finishes the update", () => {
    const { result, installationDir, commands, runAsOperator, readCommands, model } = runUpdate({
      withCubeFiles: true,
      replaceFails: "cube/schema/FeedbackRecords.js",
      restoreFails: "cube/cube.js",
    });

    expect(result.status).toBe(0);
    expect(model()).toEqual({ config: releaseModel.config, schema: previousModel.schema });
    expect(result.stdout).not.toContain("left as it was");
    expect(existsSync(join(installationDir, "cube", ".download"))).toBe(false);
    expect(commands.at(-1)).toBe("docker compose up -d");

    const lines = result.stdout.split("\n");
    const warning = lines.findIndex((line) =>
      line.includes("the Cube model files are from different releases")
    );
    expect(warning).toBeGreaterThanOrEqual(0);
    const recovery = runAsOperator(lines[warning + 1].trim());
    expect(recovery.status).toBe(0);
    expect(model()).toEqual(previousModel);
    expect(readCommands().at(-1)).toBe("docker compose up -d --force-recreate cube");
  });

  test("never replaces the model without a backup, in the update or its retry", () => {
    const { result, commands, runAsOperator, readCommands, model } = runUpdate({
      withCubeFiles: true,
      backupBlocked: true,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Could not back up cube/cube.js to cube/previous/");
    expect(model()).toEqual(previousModel);
    expect(commands.at(-1)).toBe("docker compose up -d");

    // cube/previous is still a file, so the retry has to stop the same way rather than replace unsaved files.
    const retry = runAsOperator(retryCommandFor(result.stdout));
    expect(retry.status).not.toBe(0);
    expect(model()).toEqual(previousModel);
    expect(readCommands()).not.toContain("docker compose up -d --force-recreate cube");
  });

  test("serves the model of the release the Formbricks image is pinned to", () => {
    const { result, commands, model } = runUpdate({
      withCubeFiles: true,
      formbricksImage: "ghcr.io/formbricks/formbricks:6.0.2",
    });
    const pinnedUrl = "https://raw.githubusercontent.com/formbricks/formbricks/6.0.2/docker";

    expect(result.status).toBe(0);
    expect(commands.filter((command) => command.startsWith("curl "))).toEqual([
      `curl ${pinnedUrl}/cube/cube.js`,
      `curl ${pinnedUrl}/cube/schema/FeedbackRecords.js`,
    ]);
    expect(model()).toEqual(releaseModel);
  });

  // A tag next to a digest is only a label: the digest decides what runs.
  test.each([
    `ghcr.io/formbricks/formbricks@sha256:${"a".repeat(64)}`,
    `ghcr.io/formbricks/formbricks:6.0.2@sha256:${"a".repeat(64)}`,
  ])("leaves the model alone when the image names no release: %s", (formbricksImage) => {
    const { result, commands, model } = runUpdate({ withCubeFiles: true, formbricksImage });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("migration#cube-model-files-for-docker");
    expect(commands.some((command) => command.startsWith("curl "))).toBe(false);
    expect(model()).toEqual(previousModel);
    expect(commands.at(-1)).toBe("docker compose up -d");
  });

  test("leaves an installation without the bundled Cube model alone", () => {
    const { result, installationDir, commands } = runUpdate({ withCubeFiles: false });

    expect(result.status).toBe(0);
    expect(commands.some((command) => command.startsWith("curl "))).toBe(false);
    expect(existsSync(join(installationDir, "cube"))).toBe(false);
  });
});
