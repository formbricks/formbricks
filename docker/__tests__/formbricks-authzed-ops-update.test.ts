import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  appSecrets,
  asReleased62,
  backupSuffix,
  inOrder,
  matchingBindings,
  template,
  upgradeNoteUrl,
  withOneClickSecrets,
} from "./authzed-ops-fixtures";
import {
  createTempDir,
  formbricksScriptPath,
  getServiceBlock,
  migrateConfigCase,
  removeTempDirs,
  updateFormbricksWithoutIpv6,
} from "./formbricks-script-helpers";

afterEach(removeTempDirs);

describe("docker/formbricks.sh update_formbricks: authzed-ops environment migration (ENG-1825)", () => {
  const runUpdate = ({
    failProfileRender = false,
    failUpgradeCheck = false,
    startFrom63 = false,
    interruptedThenEdited = false,
    editedDuringCheck = false,
    editedDuringRender = false,
    preferredComposeYaml = false,
    envExtra = "",
  }: {
    failProfileRender?: boolean;
    failUpgradeCheck?: boolean;
    startFrom63?: boolean;
    interruptedThenEdited?: boolean;
    /** The operator saves docker-compose.yml while the upgrade check runs. */
    editedDuringCheck?: boolean;
    /** The operator saves docker-compose.yml while the update renders the rewritten authzed-ops. */
    editedDuringRender?: boolean;
    /** A compose.yaml beside docker-compose.yml, which Compose loads instead. */
    preferredComposeYaml?: boolean;
    envExtra?: string;
  } = {}) => {
    const tempDir = createTempDir();
    const installationDir = join(tempDir, "formbricks");
    const binDir = join(tempDir, "bin");
    const commandLog = join(tempDir, "commands.log");
    const composePath = join(installationDir, "docker-compose.yml");
    const original = withOneClickSecrets(startFrom63 ? template() : asReleased62(template()));
    mkdirSync(installationDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(composePath, original);
    if (interruptedThenEdited) {
      // A run stopped after its rewrite, then the operator edited the rewritten file.
      writeFileSync(`${composePath}${backupSuffix}.unchecked`, original);
      writeFileSync(composePath, `${withOneClickSecrets(template())}# edited by hand\n`);
    }
    if (preferredComposeYaml) writeFileSync(join(installationDir, "compose.yaml"), original);
    writeFileSync(
      join(installationDir, ".env"),
      `FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true\n${envExtra}`
    );
    writeFileSync(
      join(binDir, "sudo"),
      `#!/bin/sh
printf "%s\\n" "$*" >> "$COMMAND_LOG"
case "$*" in
  ${migrateConfigCase}
  *"config --services") printf "authzed-ops\\nspicedb\\nhub-worker\\nformbricks\\n" ;;
  *"--profile authzed-ops config"*)
    [ "$EDIT_DURING_RENDER" = "1" ] && printf "# saved during the render\\n" >> docker-compose.yml
    [ "$FAIL_PROFILE" = "1" ] && exit 1; printf "%s" "$BINDINGS" ;;
  *"upgrade check")
    [ "$EDIT_DURING_CHECK" = "1" ] && printf "# saved during the check\\n" >> docker-compose.yml
    [ "$FAIL_CHECK" = "1" ] && exit 3 ;;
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
        FAIL_PROFILE: failProfileRender ? "1" : "0",
        FAIL_CHECK: failUpgradeCheck ? "1" : "0",
        EDIT_DURING_CHECK: editedDuringCheck ? "1" : "0",
        EDIT_DURING_RENDER: editedDuringRender ? "1" : "0",
        BINDINGS: matchingBindings,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
      },
    });

    return { result, composePath, original, commands: readFileSync(commandLog, "utf8").trim().split("\n") };
  };

  test("the updater rewrites a 6.2 authzed-ops after its gates and before it pulls and checks", () => {
    const { result, composePath, original, commands } = runUpdate();

    expect(result.status).toBe(0);
    expect(getServiceBlock(readFileSync(composePath, "utf8"), "authzed-ops")).toBe(
      getServiceBlock(withOneClickSecrets(template()), "authzed-ops")
    );
    expect(readFileSync(`${composePath}${backupSuffix}`, "utf8")).toBe(original);
    for (const value of Object.values(appSecrets)) expect(result.stdout).not.toContain(value);
    const order = [
      "docker compose config --services",
      "docker compose config",
      "docker compose --profile authzed-ops config formbricks authzed-ops",
      "docker compose pull",
      "docker compose --profile authzed-ops run --rm --no-deps authzed-ops upgrade check",
    ];
    expect(inOrder(commands, order)).toEqual(order);
    // No pull before the rewrite is checked, either: `inOrder` would skip one.
    expect(commands.indexOf("docker compose pull")).toBeGreaterThan(
      commands.indexOf("docker compose --profile authzed-ops config formbricks authzed-ops")
    );
  });

  // The one-click runbook says a failed check stops the update before it changes anything.
  test("the updater puts the 6.2 file back and stops when the upgrade check fails", () => {
    const { result, composePath, original, commands } = runUpdate({ failUpgradeCheck: true });

    expect(result.status).toBe(3);
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(result.stdout).toContain(`Restored docker-compose.yml from docker-compose.yml${backupSuffix}.`);
    expect(commands).not.toContain("docker compose up -d");
    // The running stack is left as it was: nothing stops or recreates it.
    expect(
      commands.filter((command) => /docker compose\b.*(?<![-\w])(down|stop|rm|up)(?![-\w])/.test(command))
    ).toEqual([]);
  });

  test("the updater keeps a file saved while the upgrade check ran, and stops", () => {
    const { result, composePath } = runUpdate({ failUpgradeCheck: true, editedDuringCheck: true });

    expect(result.status).toBe(3);
    const kept = readFileSync(composePath, "utf8");
    expect(kept).toContain("# saved during the check");
    expect(getServiceBlock(kept, "authzed-ops")).toBe(
      getServiceBlock(withOneClickSecrets(template()), "authzed-ops")
    );
    expect(result.stdout).toContain("docker-compose.yml changed while the update checked it");
    expect(result.stdout).not.toContain("Restored docker-compose.yml");
    expect(existsSync(`${composePath}${backupSuffix}`)).toBe(true);
  });

  test("the updater leaves authzed-ops alone when .env picks the Compose files", () => {
    const { result, composePath, original, commands } = runUpdate({
      envExtra: "COMPOSE_FILE=compose.prod.yml\n",
    });

    expect(result.status).toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(existsSync(`${composePath}${backupSuffix}`)).toBe(false);
    expect(result.stdout).toContain(".env sets COMPOSE_FILE");
    expect(commands).not.toContain("docker compose --profile authzed-ops config formbricks authzed-ops");
  });

  test("the updater stops before pulling when an interrupted rewrite was edited since", () => {
    const { result, composePath, commands } = runUpdate({ interruptedThenEdited: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "Stopped the update before touching the running stack. Once docker-compose.yml is the version you want, rerun it."
    );
    expect(readFileSync(composePath, "utf8")).toContain("# edited by hand");
    expect(existsSync(`${composePath}${backupSuffix}.unchecked`)).toBe(true);
    expect(
      commands.filter((command) => /docker compose\b.*(?<![-\w])(pull|down|stop|up)(?![-\w])/.test(command))
    ).toEqual([]);
  });

  // The render fails, but the file on disk is no longer the rewrite: it is the operator's, and the backup stays.
  test("the updater keeps a file saved while it validated the rewrite, and stops", () => {
    const { result, composePath, original, commands } = runUpdate({
      failProfileRender: true,
      editedDuringRender: true,
    });

    expect(result.status).toBe(1);
    expect(readFileSync(composePath, "utf8")).toContain("# saved during the render");
    expect(readFileSync(`${composePath}${backupSuffix}.unchecked`, "utf8")).toBe(original);
    expect(result.stdout).toContain(
      `❌ docker-compose.yml changed while the update checked it, so the update left it as you saved it. The file from before the update is docker-compose.yml${backupSuffix}.unchecked.`
    );
    expect(result.stdout).toContain(
      `Keep the version you want as docker-compose.yml, delete docker-compose.yml${backupSuffix}.unchecked, then run the update again.`
    );
    expect(result.stdout).not.toContain("Restored");
    expect(commands.some((command) => command.includes("docker compose pull"))).toBe(false);
  });

  // The rollback compares with the rewrite as staged, so an edit saved during validation is never taken for it.
  test("the updater keeps an edit saved during validation when the upgrade check later fails", () => {
    const { result, composePath } = runUpdate({ failUpgradeCheck: true, editedDuringRender: true });

    expect(result.status).toBe(3);
    expect(readFileSync(composePath, "utf8")).toContain("# saved during the render");
    expect(result.stdout).toContain("docker-compose.yml changed while the update checked it");
    expect(result.stdout).not.toContain("Restored");
  });

  test("the updater leaves authzed-ops alone when Compose loads a compose.yaml instead", () => {
    const { result, composePath, original } = runUpdate({ preferredComposeYaml: true });

    expect(result.status).toBe(0);
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(existsSync(`${composePath}${backupSuffix}`)).toBe(false);
    expect(result.stdout).toContain("Docker Compose loads another file");
    expect(result.stdout).toContain(upgradeNoteUrl);
  });

  test("the updater leaves a file it did not rewrite alone when the upgrade check fails", () => {
    const { result, composePath, original } = runUpdate({ failUpgradeCheck: true, startFrom63: true });

    expect(result.status).toBe(3);
    expect(readFileSync(composePath, "utf8")).toBe(original);
    expect(result.stdout).not.toContain("Restored");
  });

  test("the updater restores the file and still updates when authzed-ops does not render", () => {
    const { result, composePath, original, commands } = runUpdate({ failProfileRender: true });

    expect(result.status).toBe(0);
    expect(getServiceBlock(readFileSync(composePath, "utf8"), "authzed-ops")).toBe(
      getServiceBlock(original, "authzed-ops")
    );
    expect(result.stdout).toContain(
      `⚠️ Continuing the update with the authzed-ops service as it was. Before preparing an upgrade, see ${upgradeNoteUrl}`
    );
    const order = ["docker compose pull", "docker compose up -d"];
    expect(inOrder(commands, order)).toEqual(order);
  });
});
