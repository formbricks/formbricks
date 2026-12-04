import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `formbricks/loggable-error` (ENG-7688): a caught error reaches a logger only as `loggableError(error)`,
 * since its message can carry prompts, file text, OAuth codes or respondent answers. The rule has a
 * backlog, so it rides the staged-lines mechanism: on in the pre-commit run (OXLINT_SONAR_PARITY set),
 * absent from the whole-repo lint.
 */

const RULE = "formbricks/loggable-error";
const root = fileURLToPath(new URL("..", import.meta.url));

const inCatch = (body: string, param = "error") =>
  `declare const logger: any;\ndeclare const loggableError: (e: unknown) => unknown;\nexport function run() {\n  try {\n    return 1;\n  } catch (${param}) {\n    ${body}\n  }\n}\n`;

const flagged: Record<string, string> = {
  "argument.ts": inCatch("logger.error(error);"),
  "shorthand.ts": inCatch('logger.error({ error }, "failed");'),
  "err-key.ts": inCatch('logger.warn({ err: error, id: 1 }, "failed");'),
  "message.ts": inCatch('logger.info({ detail: error.message }, "failed");'),
  "nested.ts": inCatch('logger.error({ details: { cause: error } }, "failed");'),
  "with-context.ts": inCatch('logger.withContext({ requestId: "r" }).error({ error }, "failed");'),
  "local-log.ts": inCatch('const log = logger.withContext({});\n    log.debug({ error }, "failed");'),
  "cast.ts": inCatch('logger.error(error as Error, "failed");'),
  "conditional.ts": inCatch('logger.error(error instanceof Error ? error : new Error("x"), "failed");'),
  "logical.ts": inCatch('logger.error({ cause: error || "unknown" }, "failed");'),
  "template.ts": inCatch("logger.error(`failed: ${(error as Error).message}`);"),
  "stack.ts": inCatch('logger.error({ stack: (error as Error).stack }, "failed");'),
  "spread-array.ts": inCatch('logger.error([...(error as unknown[])], "failed");'),
  "spread-argument.ts": inCatch("logger.error(...(error as [unknown]));"),
  "destructured-message.ts": inCatch('logger.error({ message }, "failed");', "{ message }"),
  "destructured-renamed-stack.ts": inCatch('logger.error({ trace }, "failed");', "{ stack: trace }"),
  "destructured-default.ts": inCatch('logger.error({ message }, "failed");', '{ message = "unknown" }'),
  "destructured-string-key.ts": inCatch('logger.error({ s }, "failed");', '{ "stack": s }'),
  "optional-message.ts": inCatch('logger.error({ detail: (error as Error)?.message }, "failed");'),
  "optional-rest-message.ts": inCatch(
    'logger.error({ detail: rest?.message }, "failed");',
    "{ name, ...rest }"
  ),
  "member-logger.ts": inCatch('const ctx = { logger };\n    ctx.logger.error({ error }, "failed");'),
  "camel-logger.ts": inCatch('const authLogger = logger;\n    authLogger.warn({ error }, "failed");'),
  "singleton-logger.ts": inCatch(
    "const Logger = { getInstance: () => logger };\n    Logger.getInstance().error(`failed: ${String(error)}`);"
  ),
  "snake-logger.ts": inCatch('const audit_logger = logger;\n    audit_logger.warn({ error }, "failed");'),
  "this-logger.ts":
    'declare const logger: any;\nexport class Job {\n  private logger = logger;\n  run() {\n    try {\n      return 1;\n    } catch (error) {\n      this.logger.error({ error }, "failed");\n    }\n  }\n}\n',
  "concatenated.ts": inCatch('logger.error("failed: " + (error as Error).message);'),
  "string-call.ts": inCatch("logger.error(`failed: ${String(error)}`);"),
  "json-stringify.ts": inCatch('logger.error({ detail: JSON.stringify(error) }, "failed");'),
  "to-string.ts": inCatch('logger.error({ detail: (error as Error).toString() }, "failed");'),
  "destructured-rest.ts": inCatch('logger.error({ rest }, "failed");', "{ name, ...rest }"),
  "computed-message.ts": inCatch('logger.error({ detail: (error as Error)["message"] }, "failed");'),
  // Spans lines 7-12; the caught value sits on line 9.
  "multi-line.ts": inCatch('logger.error(\n      {\n        error,\n      },\n      "failed"\n    );'),
};

