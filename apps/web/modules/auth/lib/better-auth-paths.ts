/**
 * Better Auth's email-and-password sign-in endpoint, as `ctx.path` and the database-hook context name it.
 * One definition, so the hooks that single out a password sign-in (the session gate, the sign-in budget,
 * the audit trail) can't drift apart. Free of server-only imports so any module can read it.
 */
export const PASSWORD_SIGN_IN_PATH = "/sign-in/email";
