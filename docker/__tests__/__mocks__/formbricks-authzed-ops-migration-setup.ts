import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import { matchingBindings } from "../authzed-ops-fixtures";
import {
  createTempDir,
  formbricksScriptPath,
  getDockerComposeProcessEnv,
  removeTempDirs,
} from "../formbricks-script-helpers";

afterEach(removeTempDirs);
// "docker" runs the real `docker compose`; the others stub it, failing every call or only the one that renders
// authzed-ops with its profile on. `inject` is shell run after the stubs, to wrap a command the step runs.
export const migrateAuthzedOpsEnvironment = (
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
