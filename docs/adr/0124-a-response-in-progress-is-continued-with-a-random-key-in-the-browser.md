# A response in progress is continued with a random key in the browser

A survey link is the same for everyone who opens it, and a website visitor is often anonymous. So before the server returns earlier answers, the browser has to prove that it gave them. When a save creates an unfinished response and Finish later is on, the server makes a random key, stores its hash on the response and gives the key to that browser. The answers stay on the server. Survey invites don't use a key: their token already names one respondent, and any browser that opens the link continues (ADR 0090).

The key decides only who may read the earlier answers. Saving works as before, with the response ID. A key is given only to the save that creates the response, never to a later save, because anyone who knows a response ID could otherwise save once and then read everything. Finishing the response ends its key, whoever finishes it, so a response that is reopened later can't be continued with an old key.

On a link that verifies the respondent's email, the key alone is not enough: the address verified now must be the one the response was started with. Otherwise a second person in the same browser would read the first one's answers and save under their address.

**Links** keep the key in a cookie, one per distribution, that scripts can't read: `HttpOnly; Secure; SameSite=None; Partitioned`, with a name that starts with `__Host-`. Only the survey's own host can set a cookie with that name, so another subdomain can't plant a key and read what the visitor then answers. This one shape works on our own page and inside a website embed, where a `SameSite=Lax` cookie is never sent and Chrome can refuse browser storage altogether. Over plain HTTP, which some self-hosted instances use, it is `SameSite=Lax` without `Secure` and the prefix, and embeds don't continue. The page only checks whether the cookie is there. If it is, the browser makes one call for the earlier answers after the PIN and email checks, so they are never in the page itself, and visitors without a cookie wait for nothing.

Beside the key, the cookie holds a fingerprint of the answers the link itself brought, as an email embed's links do. A reload and a new click look the same to the server, so only a link whose answers differ from the last ones applied replaces an earlier answer. The response's `meta.url` can't tell this: it loses its parameters when "Anonymize responses" is on.

**Website & App surveys** run inside the customer's page, where our own cookie would be a third-party one. The script keeps one localStorage entry per survey, `formbricks-in-progress-<surveyId>`, with the key, the time of the last save and the duration. For "When the browser closes" it uses a session cookie of the same name on the customer's own site instead, because localStorage doesn't notice a browser closing. Logout removes them all. Every tab reads the entries again before it acts on one, so it never brings back a key another tab removed. The time of the last logout stays in an entry without a survey ID, so a first save another tab still had under way stores no key either. The key travels in the request body, never in a URL.

## Considered Options

- **Keeping the answers in the browser**, as offline support does: every script on the page can read them, and the browser's copy and the server's can disagree.
- **The response ID as the proof**: it travels in webhooks, exports and the app.
- **One key per browser for all surveys**: fewer cookies, but it ties one person's responses together across surveys.
- **`SameSite=Lax` on our page and a second cookie shape in embeds**: the server would have to know which of the two it is in.
- **A field in the script's `formbricks-js` storage**: each tab writes back the whole copy it holds in memory, so a second tab would wipe a key the first one just stored.
- **sessionStorage for "When the browser closes"**: it belongs to one tab and ends with it.
- **Requiring the key to save**: a browser that blocks cookies could no longer finish a survey.

## Consequences

- Survey links set their first cookie, and the script can set one on the customer's site. The documentation names both for cookie policies.
- With "When the browser closes", the customer's server receives the key with its page requests. It is their survey, so they can read the answers anyway.
- Another script on a customer's page can read a website survey's key. It can already read what the visitor types there.
- On a shared computer, the next person in the same browser sees the earlier answers until someone restarts. The setting warns about it.
- A cleared, blocked or expired key can't be recovered: the respondent starts empty and the old answers stay as a partial response.
- Safari keeps a cookie in embeds from 26.2 only. Older versions work as before Finish later.
