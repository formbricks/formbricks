import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { fixture, repository } from "./ci-infrastructure-fixtures";

test("AuthZed schema validation retries image pulls before running validation once", () => {
  const { directory, env, command } = fixture();
  command(
    "docker",
    `
printf '%s\\n' "$*" >> "$FIXTURE/commands"
case "$1" in
  image) exit 1 ;;
  pull)
    if [[ ! -e "$FIXTURE/pull-failed" ]]; then
      touch "$FIXTURE/pull-failed"
      echo 'lookup auth.docker.io: temporary failure' >&2
      exit 1
    fi
    touch "$FIXTURE/pulled" ;;
  run) [[ -e "$FIXTURE/pulled" ]] ;;
esac`
  );
  const result = spawnSync("bash", [join(repository, "authzed/validate.sh")], {
    cwd: repository,
    env,
    encoding: "utf8",
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const commands = readFileSync(join(directory, "commands"), "utf8").trim().split("\n");
  expect(commands.filter((line) => line.startsWith("pull "))).toHaveLength(2);
  expect(commands.filter((line) => line.startsWith("run "))).toHaveLength(1);
  expect(commands.find((line) => line.startsWith("run "))).toContain("--pull never");
});

test("a cached AuthZed image runs validation without a registry pull", () => {
  const { directory, env, command } = fixture();
  command("docker", 'echo "$1" >> "$FIXTURE/commands"; [[ "$1" != pull ]]');
  const result = spawnSync("bash", ["authzed/validate.sh"], { cwd: repository, env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(directory, "commands"), "utf8").trim().split("\n")).toEqual(["image", "run"]);
});

test.each(["pull", "validation"])("a permanent %s failure remains red", (failure) => {
  const { directory, env, command } = fixture();
  command(
    "docker",
    `
echo "$1" >> "$FIXTURE/commands"
case "$1" in
  image) exit 1 ;;
  pull) ${failure === "pull" ? "exit 42" : ":"} ;;
  run) exit 43 ;;
esac`
  );
  const result = spawnSync("bash", ["authzed/validate.sh"], { cwd: repository, env, encoding: "utf8" });
  expect(result.status).toBe(failure === "pull" ? 42 : 43);
  const commands = readFileSync(join(directory, "commands"), "utf8").trim().split("\n");
  expect(commands.filter((line) => line === "pull")).toHaveLength(failure === "pull" ? 3 : 1);
  expect(commands.filter((line) => line === "run")).toHaveLength(failure === "pull" ? 0 : 1);
});
