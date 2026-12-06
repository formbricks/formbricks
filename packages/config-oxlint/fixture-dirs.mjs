/*
 * Lint regression tests write throwaway fixtures into real workspaces, inside directories named with
 * this prefix, and delete them as soon as oxlint has run. Some fixtures are `*.test.ts` files, so every
 * vitest config whose root receives such a directory excludes `FIXTURE_DIR_EXCLUDE`: a suite that
 * collected one mid-run would fail to load it once it is gone (ENG-7783).
 */
export const FIXTURE_DIR_PREFIX = "oxlint-fixtures-";
export const FIXTURE_DIR_EXCLUDE = `**/${FIXTURE_DIR_PREFIX}*/**`;
