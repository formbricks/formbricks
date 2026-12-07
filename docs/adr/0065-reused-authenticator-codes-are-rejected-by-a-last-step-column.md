# Reused authenticator codes are rejected by a last-step column on `TwoFactor`, claimed in a Better Auth `hooks.before`

Better Auth's two-factor plugin accepts an authenticator code again for as long as it is valid (about 90 seconds with its ±1 window), which RFC 6238 §5.2 and NIST SP 800-63B-4 both forbid (ENG-7599). So `TwoFactor` carries a nullable `lastAcceptedStep` column of ours, and a root `hooks.before` on `/two-factor/verify-totp` finds the step the code matches with Better Auth's own OTP primitive and claims it with a conditional update (`lastAcceptedStep IS NULL OR lastAcceptedStep < step`). If nothing matches or the claim fails, the hook rewrites the code to a wrong-length string, so Better Auth fails the request and counts it toward the attempt budget and the lockout. Root hooks also run for in-process `auth.api.*` calls, so sign-in and the 2FA settings routes share the check and the column.

## Considered Options

- **A key in Valkey per user and step**: rejected. Cloud AWS runs ElastiCache Serverless with a fixed `volatile-lru` policy, which can evict TTL keys under memory pressure and silently reopen replay. The column sits beside `failedVerificationCount` and `lockedUntil`, on a row Better Auth already updates on success.
- **A pnpm patch to Better Auth**: rejected. It means editing compiled dist across two or three files, including the plugin schema, and porting it on every bump. Upstream (#10387) won't take a schema change in 1.x.
- **Narrowing the window to the previous and current step**: not done. It gains little once reuse is refused, and it hurts users whose phone clock runs fast. It stays a one-constant change in the hook.

## Consequences

- The rewrite is load-bearing: near a step boundary, Better Auth's later clock could accept a step the hook never claimed. Don't replace it with an early return.
- A parity test ("our step finder matches" equals "Better Auth `verify` accepts") fails on a Better Auth bump that changes the digits, the period or the hash, narrows the window, or decodes a bare stored secret differently: its codes come from an independent RFC 6238 implementation (otplib), and Better Auth checks them through its own verify-totp route and its OTP primitive, reading the secret as stored. It doesn't catch a widened window in the plugin, which needs nothing: the hook refuses a code outside its own window before Better Auth checks it. Nor does it cover `base32:` secrets, which Formbricks doesn't write; their decoding mirrors Better Auth's `decryptTOTPSecret` and has a unit test (`totp-step.test.ts`). A bump that breaks the parity test is fixed in the hook, not by loosening the test.
- If Better Auth ships its own last-used step (1.8 or later), we move to it and drop our column. The Formbricks-specific name keeps the two from colliding until then.
- One column serves sign-in and settings, so a user going straight from sign-in to turning 2FA off may wait up to 30 seconds for a fresh code.
