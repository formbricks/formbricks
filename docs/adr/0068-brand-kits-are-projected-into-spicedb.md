# Brand kits are projected into SpiceDB

Who can manage a brand kit, and in which workspaces it can be used, are access decisions, so following [ADR-0018](0018-spicedb-is-the-only-authorization-evaluator.md) they are decided in SpiceDB. A new `brand_kit` definition is projected from PostgreSQL through the authorization outbox, like surveys and dashboards ([ADR-0060](0060-dashboards-and-pages-are-projected-into-spicedb.md)): an `organization` edge, a `workspace` edge per selected workspace for a kit limited to selected workspaces, and, for a kit available in all workspaces, a self-marker instead of an edge per workspace, so a workspace created later can use the kit with no new edge. Managing a kit comes from the organization's owners and managers. Using a kit in a workspace is granted to anyone who can write in that workspace when the kit is available there.

The server checks follow: saving a survey's kit checks use in the survey's workspace, setting a Workspace default kit checks use and workspace manage, and kit writes check manage. Pickers list kits through a SpiceDB lookup.

## Considered Options

- **Decide kit access in the app from PostgreSQL**: no schema change, rejected because it is a second evaluator, the drift ADR-0018 forbids.
- **One edge per workspace for a kit available in all workspaces**: simple permissions, rejected because every new workspace would fan out a write per kit, as ADR-0060 rejected for dashboards.

## Consequences

- The release changes `schema.zed`, so it upgrades in a maintenance window: run the migrations (which queue every kit, those the brand kit upgrade created included), run `upgrade prepare` to apply the schema and drain the outbox, restart. The steps belong to the release-readiness ticket.
- Creating a kit, changing its availability and creating a workspace all queue the kit's edges; `brand_kit` is covered by the backfill and the scheduled reconciliation.
- A kit whose projection has not landed is usable nowhere (fail closed).
- `brand_kit#manage` admits users only. The v3 Brand Kits API (ENG-7670) lets an API key of the kit's organization manage kits through its organization access instead, decided in SpiceDB like any other check: Access Control read (`organization#read_access`) lists and reads kits and the Organization default kit, Access Control write (`organization#manage_access`) creates, changes and deletes them and sets the Organization default kit. Using a kit (a survey's kit, a Workspace default kit) is the same check for keys as for users.
- An MCP grant limited to selected workspaces ([ADR-0042](0042-mcp-workspace-access-is-checked-in-spicedb.md)) reads the kits available in its workspaces, an all-workspaces kit included, and of each kit only its workspaces and the surveys in them (ENG-7674). It changes no kit and sets no Organization default kit: those need a grant that reaches the organization, because a kit applies across workspaces. It can set a Workspace default kit and a survey's kit in its workspaces, which are use checks. The graph has no edge from an organization to its workspaces, so `brand_kit#mcp_reach` can't say that a grant reaching one workspace reaches an all-workspaces kit. The read path adds that from SpiceDB lookups (`resolveBrandKitMcpReach`) rather than projecting a new organization edge for every workspace grant.
