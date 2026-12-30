---
status: proposed
---

# An unfinished website survey shows again until the visitor closes it

While a visitor has a response in progress, its survey ignores "show once", its display limit, the waiting time between surveys and the display percentage. Those settings protect people from being asked again and again, and this person has already started. With "show once", for example, Finish later would otherwise never work. The trigger, the audience, the show conditions and the language still apply. When the response is no longer in progress, it counts as a response again and all settings are back.

With a page view trigger, the survey would then return on every page. So when the visitor closes it, it stays closed for the rest of the visit, as Banners and Pop-ups do. A visitor who only moves to another page didn't close it, and it shows there again.

Showing a survey again to continue it is not a new Display, for links, invites and website surveys alike. Three visits by one person who finishes in the end would otherwise be three opens and a completion rate of 33%, so Finish later would make every survey look worse. It also doesn't restart the waiting time for other surveys.

## Considered Options

- **Keeping the display settings in force**: simple to explain, but most visitors would never get back to what they started.
- **Showing it on every trigger**, closed or not: follows the user story to the letter and annoys everyone who isn't ready to finish.
- **Counting each return as a Display**: no exception to explain, but completion rates stop meaning anything on long surveys.

## Consequences

- The setting has to say that an unfinished survey can show again despite "show once" and waiting times.
- Continued invites counted as a new Display before, so opens on surveys with invites grow more slowly from this release on.
- Only the new website script and mobile apps (ADR 0123) do this. The old script keeps today's behaviour.
