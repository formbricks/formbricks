---
status: superseded by ADR-0090
---

# An unfinished invite shows its earlier answers only to the browser that started it

An unfinished survey invite is continued when its link is opened again. Continuing with the earlier answers on screen means the server sends stored answers to a browser, which no survey link does today: a personal link and a single-use link reopen the same response, but the browser learns only the response's ID and starts empty at the first question. An invite link is the only thing its holder needs, and links travel. They are forwarded, sit in shared mailboxes, are opened by mail scanners that run pages, and are kept in the response's `meta.url`. If the link alone were enough, every holder could read what the respondent typed so far.

So the earlier answers go only to the browser that started the response. When a save creates the invite's response, the server makes a random key, stores its hash on the invite, and sets the key as a cookie in that browser. The call that opens the invite (ADR 0093) returns the earlier answers only when it carries both the invite's token and that key. ADR 0074 says what it returns and how the survey starts from it.

Only the browser whose save created the response gets the key, and only then. A browser that continues the response without the key (ADR 0094) is never given one, however much it writes: otherwise a stranger would save one answer, reload and read everything. A lost key can't be recovered, so a cleared cookie or a private window makes a browser like any other.

Any other browser still opens the link and writes to the same response. It starts empty at the first question, as a personal link does, and its answers replace the earlier ones where it answers again; what it doesn't answer again is kept. Starting at the first question is also what keeps logic and recall working there: the respondent answers the path again, so the browser has every answer a later block reads. The call that opens the invite tells that browser only that a response exists, so the page can say, outside the survey, that the survey was started in another browser and that answering here replaces those answers.

Writing needs the token alone. Whoever holds the link can add or change answers and complete the response, as on a personal link; the key decides only who reads. This holds for every invite. There is no survey setting.

The cookie is one per invite, HttpOnly, sent only over HTTPS, and scoped to the path of the call that opens the invite, so it travels on no other request. It is `SameSite=Lax`, so it is not sent when the survey sits in an iframe on another site, and an invite embedded there always starts at the first question. It lives until the invite's expiry, or one year when the invite has none, and the server deletes it when the response is completed.

## Considered Options

- **The link alone is enough**, as the emailed personal links of other survey tools work: the simplest to build and it continues on any device, but everyone who holds the link reads the answers typed so far.
- **A code sent by email when a new browser opens the link**: an invite stores no address and Formbricks sends nothing for it, so only invites whose contact has an email could use it.
- **The same browser only, and the link refuses elsewhere**: the real respondent is locked out whenever the cookie is gone.
- **Requiring the key to write as well**: the same lock-out under another name.
- **Keeping the answers only in the browser's own storage**, as offline support does: no cookie, and nothing leaves the server, but every script on the survey's domain can read that storage, and on a self-hosted instance the custom scripts of every workspace run there. A script can't read an HttpOnly cookie.
- **Another browser continues at the right block without being shown the answers**: logic and recall are evaluated in the browser from the earlier answers, so the server would have to send those answers anyway or run survey logic it doesn't run today.
- **A key for any browser that saves an answer**: a stranger with the link earns one with a single save.
- **One cookie that identifies the browser across all invites**: fewer cookies, but an identifier that ties one browser's responses together across surveys.
- **A survey setting that shows the earlier answers on any device**: a second behaviour to test, document and keep. It can be added later.

## Consequences

- An invite link sets a cookie, the first a link survey sets. It is set only after the respondent saves an answer, and the documentation has to name it for customers with a cookie policy.
- The invite gains one column for the key's hash.
- "Continues on another device" means less here than in tools that continue from the link alone: the link works there, but the survey starts at the first question. The documentation says so, and says why: the earlier answers are shown to nobody but the browser that gave them.
- A shared computer is not protected when two people use the same browser profile.
- A response that two browsers wrote to holds the answers of both. The record of what was not shown removes answers on a path the later browser no longer took.
- The notice tells a stranger who holds the link that someone started the survey, and nothing else.
- Showing the earlier answers on any device, by a survey setting or after a code by email, can be added later without changing what is stored.
