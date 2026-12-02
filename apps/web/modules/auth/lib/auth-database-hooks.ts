import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { accountDeletionAfterUserDelete } from "@/modules/account/lib/better-auth-account-deletion";
import { ssoDatabaseHooks } from "@/modules/ee/sso/lib/better-auth-hooks";
import { recordActivityOnSessionUpdate } from "./better-auth-last-active";
import { auditSignOutOnSessionDelete } from "./better-auth-observability";
import { gateSessionCreate } from "./better-auth-session-create-gate";
import { passwordResetFollowUps } from "./password-reset-follow-up-actions";

// SSO sign-up flow — email-verification, identity denormalization, and JIT provisioning
// (gate + writes) re-expressed as Better Auth database hooks (design doc §13). Verify-before-link
// recovery is the remaining Phase 5c work. The session hook is the isActive gate (reject
// deactivated users before a session is created — parity with authOptions, covers every sign-in
// path), and records every session renewal as the user's last activity (`User.lastActiveAt`, the data
// retention members clock). A completed sign-in is recorded by plugins in auth.ts, not here: a session
// created here may still be withdrawn by the two-factor plugin (ENG-3271) — the `signedIn` audit by
// `signInAuditPlugin`, the activity by `lastActivePlugin`. The same create gate refuses a password
// sign-in for an account that must use SSO (ENG-2590).
export const authDatabaseHooks = {
  ...ssoDatabaseHooks,
  user: {
    ...ssoDatabaseHooks.user,
    // Account deletion's post-commit cleanup (Brevo, audit, email), here rather than in
    // `deleteUser.afterDelete` so it also runs when the session-cache cleanup fails after the commit.
    // Scoped to the /delete-user routes inside the hook. See better-auth-account-deletion.ts.
    delete: { after: accountDeletionAfterUserDelete },
  },
  account: {
    ...ssoDatabaseHooks.account,
    create: {
      ...ssoDatabaseHooks.account?.create,
      after: async (account, context) => {
        await ssoDatabaseHooks.account?.create?.after?.(account, context);
        await passwordResetFollowUps(account, context);
      },
    },
    update: { after: passwordResetFollowUps },
  },
  session: {
    create: {
      before: gateSessionCreate,
    },
    update: {
      after: recordActivityOnSessionUpdate,
    },
    // The `userSignedOut` audit, for `/sign-out` only (see the hook for the other deletions it skips).
    delete: {
      after: auditSignOutOnSessionDelete,
    },
  },
} satisfies NonNullable<BetterAuthOptions["databaseHooks"]>;
