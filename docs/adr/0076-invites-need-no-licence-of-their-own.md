# Invites need no licence of their own

No licence feature gates the invites API. Making, reading, changing and revoking an invite without a contact works on every installation and plan, as single-use links, PIN protection and Embedded Data do. What is licensed today stays licensed, and nothing else is added:

- **A contact on an invite needs the contacts licence.** A create call in which any row names a contact is refused with 403 when the organization doesn't have it, as every contacts route answers. Rows without a contact are not affected.
- **The Create invite step needs the workflows licence**, like every workflow step.

This follows the lines that already exist: what a link survey does by itself is free, contacts are licensed, workflows are licensed. An invite is a link feature of a survey until it names a contact or is made by a workflow.

Because nothing gates the invite itself, nothing can lapse for it. Its link opens, is answered and is continued whatever happens to the contacts or the workflows licence. An invite made by a workflow outlives the workflows licence. Only the contact on the response depends on a licence, at the moment the response is created (ADR 0094).

The create call refuses a contact loudly where the response path drops it quietly, on purpose. On the response path the person stopped would be the respondent, who can't fix a licence. On the create call the caller is the customer, and an invite made without the contact they named would only show up later as responses tied to nobody.

## Considered Options

- **The workflows licence gates the API**: invites would be paid from the first release, but a survey API would depend on a workflow feature, and the licence our CI runs with doesn't grant workflows, so the contract tests would only ever check the 403.
- **A licence feature of its own**: the clearest gate, but it needs the licence server and a Cloud plan entry, and rules for what existing links do when it lapses.
- **Ignoring the contact when the contacts licence is missing**: no call fails, but what the caller asked for is dropped without a word.

## Consequences

- A gate can't be added after the first release without breaking callers, so this is decided for good. Charging for invites later would have to work another way, such as a count.
- Invites are not billed, and nothing caps how many a survey holds. Their number is bounded only by the create call's rate limit until Data Retention removes unanswered ones.
- The contract tests run against real invites in CI. Only the contact branch needs the contacts licence there.
- A Create invite step that names a contact fails its run once the contacts licence lapses, unless the step handles that case itself. A workflow in an organization without the contacts licence should not offer a contact on the step at all.
