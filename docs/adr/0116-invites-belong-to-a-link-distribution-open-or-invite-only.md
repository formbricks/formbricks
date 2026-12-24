# Invites belong to a Link distribution, open or invite-only

Every survey invite belongs to one Link distribution of its survey, and the API, MCP and workflows must name it. A QR code, Social post or embed never holds invites: each is one shared address, not one per person. A Link that anyone may answer can still hold invites. Its "Only people with an invite" setting decides only whether the Link's own address also takes responses, not whether it may have invites.

We allow invites on open Links because invites and the open link already coexist on a survey today. Limiting invites to invite-only Links would force the migration to make a second, hidden distribution for every survey that has invites.

## Consequences

- Existing invites and workflow Create invite steps move to the survey's Survey link.
- The "Invite only" badge in the list follows the setting, and a Link's invite list shows whenever it has invites.
