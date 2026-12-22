/**
 * The setup proof cookie's name, without the `__Host-` prefix it gets on HTTPS. On its own so the Sentry
 * scrubber can use it without loading the database and secrets behind `setup-authorization.ts`.
 */
export const SETUP_PROOF_COOKIE_BASE_NAME = "formbricks.setup_proof";
