# An email style follows its kit's survey style, never a survey's own styling

A brand kit's email style stores only the fields an owner has set; every field left unset follows the kit's survey style, read each time an email is built, so a later change to the survey style reaches emails too. Where the survey style has no value, the email takes what the survey itself shows (for example, Card text takes the headline colour a survey derives from its brand colour), never Formbricks' old email colours. A survey's own styling ("Use custom styling for this survey") never reaches its emails: follow-ups and the verification email wear the survey's kit's email style, because the email style is defined and previewed on the kit, and workflow emails often have no survey at all. A survey that needs another email look uses another kit; the survey's Styling tab says so when its own styling is on.

## Considered Options

- **Copy the survey style into the email style when a kit is made.** Rejected: the copy would drift as soon as the survey style changes, and owners would set a brand up twice.
- **Resolve unset fields against the survey's effective look, survey-level styling included.** Rejected: the same kit would send differently styled emails per survey, and the kit editor's preview could not show what respondents get.

## Consequences

- One resolver turns a kit into an email style; the preview, the test email and every send go through it on the server.
- The email logo has three states: follow the kit's survey logo, a logo of its own, or none. A respondent email whose logo resolves to nothing shows no logo, never the Formbricks logo.
- The upgrade leaves every field unset except the logo, which takes the organization's former email logo where one was set, and "none" where the organization had removed it.
