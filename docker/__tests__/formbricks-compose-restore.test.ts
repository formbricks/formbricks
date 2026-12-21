import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const scriptPath = fileURLToPath(new URL("../formbricks.sh", import.meta.url));

const REWRITE = "services:\n  authzed-ops:\n    env_file: .env\n";
const BEFORE = "services:\n  authzed-ops:\n    image: old\n";
const SAVED = "services:\n  authzed-ops:\n    image: edited by hand\n";

/**
 * `restore_compose_file_if_unedited` puts a Compose file back to its backup only while it is still the rewrite the
 * update put there, and never overwrites a save the operator made meanwhile, even one made while it restores.
 */
describe("restore_compose_file_if_unedited", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "formbricks-compose-restore-"));
    writeFileSync(join(dir, "docker-compose.yml"), REWRITE);
    writeFileSync(join(dir, "docker-compose.yml.before"), BEFORE);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Runs the helper in `dir` against the rewrite's checksum, after `setup` (shell run once the script is sourced). */
  const restore = (setup = "", checksum = 'cksum <<<"$REWRITE_TEXT"') => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        `source "$1"; cd "$2"; expected="$(${checksum})"; ${setup}
        status=0; restore_compose_file_if_unedited docker-compose.yml docker-compose.yml.before "$expected" || status=$?
        echo "status=$status"`,
        "bash",
        scriptPath,
        dir,
      ],
      // `<<<` adds the newline the file already ends with, so the text goes in without it.
      { encoding: "utf8", env: { ...process.env, REWRITE_TEXT: REWRITE.slice(0, -1) } }
    );
    return { ...result, exitCode: result.status, status: /status=(\d+)/.exec(result.stdout)?.[1] };
  };

  const compose = () => readFileSync(join(dir, "docker-compose.yml"), "utf8");
  const leftovers = () => readdirSync(dir).filter((name) => /restore/.test(name));

  test("restores a file that is still the rewrite", () => {
    const result = restore();

    expect(result.status).toBe("0");
    expect(result.stdout).toContain("Restored docker-compose.yml from docker-compose.yml.before.");
    expect(compose()).toBe(BEFORE);
    expect(leftovers()).toEqual([]);
  });

  test("keeps an editor save just before the fallback rename when hard links are unavailable", () => {
    const result = restore(`
      ln() { return 1; }
      mv() {
        if [[ "\${!#}" == docker-compose.yml ]]; then
          printf '%s' '${SAVED}' > docker-compose.yml
        fi
        command mv "$@"
      }
    `);

    expect(result.status).toBe("4");
    expect(compose()).toBe(SAVED);
    expect(leftovers()).toEqual([]);
  });

  test("leaves a file saved before the restore as saved, beside its backup", () => {
    writeFileSync(join(dir, "docker-compose.yml"), SAVED);

    const result = restore();

    expect(result.status).toBe("4");
    expect(result.stdout).toContain("docker-compose.yml changed while the update checked it");
    expect(compose()).toBe(SAVED);
    expect(readFileSync(join(dir, "docker-compose.yml.before"), "utf8")).toBe(BEFORE);
    expect(leftovers()).toEqual([]);
  });

  // The save lands after the file was checked and before the backup goes in: the old compare-then-copy lost it.
  test("keeps a save made while it restores the file", () => {
    const result = restore(
      `cksum() { [[ -e docker-compose.yml ]] || printf '%s' "$SAVED_TEXT" > docker-compose.yml; command cksum "$@"; }; SAVED_TEXT='${SAVED}'`,
      'command cksum <<<"$REWRITE_TEXT"'
    );

    expect(result.status).toBe("4");
    expect(compose()).toBe(SAVED);
    expect(result.stdout).not.toContain("Restored docker-compose.yml");
    expect(leftovers()).toEqual([]);
  });

  test("keeps both saves when the file was saved again while it was checked", () => {
    writeFileSync(join(dir, "docker-compose.yml"), SAVED);

    const result = restore(
      `cksum() { [[ ! -e docker-compose.yml ]] && printf 'second save\\n' > docker-compose.yml; command cksum "$@"; }`,
      'command cksum <<<"$REWRITE_TEXT"'
    );

    expect(result.status).toBe("4");
    expect(compose()).toBe("second save\n");
    const [aside] = leftovers();
    expect(result.stdout).toContain(`the one before it is ${aside}`);
    expect(readFileSync(join(dir, aside), "utf8")).toBe(SAVED);
  });

  // Stopped while the file is set aside: it goes back, so the update never leaves the project without it.
  test.each([
    ["INT", 130],
    ["TERM", 143],
    ["HUP", 129],
  ])("puts the file back when a %s stops it while the file is set aside", (signal, code) => {
    const result = restore(
      `cksum() { [[ -e docker-compose.yml ]] || kill -${signal} $$; command cksum "$@"; }`,
      'command cksum <<<"$REWRITE_TEXT"'
    );

    expect(result.status).toBeUndefined();
    expect(result.exitCode).toBe(code);
    expect(result.stdout).not.toContain("❌");
    expect(compose()).toBe(REWRITE);
    expect(leftovers()).toEqual([]);
  });

  test("says what it left when a save took the path before the stop", () => {
    const result = restore(
      `cksum() { [[ -e docker-compose.yml ]] || { printf 'saved\\n' > docker-compose.yml; kill -TERM $$; }; command cksum "$@"; }`,
      'command cksum <<<"$REWRITE_TEXT"'
    );

    expect(compose()).toBe("saved\n");
    const [aside] = leftovers();
    expect(result.stdout).toContain(`The version it had set aside is ${aside}.`);
    expect(readFileSync(join(dir, aside), "utf8")).toBe(REWRITE);
  });

  // The stop lands after the backup is in place, before the clean-up: the restore is done, so it only cleans up.
  test("finishes quietly when a stop lands just after the backup went in", () => {
    const result = restore(
      `rm() { if [[ -z "\${STOPPED:-}" && "$*" == *restore-check* ]]; then STOPPED=1; kill -TERM $$; fi; command rm "$@"; }`,
      'command cksum <<<"$REWRITE_TEXT"'
    );

    expect(result.status).toBeUndefined();
    expect(result.exitCode).toBe(143);
    expect(result.stdout).not.toContain("❌");
    expect(compose()).toBe(BEFORE);
    expect(leftovers()).toEqual([]);
  });

  // The operator's save is linked back, then the stop lands before the set-aside name goes.
  test("finishes quietly when a stop lands just after a save went back in place", () => {
    writeFileSync(join(dir, "docker-compose.yml"), SAVED);

    const result = restore(
      `rm() { if [[ -z "\${STOPPED:-}" && "$*" == *restore-check* ]]; then STOPPED=1; kill -TERM $$; fi; command rm "$@"; }`,
      'command cksum <<<"$REWRITE_TEXT"'
    );

    expect(result.exitCode).toBe(143);
    expect(result.stdout).not.toContain("❌");
    expect(compose()).toBe(SAVED);
    expect(leftovers()).toEqual([]);
  });

  test("leaves the file alone when the rewrite's checksum is unknown", () => {
    const result = restore("", "echo");

    expect(result.status).toBe("4");
    expect(result.stdout).toContain("could not tell whether docker-compose.yml changed");
    expect(compose()).toBe(REWRITE);
    expect(existsSync(join(dir, "docker-compose.yml.before"))).toBe(true);
  });
});

