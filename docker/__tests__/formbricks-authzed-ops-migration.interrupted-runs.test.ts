import { migrateAuthzedOpsEnvironment } from "./__mocks__/formbricks-authzed-ops-migration-setup";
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
import { describe, expect, test } from "vitest";
import { appSecrets, asReleased62, backupSuffix, template, writeCompose } from "./authzed-ops-fixtures";
import { dockerComposeTest, formbricksScriptPath, withRequiredComposeEnv } from "./formbricks-script-helpers";

describe("docker/formbricks.sh authzed-ops environment migration (ENG-1825)", () => {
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
