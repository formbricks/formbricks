# An invite is opened by the call that fetches its survey

The first open of a survey invite locks its Embedded Data and makes it Opened. Mail scanners and the link previews of chat and SMS apps fetch links too, and on `/s/` and `/c/` the page itself carries the survey, so there any fetch of the link would be an open. The invite page therefore comes without the survey. `GET /i/<token>` runs the checks below and returns either a screen that says why the link can't be answered, or a page that holds no survey and no Embedded Data. The browser then asks for the survey with one `POST` to an internal endpoint, naming the invite by its token. That call runs the same checks again, returns the survey with the Embedded Data its recall and logic use, and sets `openedAt` in the same step if it is empty. This is how a PIN-protected survey already gets its survey, from the PIN check.

So the values leave the server in the request that locks them, and a plain fetch of the link, a link preview and a scanner that doesn't run JavaScript neither lock the invite nor open it. A scanner that runs the page like a browser still does, so Opened remains an upper bound on people.

The checks run in this order, and the first that applies decides what the link shows:

1. The token is unknown or malformed: the generic "link invalid" screen with HTTP 404 (ADR 0091). A deleted survey takes its invites with it, so its links end here.
2. The survey is a draft, archived or not a link survey: the same 404 as on `/s/`.
3. The invite is revoked, completed or expired: its own screen (ADR 0069 has the order).
4. The survey is paused, scheduled or closed: the screens `/s/` shows, including the survey's own closed message.
5. Otherwise the survey opens. A started invite can't continue while its survey is paused or closed, as on every survey link.

The three invite screens are generic: none shows the survey's name, the contact or an answer, so a stranger holding a forwarded link learns only that it was real and why it is dead. Completed and expired reuse the "already answered" and "link expired" screens of personal links, and revoked gets a new one. They keep the branding and the HTTP 200 of today's screens, and have no custom text. A completed invite never shows the survey's ending card, which can repeat answers and Embedded Data.

The first response of a live invite still carries the title and link preview that `/s/` shows for its survey: the custom link title, else the welcome card's headline, else the survey's name, with the preview image. They are the same for every invite of the survey and say nothing about the invite, its contact or its Embedded Data, and reading them neither opens nor locks the invite. The preview carries no address of the survey, because the survey ID stays out of invite links (ADR 0091). An unknown, revoked, completed or expired invite gets the generic title, as its screen is generic.

A submit refused halfway, because the invite was revoked or because the first answer arrived after the expiry, shows the survey's existing "could not be submitted" error. Reloading then shows the revoked or expired screen.

## Considered Options

- **The page carries the survey and the page request is the first open**, as on `/s/`: no new endpoint, but a link preview or a `curl` locks the Embedded Data seconds after the link is sent, and Opened counts every fetch.
- **The page carries the survey and a separate browser signal locks it**, as the Display call does: a plain fetch still receives the values, and they could change between being sent and being locked.
- **Locking at the first submit**: exact, but a respondent could see one value in the survey while another is stored.
- **Telling bots from people by user agent**: a list that is never complete.
- **A generic title for every invite, replaced by the browser once the survey loads**: a link preview in a chat or SMS app would say nothing, and the tab title would need new code in the page.
- **One screen for every dead invite**: tells a stranger the least, but a respondent can't tell the sender what happened, and one who already answered gets no confirmation.
- **The survey's state before the invite's**: an answered invite on a paused survey would say "Survey paused".
- **Swapping to the revoked or expired screen inside the survey when a submit is refused**: needs a new error code and new screens in the survey runtime for two rare cases.

## Consequences

- `/i/` loads its survey differently from `/s/` and `/c/`: one more internal endpoint, and one more round trip before the survey appears. All three still render the same survey component.
- The call that opens the invite is also where the invite's Embedded Data reaches the browser, and where the earlier answers of an unfinished invite can be loaded.
- The checks live in one function that the page, the open call and the response writes all use.
- Opening a link whose invite or survey can't be answered never sets `openedAt`.