describe("replace_compose_files", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "formbricks-compose-place-"));
    writeFileSync(join(dir, "docker-compose.yml"), BEFORE);
    writeFileSync(join(dir, "docker-compose.yml.tmp"), REWRITE);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const replace = (setup: string, extra = "") =>
    spawnSync(
      "bash",
      [
        "-c",
        `source "$1"
        ${setup}
        replace_compose_files docker-compose.yml docker-compose.yml.tmp docker-compose.yml.before ${extra}`,
        "bash",
        scriptPath,
      ],
      { cwd: dir, encoding: "utf8", env: { ...process.env, SAVED } }
    );

  // A recoverable failure (1) lets optional steps continue to shutdown. A missing target must stop the update.
  test("stops the update when the rewrite and restore both fail", () => {
    const result = replace("place_compose_file_if_free() { return 1; }");
    expect(result.status).toBe(2);
    expect(readFileSync(join(dir, "docker-compose.yml.before"), "utf8")).toBe(BEFORE);
    expect(result.stdout).toContain("docker-compose.yml.restore-check.");
  });

  test("keeps an editor save that takes the path before the rewrite", () => {
    const result = replace(`place_compose_file_if_free() { printf '%s' "$SAVED" > "$2"; return 1; }`);
    expect(result.status).toBe(4);
    expect(readFileSync(join(dir, "docker-compose.yml"), "utf8")).toBe(SAVED);
    expect(readFileSync(join(dir, "docker-compose.yml.before"), "utf8")).toBe(BEFORE);
  });

  test("keeps a save to the first file when the second backup fails", () => {
    writeFileSync(join(dir, "override.yml"), BEFORE);
    writeFileSync(join(dir, "override.yml.tmp"), REWRITE);
    const result = replace(
      `cp() {
        if [[ "$2" == override.yml ]]; then
          printf '%s' "$SAVED" > docker-compose.yml
          return 1
        fi
        command cp "$@"
      }`,
      "override.yml override.yml.tmp override.yml.before"
    );
    expect(result.status).toBe(4);
    expect(readFileSync(join(dir, "docker-compose.yml"), "utf8")).toBe(SAVED);
    expect(readFileSync(join(dir, "docker-compose.yml.before"), "utf8")).toBe(BEFORE);
    expect(readFileSync(join(dir, "override.yml"), "utf8")).toBe(BEFORE);
  });
});

