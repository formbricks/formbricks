# Brand kits are a SpiceDB resource

Following [ADR-0018](0018-spicedb-is-the-only-authorization-evaluator.md), who can manage a brand kit and in which workspaces a kit can be used are both evaluated in SpiceDB. `brand_kit` is a new, projected definition with an `organization` relation, `workspace` edges for kits limited to selected workspaces, and a self-marker for kits available in all workspaces. Writing "all workspaces" this way means a kit needs no edge for every workspace, as in [ADR-0060](0060-dashboards-and-pages-are-projected-into-spicedb.md). Owners and managers manage every kit through `organization->manage`. Picking a kit for a survey or as a Workspace default kit checks the kit's `use` permission for that workspace, and pickers list kits through a lookup.

## Considered Options

- **Only an `organization` relation, with availability checked in the app against PostgreSQL.** Simpler, but rejected because availability decides who can pick which kit, and that would make a second access evaluator next to SpiceDB.

## Consequences

- The release changes `schema.zed`, so like ADR-0060 it upgrades in a maintenance window: run the migration (which creates the kits and queues their outbox rows), apply the schema and drain the outbox with `upgrade prepare`, then restart.
- In PostgreSQL, availability is stored like `McpGrant`: an `access` value (all or selected workspaces) plus a `BrandKitWorkspace` join table.
