/**
 * The integration harness truncates and drops databases, so it refuses to touch one whose name does not
 * end in `_test` (ENG-3802). CI uses `formbricks_ba_test`, local runs the same default, and the
 * workspace's isolated stack `formbricks_it_test`.
 *
 * A misconfigured `TEST_DATABASE_URL`, or a `.env` whose `DATABASE_URL` leaks through, would otherwise
 * point `resetDb` or `globalSetup` at a development database and empty it without a word.
 */
const TEST_DATABASE_SUFFIX = "_test";

/**
 * The Valkey logical database the harness owns: the default for `REDIS_URL` in `setup.ts` and for the
 * flush in `global-setup.ts`, and the only one `resetToCold` flushes. The app's own cache is db 0.
 */
export const HARNESS_REDIS_DB = "15";

export const isTestDatabaseName = (name: unknown): name is string =>
  typeof name === "string" &&
  name.length > TEST_DATABASE_SUFFIX.length &&
  name.endsWith(TEST_DATABASE_SUFFIX);

export const assertTestDatabaseName = (name: unknown, action: string): string => {
  if (!isTestDatabaseName(name)) {
    throw new Error(
      `Refusing to ${action}: database ${JSON.stringify(name)} does not end in "${TEST_DATABASE_SUFFIX}". ` +
        "Point TEST_DATABASE_URL (or TEST_DB_NAME) at a throwaway test database."
    );
  }
  return name;
};
