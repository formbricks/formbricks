import { type ChildProcess, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";

export const repository = fileURLToPath(new URL("../", import.meta.url));
const directories: string[] = [];
export const holders: ChildProcess[] = [];

export function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "formbricks-ci-network-"));
  directories.push(directory);
  mkdirSync(join(directory, "bin"));
  // Only expose tools this harness needs, even when a developer has native zed installed.
  for (const tool of [
    "bash",
    "node",
    "dirname",
    "touch",
    "cat",
    "tee",
    "python3",
    "cp",
    "mkdir",
    "mktemp",
    "rm",
    "uname",
  ]) {
    const path = execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    symlinkSync(path, join(directory, "bin", tool));
  }
  const env = {
    ...process.env,
    CI: "true",
    PATH: `${directory}/bin`,
    FIXTURE: directory,
    RUNNER_TEMP: directory,
  };
  const command = (name: string, body: string) =>
    writeFileSync(join(directory, "bin", name), `#!/usr/bin/env bash\nset -eu\n${body}\n`, { mode: 0o755 });
  command("sleep", ":");
  command("dpkg", "echo amd64");
  command("sudo", ": # Never change the host apt configuration in a test");
  // pnpm supplies the simulated timeout status; the harness also runs on stock macOS.
  command("timeout", 'while [[ "$1" == --* ]]; do shift; done; shift; exec "$@"');
  return { directory, env, command };
}

afterEach(() => {
  for (const holder of holders.splice(0)) holder.kill();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
