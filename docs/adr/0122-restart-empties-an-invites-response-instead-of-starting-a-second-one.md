---
status: proposed
---

# Restart empties an invite's response instead of starting a second one

Restart normally leaves the earlier answers alone: they stay as a partial response, and the next answer creates a new response. That is the safe choice on a shared computer, where the earlier answers may be someone else's. A survey invite can't work this way, because it has at most one response (ADR 0094). So on an invite, Restart deletes the answers from that response and the respondent goes on in it. The invite, its contact and its Embedded Data stay.

After a Restart the survey is empty: the answers a link fills in and the question it starts at belong to its first opening. Otherwise an email embed's link would save its answer again by itself. Restart also takes both out of the page's address, so a reload before the next answer opens the survey empty too. The new response still remembers those answers as seen, so reloading the page doesn't replace what the respondent answered since, while a click on another answer in the email does.

## Considered Options

- **Detaching the old response from the invite and creating a new one**: keeps the old answers, but the response loses the person it belongs to, and one invite then counts as two responses.
- **No Restart on invites**: the product decision is that every survey shows the same line (ENG-8072).

## Consequences

- The deleted answers can't be brought back, which is why Restart says so and asks for a second click.
- On other links and website surveys, a restarted survey counts as two responses once the respondent answers again, also for billing.
