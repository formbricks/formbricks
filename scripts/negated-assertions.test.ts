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
// A trailing operator, or `if`/`elif`/`while`/`until` standing as a keyword (alone, or after a
// separator, `then`, `do` or `else`) rather than as an argument such as `echo if`.
const CONTINUATION =
  /(&&|\|\||\||\\|(?:^|[;&|(]\s*|\b(?:then|do|else)\s+)(?:el)?if|(?:^|[;&|(]\s*|\b(?:then|do|else)\s+)(?:while|until))$/;
// A YAML block scalar (`run: |`, `- |`) ends in `|` too, but starts a script rather than continuing a pipe.
const YAML_BLOCK = /(^|:|-)\s*[|>][-+]?$/;
const EXITS = /\|\|\s*(exit|return)\b/;

// The line with quoted text blanked and any trailing comment dropped, so an operator inside a string
// or a comment never counts as one.
const code = (line: string): string =>
  line
    .replaceAll(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''")
    .replace(/(^|\s)#.*$/, "")
    .trim();

const findSilentNegations = (source: string): number[] => {
  const lines = source.split("\n").map(code);
  const found: number[] = [];
  let previous = "";
  lines.forEach((line, index) => {
    if (line === "") return;
    const continues = CONTINUATION.test(previous) && !YAML_BLOCK.test(previous);
    if (/^!\s/.test(line) && !continues) {
      // A command continued with `\` keeps its handler on a later physical line.
      let command = line;
      for (let next = index + 1; command.endsWith("\\") && next < lines.length; next++) {
        command = `${command.slice(0, -1)} ${lines[next]}`;
      }
      // Only a handler before the next `;` or `&` belongs to the negated command.
      // Redirections (`2>&1`, `&>`) and escaped `\;` are not separators.
      const negated = command.replaceAll(/\d*[<>]&\d*-?|&>>?|\\;/g, " ").split(/;|(?<!&)&(?!&)/)[0];
      if (!EXITS.test(negated)) found.push(index + 1);
    }
    previous = line;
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

  test("flags a negation inside an unconditional subshell", () => {
    expect(findSilentNegations("(\n  ! true\n  echo reached\n)\n")).toEqual([2]);
  });

  test("ignores operators inside comments and quotes", () => {
    expect(findSilentNegations("! true # || exit 1\n")).toEqual([1]);
    expect(findSilentNegations("! echo '|| exit 1'\n")).toEqual([1]);
    expect(findSilentNegations("echo ok # check if\n! true\n")).toEqual([2]);
  });

  test("reads the handler of a command continued with a backslash", () => {
    expect(findSilentNegations("! grep -q \\\n  x file || exit 1\n")).toEqual([]);
    expect(findSilentNegations("! true \\\n  ; echo reached || exit 1\n")).toEqual([1]);
    expect(findSilentNegations("! grep -q foo file 2>&1 || exit 1\n")).toEqual([]);
    expect(findSilentNegations("! find . -exec rm {} \\; || exit 1\n")).toEqual([]);
  });

  test("treats if only as a keyword, not as an argument", () => {
    expect(findSilentNegations("echo if\n! true\n")).toEqual([2]);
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
