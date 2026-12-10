# An email style follows its kit's survey style, never a survey's own styling

A brand kit's email style stores only the fields an owner has set; every field left unset follows the kit's survey style, read each time an email is built, so a later change to the survey style reaches emails too. Where the survey style has no value, the email takes what the survey itself shows (for example, Card text takes the headline colour a survey derives from its brand colour), never Formbricks' old email colours. A survey's own styling ("Use custom styling for this survey") never reaches its emails: follow-ups and the verification email wear the survey's kit's email style, because the email style is defined and previewed on the kit, and workflow emails often have no survey at all. A survey that needs another email look uses another kit; the survey's Styling tab says so when its own styling is on.

## Considered Options

- **Copy the survey style into the email style when a kit is made.** Rejected: the copy would drift as soon as the survey style changes, and owners would set a brand up twice.
- **Resolve unset fields against the survey's effective look, survey-level styling included.** Rejected: the same kit would send differently styled emails per survey, and the kit editor's preview could not show what respondents get.

## Consequences

- One resolver turns a kit into an email style; the preview, the test email and every send go through it on the server.
- A text colour that follows the survey style (Brand text, Card text, Canvas text) is kept only when it is readable on its resolved background; otherwise the email takes black or white. A survey's button has a colour of its own, which can differ from the brand colour, and an owner can set Brand for emails alone, so the survey's text colour is not always readable in the email.
- The survey embed preview email is not a respondent email: it goes to the member who asked for it, and the copied embed code has no frame. Its frame keeps the Formbricks look, and only the survey card inside wears the survey's kit.
- The email logo has three states: follow the kit's survey logo, a logo of its own, or none. A respondent email whose logo resolves to nothing shows no logo, never the Formbricks logo.
- The upgrade leaves every field unset except the logo, which takes the organization's former email logo where one was set, and "none" where the organization had removed it.

> Update (10 Dec 2026, Brand Kits for Emails): a kit's survey emails (follow-ups and the link-survey verification email) can keep Formbricks' look. The email style gets a per-kit switch, `styleSurveyEmails` (unset is on), and the upgrade turns it off on every kit that exists then, so existing customers' respondents keep the email they know until an owner switches the style on. Off, those emails send as before email styles: no style, the kit's email logo the way the organization's email logo worked (its own logo, none, otherwise as team emails resolve it), the verification email's "The Formbricks Team" sign-off, and the organization's respondent-email branding switch still deciding the Formbricks line. Workflow Send email steps always use the kit's style, and kits made after the upgrade start with it on. This partly reverses the earlier choice that every respondent email switches to its kit's style on release (D1).

> Update (10 Dec 2026, Brand Kits for Emails): an email style also picks a font, from a fixed list of email-safe fonts (system, Arial, Helvetica, Verdana, Tahoma, Trebuchet MS, Georgia, Times New Roman, Courier New), stored as a key and turned into a CSS stack on the server, so no owner-written CSS reaches an email. Unlike the other fields it doesn't follow the kit's survey style, whose fonts are web fonts mail clients don't load: unset is the reader's system font, as before. This replaces "the reader's system font, no font setting".
