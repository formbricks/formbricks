# A Pop-up stores its own brand kit, as a relation

A Pop-up names the brand kit it wears in a `brandKitId` column on the `Creative` row, a foreign key that refuses to delete a kit while a Pop-up uses it. The column is `null` for Feedback buttons and Banners, which keep deriving their look from the kit of the survey they open, or from the Workspace default kit. A new Pop-up starts with its workspace's Workspace default kit, and changing that default later does not move it, the rule surveys and Send email steps follow (ADR 0067, ADR 0097). A survey shown inside a Pop-up is drawn in the Pop-up's kit, not its own, because one survey can sit in Pop-ups of different brands.

## Considered Options

- **Derive the kit from the survey, as the other creatives do.** Rejected: a Pop-up can have no survey, and product decided that the Pop-up picks its kit and the survey inside follows it.
- **`brandKitId` inside the styling JSON, as a Send email step keeps it in its config (ADR 0097).** Rejected: a workflow definition is versioned JSON with no row per step, so a column was not possible there. A creative is one row, and a column gives the delete guard, the usage count and the join for free, where JSON needs a query over every creative and a lock on save.
- **No stored kit: always the current Workspace default kit.** Rejected: switching the default would change the look of every live Pop-up on customers' sites without anyone opening one.

## Consequences

- The public API shows the kit as `styling.brandKitId`; the serializer moves it to and from the column, so the stored styling JSON does not hold it.
- A kit's usage (delete, narrowing the workspaces it is available in, the save warning) now counts Pop-ups next to surveys and Send email steps.
- The column is nullable and unused by two of three creative types, the cost of keeping one `Creative` table (ADR 0003).
- Editing a kit restyles every Pop-up that uses it at the next delivery; only the choice of kit is fixed per Pop-up.
