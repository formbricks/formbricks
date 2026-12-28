# A preview link is a token on its own route, and readers get it

A preview link is `<public domain>/preview/<token>`: one per survey, off until someone who can edit the survey turns it on. `/preview/` is a page of its own, so `/s/` keeps refusing drafts, archived surveys and web/app surveys with no exception in it (ENG-4032). The token is made and stored as an invite's is (ADR 0091): 22 random base62 characters, kept as a unique SHA-256 hash and a copy encrypted with `ENCRYPTION_KEY`. It sits in a table of its own with the on/off flag, one row per survey, so a copied survey starts without one and no read of a survey carries it. Turning the link off keeps the token; a reset replaces it.

A preview link belongs to the survey and is not a distribution. A distribution collects responses and exists for link surveys only; a preview collects none and covers web/app surveys too.

While the link is on, the API and MCP return its address to every caller who can read the survey. This differs from an invite link, which only writers get (ADR 0077), because whoever holds an invite link can answer in the invitee's place. A preview link only shows the survey, which a reader can already read. Turning it on, turning it off and resetting it need write access to the survey. While it is off nobody gets the address, writers included, so no one passes on a dead link. Over MCP, turning it on and resetting it need the user's confirmation: the first shows an unreleased survey to anyone with the address, the second breaks the link reviewers hold.

An editor's own preview doesn't use the link. It is a signed-in page on the app domain that draws the same preview, because the survey domain may be another host where the app's session doesn't exist.

## Considered Options

- **A token parameter on `/s/<surveyId>`**: no new route, but every check on `/s/` (status, PIN, single-use, email verification) would need a preview exception, and a mistake in one would open drafts to the public.
- **Columns on the survey**: no join, but every copy, export and API read of a survey would have to leave the token out.
- **A plain-text token**: simpler, but a database copy or backup would then hold working links to unreleased surveys.
- **The address for writers only**, as for invites: one rule for both kinds of link, but a read-only member could copy the link in the app and not through the API.
- **A short-lived signed link for editors**: truly the same page as the reviewer's, but it stops working on a later reload, and anyone given the address could open it until then.

## Consequences

- A preview link has no expiry and isn't tied to who copied it. A member who loses access can still open one they copied, until someone resets it or turns it off.
- `/preview/` joins the routes served on the public domain.
- `?preview=true` on `/s/` stays for the website and email embed previews. It opens only what the live link opens.
