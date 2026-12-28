# A distribution's link is `/s/` and its own ID

Each distribution's link is `/s/{distributionId}`. The page looks the ID up as a distribution first and as a survey second, so every `/s/{surveyId}` link, QR code and embed made before distributions keeps opening the survey's Survey link, which keeps that address for good. A pretty URL belongs to one Link and leads to its address. Invites stay on `/i/{token}`: they name a person, not a channel.

## Considered Options

- **`/s/{surveyId}?d={distributionId}`**: deleting the parameter lands on the Survey link and skips a stricter distribution's PIN or invite-only setting.
- **A new prefix, `/d/{distributionId}`**: works too, but `/s/{surveyId}` must still be served forever, and the Survey link would show a different address from the one creators already handed out.

## Consequences

- The survey ID is still visible in the browser's API calls, so a stricter Link only holds if the Survey link is paused too. The UI says so when the Survey link is open next to a stricter Link.
- Every place that builds `/s/${surveyId}` (QR, embeds, the email code, share card, social sharing) builds the distribution's link instead.