/** A hard kill (no trap) while the file is set aside leaves it beside its path; the next update says so. */
describe("report_compose_file_left_aside", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "formbricks-compose-aside-"));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const report = () => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        `source "$1"; cd "$2"; status=0
        report_compose_file_left_aside docker-compose.yml "\${COMPOSE_OVERRIDE_NAMES[@]}" || status=$?
        echo "status=$status"`,
        "bash",
        scriptPath,
        dir,
      ],
      { encoding: "utf8" }
    );
    return { ...result, status: /status=(\d+)/.exec(result.stdout)?.[1] };
  };

  test("names the set-aside file when the Compose file is missing", () => {
    writeFileSync(join(dir, "docker-compose.yml.restore-check.4242"), REWRITE);

    const result = report();

    expect(result.status).toBe("1");
    expect(result.stdout).toContain("set the file aside as docker-compose.yml.restore-check.4242");
  });

  test("names a set-aside override even while the Compose file is in place", () => {
    writeFileSync(join(dir, "docker-compose.yml"), REWRITE);
    writeFileSync(join(dir, "docker-compose.override.yml.restore-check.4242"), REWRITE);

    const result = report();

    expect(result.status).toBe("1");
    expect(result.stdout).toContain("docker-compose.override.yml is missing");
    expect(result.stdout).not.toContain("docker-compose.yml is missing");
  });

  test("says nothing while the Compose file is in place", () => {
    writeFileSync(join(dir, "docker-compose.yml"), REWRITE);
    writeFileSync(join(dir, "docker-compose.yml.restore-check.4242"), REWRITE);

    expect(report()).toMatchObject({ status: "0", stdout: "status=0\n" });
  });

  test("says nothing when no file was set aside", () => {
    expect(report()).toMatchObject({ status: "0", stdout: "status=0\n" });
  });
});
