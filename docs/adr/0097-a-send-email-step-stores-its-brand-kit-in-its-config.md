# A Send email step stores its brand kit in its config

A workflow's Send email step names the brand kit its email wears, as a `brandKitId` in the step's config inside the workflow definition: in the draft and in every published version. Steps pick kits one by one because one workflow can email for more than one brand, and the definition is already the single record of what a step does. A new step starts with its workspace's Workspace default kit, and changing that default later does not move it, the same rule surveys follow (ADR 0067). Who uses a kit is read from the definitions: a workflow uses a kit when its draft or its live version (the highest version of an enabled workflow) has a Send email step on it. An archived workflow does not use a kit: it sends nothing, so it blocks nothing.

## Considered Options

- **A table of which workflow uses which kit, kept beside the definition.** Rejected: it is a second copy of what the definition already says, and every save, publish and duplicate would have to keep the two in step.
- **One kit per workflow.** Rejected: product asked for a kit per Send email step.
- **No stored kit: a step always uses the current Workspace default kit.** Rejected: changing the default would restyle running workflows, which surveys deliberately avoid.

## Consequences

- Kit usage (the save warning's workflow count, delete, narrowing availability) is a JSON query over the organization's workflow definitions and live versions, not a join.
- Deleting a kit with a replacement rewrites the id in drafts and published versions in the same transaction that moves the kit's surveys. Deleting an in-use kit without a replacement is refused, as for surveys.
- An archived workflow is left out of the usage counts and refuses neither a delete nor a narrowing. When its kit is deleted or narrowed away from its workspace, its steps on that kit move in the same transaction, to the replacement kit or, without one, to their workspace's default kit, so a restored workflow never names a kit that is gone or unavailable.
- There is no foreign key from a step to its kit. A save that sets a kit takes the kit's share lock in its transaction, as a survey write does, so it serializes with a delete or a narrowing; a rewrite of a workflow's steps moves the workflow's `updatedAt`, so an open editor sees the change instead of saving the old kit back.
- API and MCP clients may leave `brandKitId` out; the server fills in the Workspace default kit on save. A kit not available in the workflow's workspace is refused.
- At send time, a kit that is gone or no longer available in the workspace falls back to the Workspace default kit, which every workspace has, and is logged, so an email is never blocked by a missing kit.
- The upgrade writes each workspace's default kit into every existing Send email step, drafts and versions alike.
