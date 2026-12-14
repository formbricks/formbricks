import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// `set -e` ignores a command negated with `!` (POSIX exempts it), so a line such as
// `! grep -q forbidden "$file"` in a test script or workflow step never fails it unless it is the
// last command. An assertion that holds that way is written `if grep -q …; then echo …; exit 1; fi`
// or `! grep -q … || exit 1`. A `!` that continues an `&&`/`||` chain or a pipeline is part of a
// condition, not an assertion, and stays allowed. A script's last-line `!` is flagged too, to keep
// the rule simple.

const repository = fileURLToPath(new URL("..", import.meta.url));
const CONTINUATION = /(&&|\|\||\||\\|\(|\b(?:el)?if|\bwhile|\buntil)$/;
// A YAML block scalar (`run: |`, `- |`) ends in `|` too, but starts a script rather than continuing a pipe.
const YAML_BLOCK = /(^|:|-)\s*[|>][-+]?$/;
const EXITS = /\|\|\s*(exit|return)\b/;

const findSilentNegations = (source: string): number[] => {
  const lines = source.split("\n");
  const found: number[] = [];
  let previous = "";
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const continues = CONTINUATION.test(previous) && !YAML_BLOCK.test(previous);
    if (/^!\s/.test(trimmed) && !continues && !EXITS.test(trimmed)) {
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

  test("flags a negation that only falls back to true", () => {
    expect(findSilentNegations("! grep -q x file || true\n")).toEqual([1]);
  });

  test("flags a negation on the first line of a YAML run block", () => {
    expect(findSilentNegations("run: |\n  ! grep -q x file\n  echo done\n")).toEqual([2]);
    expect(findSilentNegations("- |\n  ! grep -q x file\n")).toEqual([2]);
  });

  test("allows a negation continuing an elif", () => {
    expect(findSilentNegations("if a; then :; elif\n  ! grep -q x file; then :; fi\n")).toEqual([]);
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