const allowed: Record<string, string> = {
  "loggable.ts": inCatch('logger.error({ err: loggableError(error), id: 1 }, "failed");'),
  "name-only.ts": inCatch('logger.error({ errName: (error as Error).name }, "failed");'),
  "outside-catch.ts":
    'declare const logger: any;\nexport const run = (error: Error) => logger.error({ error }, "not caught here");\n',
  "not-a-logger.ts": inCatch("throw new Error('wrapped', { cause: error });"),
  "console.ts": inCatch("console.error(error);"),
  "string-of-name.ts": inCatch("logger.error(`failed: ${String((error as Error).name)}`);"),
  "comparisons.ts": inCatch(
    'logger.warn({ known: error instanceof TypeError, timeout: (error as Error).message === "timeout", hasCode: "code" in (error as object) });'
  ),
  "not-a-logger-name.ts": inCatch(
    "const dialog = { error: (e: unknown) => e };\n    const catalog = dialog;\n    dialog.error(error);\n    catalog.error(error);"
  ),
  "count-plus.ts": inCatch('logger.error({ attempts: 1 + 1 }, "failed");'),
  "loggable-in-array.ts": inCatch('logger.error([loggableError(error)], "failed");'),
  "destructured-name.ts": inCatch('logger.error({ name }, "failed");', "{ name }"),
  // A same-named binding inside the catch is a different variable.
  "shadowed.ts": inCatch('for (const error of ["safe"]) {\n      logger.info({ error }, "item");\n    }'),
  // A computed key held in a variable named `message` is still not `.message`.
  "computed-variable.ts": inCatch(
    'const message = "name";\n    logger.info({ v: (error as Record<string, unknown>)[message] });'
  ),
};

// One workspace per tier family: library (packages/types) and next (apps/web).
const workspaces = ["packages/types", "apps/web"];
const staged = new Map<string, Record<string, FixtureDiagnostic[]>>();
const wholeRepo = new Map<string, Record<string, FixtureDiagnostic[]>>();

const hits = (results: Map<string, Record<string, FixtureDiagnostic[]>>, workspace: string, file: string) =>
  results.get(workspace)![file].filter((diagnostic) => diagnostic.ruleId === RULE);

describe(RULE, () => {
  beforeAll(() => {
    const files = { ...flagged, ...allowed, "logged.test.ts": inCatch("logger.error(error);") };
    for (const workspace of workspaces) {
      staged.set(
        workspace,
        lintFixtures(`${root}${workspace}`, files, { env: { OXLINT_SONAR_PARITY: "error" } })
      );
      wholeRepo.set(
        workspace,
        lintFixtures(`${root}${workspace}`, files, { env: { OXLINT_SONAR_PARITY: "off" } })
      );
    }
  }, 120_000);

  test.each(workspaces.flatMap((workspace) => Object.keys(flagged).map((file) => [workspace, file])))(
    "%s: the pre-commit run reports %s",
    (workspace, file) => {
      expect(hits(staged, workspace, file)).toEqual([
        expect.objectContaining({ severity: "error", message: expect.stringContaining("loggableError") }),
      ]);
    }
  );

  // The hook keeps a staged-lines finding only when its span overlaps a staged line. Reporting the whole
  // call, from its first line, fails a staged `logger.error({` around an unchanged `error,` line too.
  test.each(workspaces)("%s: reports the whole logger call, from its first line", (workspace) => {
    // Lines 7-12 hold the call, the caught value sits on line 9: either being staged fails the commit.
    expect(hits(staged, workspace, "multi-line.ts")).toEqual([
      expect.objectContaining({ line: 7, endLine: 12 }),
    ]);
  });

  test.each(workspaces.flatMap((workspace) => Object.keys(allowed).map((file) => [workspace, file])))(
    "%s: allows %s",
    (workspace, file) => {
      expect(hits(staged, workspace, file)).toEqual([]);
    }
  );

  test.each(workspaces)("%s: test files are exempt, as for every staged-lines rule", (workspace) => {
    expect(hits(staged, workspace, "logged.test.ts")).toEqual([]);
  });

  // The backlog (372 calls in 199 files when the rule landed) stays out of `pnpm lint` until it is fixed.
  test.each(workspaces)("%s: the whole-repo lint leaves the rule out", (workspace) => {
    for (const file of Object.keys(flagged)) {
      expect(hits(wholeRepo, workspace, file)).toEqual([]);
    }
  });
});

// The pre-commit runner, end to end: a new raw log fails the commit and is labelled as this repo's rule,
// not a SonarCloud one, while loggableError(error) passes. One run of the runner covers both files: it
// lints type-aware, which takes several seconds on a CI runner.
describe(`${RULE} in the pre-commit runner`, () => {
  const fixture = "packages/types/loggable-error-fixture.ts";
  const clean = "packages/types/loggable-error-clean-fixture.ts";
  let result: SpawnSyncReturns<string>;
  let output = "";

  beforeAll(() => {
    writeFileSync(`${root}${fixture}`, inCatch('logger.error({ error }, "failed");'));
    writeFileSync(`${root}${clean}`, inCatch('logger.error({ err: loggableError(error) }, "failed");'));
    result = spawnSync(process.execPath, ["scripts/lint-staged-oxlint.mjs", fixture, clean], {
      cwd: root,
      encoding: "utf8",
    });
    output = `${result.stdout}${result.stderr}`;
  }, 120_000);

  afterAll(() => {
    rmSync(`${root}${fixture}`, { force: true });
    rmSync(`${root}${clean}`, { force: true });
  });

  const ruleLines = (file: string) =>
    output.split("\n").filter((text) => text.startsWith(file) && text.includes(RULE));

  test("fails on a new raw log, labelled as new code", () => {
    expect(result.status).toBe(1);
    expect(ruleLines(fixture)).toEqual([expect.stringContaining("error (new code)")]);
    expect(ruleLines(fixture)[0]).not.toContain("SonarCloud");
  });

  test("passes loggableError(error)", () => {
    expect(ruleLines(clean)).toEqual([]);
  });
});
