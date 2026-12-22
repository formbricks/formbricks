# A new instance prints its setup token

A new self-hosted instance generates a setup token, prints it to its standard output and asks for it before anyone can create the first administrator, by email or SSO. This can't be turned off; an operator can only choose the token with `SETUP_TOKEN`. It is the one secret Formbricks prints: being able to read the container's output is the proof that someone runs the instance.

## Considered Options

- **Leaving the token opt-in** (`SETUP_TOKEN` only, as in 6.3): rejected because the instances at risk are the ones whose operator never read about it.
- **Generating it, with a setting to turn it off**: rejected because every guide would tell people to set it. An automated install sets `SETUP_TOKEN` instead.
- **A time limit on open setup** (Portainer): rejected because it leaves a window open and locks out a slow operator.
- **Deriving the token from `ENCRYPTION_KEY`** instead of storing one: rejected because it would never change, and it would tie a printed value to a key that protects data.
- **Printing it through the logger**: rejected because a higher `LOG_LEVEL` would hide it and the OpenTelemetry export would send it to a log backend.

## Consequences

- The token is written with `process.stdout.write`, on every start until setup is done. Nothing else may print a secret this way.
- Whoever can read the container's logs before setup is done can claim the instance. The token is deleted in the transaction that records setup as complete, so old logs are worth nothing.
- The token is random (256 bits) and stored encrypted, so replicas and restarts agree on one value. If it can't be read, setup stays closed.
- The browser exchanges the token for a signed cookie that lasts 10 minutes. The token is never in a URL and never reaches an identity provider. An SSO sign-in counts only in the browser that started it with that cookie.
- Cloud, development and E2E runs (`SIGNUP_ENABLED`) don't generate a token.
