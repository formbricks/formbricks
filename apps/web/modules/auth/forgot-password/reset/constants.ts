/**
 * The reset success page's query parameter for a reset that changed the password but couldn't sign out
 * every other device (Better Auth's session-cache cleanup failed after the commit). Shared by the form that
 * sets it and the page that reads it.
 */
export const RESET_OTHER_SESSIONS_PARAM = "otherSessions";
export const RESET_OTHER_SESSIONS_ACTIVE = "active";
