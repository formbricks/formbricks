# A fixed email may insert an invite link, and nothing else

When a Send email step takes its recipient from a Variable, the email must be fixed: its subject and body insert no Variable and no survey answer, and no response data is attached (ADR 0057). Whoever calls a Webhook Secret URL picks the recipient. If they also picked the text, a leaked URL would send any message, links included, from the customer's sender address, or have data the workflow fetched mailed to them. The Survey link chip was the one exception, and it is gone (ADR 0080). Without a new exception, the main use of invites in a workflow can't be built: a webhook arrives, and the customer it names gets an email with their invite link.

So a fixed email's body may insert exactly one kind of Variable: the link of a Create invite step that runs before it, `steps.<stepId>.surveyInviteLink`. The subject stays fixed, and so does everything else. An invite link carries a token and nothing more (ADR 0091), so it shows the recipient nothing about the run.

Two rules for the Create invite step whose link goes into a fixed email:

- **Its extra link parameters may use payload Variables and fixed text, but no other step's output.** Parameters are visible in the URL, so an HTTP request's answer in one of them would be mailed to an address the caller picked. Enable refuses it. This is the rule the chip's Embedded Data had.
- **Its Embedded Data may use any Variable.** The values stay on the invite and reach a browser only where the survey's own page evaluates them (ADR 0095).

The link can stand in an email body in two ways. Inserted with @, it is sent as a clickable address, as the chip's link was. Or it is the target of a link whose text the author typed, such as "Start the survey", set with the body toolbar's link button. That text is fixed, and the target is the step's link and nothing else: no other Variable can be a link's target, and nothing stands before or after the link in it. So whoever calls a Webhook Secret URL still picks neither the email's wording nor where its link leads. In a fixed email an invite link is the only target the button offers.

> Update: an email that is not fixed may also take a Response completed run's `response.responseLink` as a link's whole target, or insert it with @ as a clickable address. The server builds that link from the app's address, and the runner sends the one it built, never a survey field of the same name, so a respondent can't choose where it leads. A fixed email still takes invite links only. Its subject may insert Variables, filled in as plain text; a fixed email's subject still inserts nothing.

> Update (10 Dec 2026, Brand Kits for Emails): a fixed email may also link to a web address the author typed, as a link or a button. That address is fixed text, like the rest of the body, so whoever calls a Webhook Secret URL still picks neither where the link leads nor its wording. The server never refused it; only the body's link button left it out. A link whose target is a Variable still takes an invite link only.

## Considered Options

- **The email stays fully fixed**: no new rule, but a workflow with a Webhook trigger could email no survey link at all.
- **Any Variable in the link parameters**: `lang` from a CRM lookup would work in a fixed email too, but so would any fetched value, sent to whoever the caller names.
- **No step output in the Embedded Data either**, as on the chip: there the values were in the URL. On an invite they stay on the server.
- **The parameter rule for every Create invite step**, wherever its link goes: one rule to explain, but it would stop a Response completed workflow from taking the language from a lookup, where nobody outside picks the recipient.
- **The link only as a visible address**: nothing to add to the email editor, but the email then shows an address that ends in 22 random characters where the author wants "Start the survey". The text is the author's either way.
- **Any Variable as a link's target**: a payload value there would let the caller choose where the email's link leads.

## Consequences

- Enable checks across two steps: a fixed email that inserts a link makes that Create invite step's parameters subject to the rule.
- A leaked Webhook Secret URL lets its holder have invite links mailed to addresses of their choice. Each link is one entry to the survey, with the Embedded Data that the caller's payload set. The cap of 50 emails an hour per workflow for an address from a Variable bounds it.
- A survey that shows an Embedded Data field to the respondent, with recall, shows it to whoever opens the link. A field filled from a step's output then reaches the address the caller picked through the survey itself. That is the survey author's choice, and the docs say so.
- Enable also reads the links in the body: a link whose target is a Variable has to name the link of a Create invite step that runs before the email. The code that cleans the body's HTML has to keep such a target.
