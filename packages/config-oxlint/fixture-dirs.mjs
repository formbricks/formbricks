/*
 * Lint regression tests write throwaway fixtures into real workspaces, inside directories named with
 * this prefix, and delete them as soon as oxlint has run. Some fixtures are `*.test.ts` files, so every
 * vitest config whose root receives such a directory excludes `FIXTURE_DIR_EXCLUDE`: a suite that
 * collected one mid-run would fail to load it once it is gone (ENG-7783). For the same reason, a test
 * that walks a workspace's source tree skips these directories (`isFixtureDir`): a path it listed can be
 * gone before it reads it (ENG-7802).
 */
export const FIXTURE_DIR_PREFIX = "oxlint-fixtures-";
export const FIXTURE_DIR_EXCLUDE = `**/${FIXTURE_DIR_PREFIX}*/**`;

/** Whether a directory name is one of these throwaway fixture directories. */
export const isFixtureDir = (name) => name.startsWith(FIXTURE_DIR_PREFIX);
