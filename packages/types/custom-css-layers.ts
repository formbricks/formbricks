/**
 * The cascade layers custom CSS is written into.
 *
 * Split from `./custom-css`, which re-exports everything here, so the survey renderer can
 * import them without bundling zod (ENG-7995). Keep it zod-free.
 */

/**
 * Cascade layer order (M2.03). Customer declarations are `!important`, and for important declarations
 * the earlier layer wins, so this reads strongest-first: survey dark > survey base > workspace dark >
 * workspace base > the theme editor and built-in styles.
 */
export const CUSTOM_CSS_LAYER_ORDER = [
  "fb-survey-dark",
  "fb-survey",
  "fb-workspace-dark",
  "fb-workspace",
  "theme",
  "base",
  "components",
  "utilities",
] as const;

export const CUSTOM_CSS_LAYER_PRELUDE = `@layer ${CUSTOM_CSS_LAYER_ORDER.join(", ")};`;
