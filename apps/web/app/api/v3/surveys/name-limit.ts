/**
 * Longest survey name a v3 PATCH takes (ENG-7264). A patch of only the name is not measured against the
 * stored-size cap (`stored-size.ts`), so its one unbounded field is bounded here instead. Create needs no
 * cap of its own: it is always measured. Stored surveys and Formbricks files are read without it, so a
 * survey with a longer name stays patchable and its export still imports. Its own module so the rename
 * form can share it without pulling the v3 schemas into the client bundle.
 */
export const V3_SURVEY_NAME_MAX_CHARS = 2000;
