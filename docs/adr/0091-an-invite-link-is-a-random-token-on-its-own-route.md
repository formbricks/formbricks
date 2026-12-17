# An invite link is a random token on its own route

An invite link is `<public domain>/i/<token>`. `/i/` is a page of its own beside `/s/` (multi-use and single-use links) and `/c/` (personal links); all three render the same survey component, and none redirects to another. The token is 22 random letters and digits (base62, about 131 bits) from the system's secure random source. The invite stores it twice: as a SHA-256 hash, which is unique and is what an open looks the invite up by, and as a copy encrypted with `ENCRYPTION_KEY`, so the API and the Create invite step can return the same link again for the same external reference. This is how the Webhook Secret URL stores its token (ADR 0057).

Nothing but the token names the invite, so the survey ID, the contact and the Embedded Data stay out of the link. Link parameters (`lang`, answer prefill, `startAt`, UTM) are an ordinary query string after the token. The API always returns the bare link; the Create invite step and API callers append parameters themselves, and the invite stores none of them. The link itself is not stored either: it is built from the token and the current public domain each time it is returned.

The token's length is the protection against guessing. `/i/` has no rate limit in the app, as `/s/` and `/c/` have none: a limit per IP address would have to run before the lookup on every open, and it would block an office or a mobile carrier whose people open their invites at the same time. A token of the wrong shape is refused before any database read, and misses are counted.

An unknown or malformed token shows the generic "link invalid" screen without workspace branding, with HTTP 404. An expired, revoked or answered invite shows its own screen. The two may differ because a token can't be guessed: whoever holds a dead one learns only that it was real.

Outside its storage, an invite link is handled like a personal link, not like the Webhook Secret URL. Our own log lines never contain the token: they name the invite by its ID, or by a short fingerprint of the token when it matched nothing. Error reports, traces and analytics keep the request path. The response's `meta.url` keeps the address the respondent opened, token included. The app's referrer policy already hides the path from other sites, and a workspace's custom scripts run on `/i/` as on every link survey.

## Considered Options

- **A variant under `/s/`** (`/s/<surveyId>?invite=<token>` or `/s/<token>`): no new route, but the first is longer, shows the survey ID and puts the token among parameters that tools strip or reorder; the second makes `/s/` guess whether a segment is a survey ID or a token. Either way every check on `/s/` (PIN, single-use, `?userId=`) would need an invite exception.
- **A plain-text token column**: simplest, but anyone who can read the database, a backup or a replica holds a working link for every open invite.
- **A token derived from the invite ID** (an HMAC with a server key): saves the encrypted column, but the invite ID travels to API callers, workflow runs and response payloads, so the key alone would mint any link, and the key could never change without breaking "same reference, same link".
- **A signed JWT, as `/c/` uses**: needs no lookup to reject a forgery, but it is several hundred characters long, too long for an SMS, and an invite is a stored row anyway.
- **base64url, as the webhook token uses**: one line of code, but a link can then end in `-` or `_`, which auto-linkers in mail, SMS and chat tools may leave out of the link.
- **Redacting the token from error reports, traces and analytics**, as for the Webhook Secret URL: rejected to keep invite links and personal links under one rule. An invite link stops working once its response is completed, and `meta.url` holds it anyway.

## Consequences

- The invite has two token columns, a hash and an encrypted copy, where the first data model had one `token`. Returning a link costs one decryption, and an invite's link can't be read without `ENCRYPTION_KEY`.
- The hash protects an invite only until its response starts. From then on `meta.url` holds the link in the database, in exports and in webhook payloads, until the response is completed.
- A workspace's own analytics, people with access to error reports or traces, and load-balancer logs can see invite links. Each link is good for one response.
- `/i/` joins the routes served on the public domain.
- When an installation changes its domain, the API returns existing invites with the new domain, and their tokens stay the same. Links already sent keep the old domain and work only while it still leads to the installation: with a public domain set, survey routes answer on that host alone, so the operator has to redirect the old host to the new one. `/s/` and `/c/` links behave the same way.
