import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// `set -e` ignores a command negated with `!` (POSIX exempts it), so a line such as
// `! grep -q forbidden "$file"` in a test script or workflow step never fails it unless it is the
// last command. An assertion that holds that way is written `if grep -q …; then echo …; exit 1; fi`
// or `! grep -q … || exit 1`. A `!` that continues an `&&`/`||` chain or a pipeline is part of a
// condition, not an assertion, and stays allowed.

const repository = fileURLToPath(new URL("..", import.meta.url));
const CONTINUATION = /(&&|\|\||\||\\|\(|\bif|\bwhile|\buntil)$/;

const findSilentNegations = (source: string): number[] => {
  const lines = source.split("\n");
  const found: number[] = [];
  let previous = "";
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    if (/^!\s/.test(trimmed) && !CONTINUATION.test(previous) && !trimmed.includes("||")) {
      found.push(index + 1);
    }
    previous = trimmed;
  });
  return found;
};

const shellSources = (): string[] =>
  execFileSync(
    "git",
    ["ls-files", "--", "*.sh", "*.bash", ".github/workflows/*.yml", ".github/actions/**/action.yml"],
    { cwd: repository, encoding: "utf8" }
  )
    .split("\n")
    .filter(Boolean);

describe("findSilentNegations", () => {
  test("flags a standalone negated command", () => {
    expect(findSilentNegations("set -e\n! grep -q x file\necho done\n")).toEqual([2]);
  });

  test("allows a negation that exits through ||", () => {
    expect(findSilentNegations("! grep -q x file || exit 1\n")).toEqual([]);
  });

  test("allows a negation inside an if or an && chain", () => {
    expect(findSilentNegations("if ! grep -q x file; then exit 1; fi\n")).toEqual([]);
    expect(findSilentNegations("if [[ a ]] &&\n  ! grep -q x file &&\n  true; then :; fi\n")).toEqual([]);
  });

  test("agrees with bash: the flagged form never fails the script", () => {
    const flagged = "set -euo pipefail\n! true\necho still running\n";
    expect(findSilentNegations(flagged)).toEqual([2]);
    expect(spawnSync("bash", ["-c", flagged], { encoding: "utf8" }).status).toBe(0);

    const fixed = "set -euo pipefail\n! true || exit 1\necho still running\n";
    expect(findSilentNegations(fixed)).toEqual([]);
    expect(spawnSync("bash", ["-c", fixed], { encoding: "utf8" }).status).toBe(1);
  });
});

test("no shell script or workflow step relies on a `!` assertion that set -e ignores", () => {
  const offenders = shellSources().flatMap((file) =>
    findSilentNegations(readFileSync(join(repository, file), "utf8")).map((line) => `${file}:${line}`)
  );
  expect(offenders).toEqual([]);
});
