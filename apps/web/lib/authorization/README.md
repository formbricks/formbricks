# Current Authorization Contract

This server-only module defines the engine-independent actor, action, and
resource vocabulary enforced by Formbricks today. Product authorization code
depends on this contract; AuthZed/SpiceDB is the sole runtime evaluator of it.

The contract deliberately contains no AuthZed SDK types, configuration,
relationship writes, or network behavior. Resource IDs are opaque strings.
Existence, tenant boundaries, and permission evaluation remain runtime
responsibilities.

## Public contract

Import the types from `@/lib/authorization`. Actions are namespaced by the
application resource discriminant, for example `workspace.read` and
`survey.response_export`. The `apiKey` discriminant matches the existing
Formbricks authentication type; the downstream SpiceDB schema maps it to its
`api_key` definition.

`TAuthorizationResourceForAction<TAction>` preserves the action/resource
relationship for the central authorization API. The action must be the sole
generic inference source:

```ts
const can = async <TAction extends TAuthorizationAction>(
  actor: TAuthorizationActor,
  action: TAction,
  resource: TAuthorizationResourceForAction<NoInfer<TAction>>
): Promise<boolean> => {
  // Implemented by ENG-1712.
};
```

Using `NoInfer` on the resource argument prevents TypeScript from widening an
invalid action/resource pair into a union.

## Current role and grant mapping

Organization membership establishes organization capabilities:

| Current source                       | Current behavior                                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Membership.role = owner`            | Reads, updates, and deletes the organization; has broad product, billing, access-control, and API-key management access.                                                                                                                                                                         |
| `Membership.role = manager`          | Has broad product, billing, access-control, and API-key management access, but cannot update or delete the organization.                                                                                                                                                                         |
| `Membership.role = member`           | Can see the organization and access-control resources; receives product access only through team membership.                                                                                                                                                                                     |
| `Membership.role = billing`          | Can see the organization and billing surfaces but receives no product-data access.                                                                                                                                                                                                               |
| `Membership.role = dashboard_viewer` | Reads only the dashboards of the workspaces its teams are granted (`workspace.dashboard_read`, ADR-0025), and the dashboard-bound Feedback Dataset read behind them (`feedbackDirectoryAssignment.dashboard_read`). No organization, workspace, survey, response or Feedback Dataset permission. |

Team and workspace grants use ordered permission ladders:

| Current source                                  | Permission implication                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `TeamUser.role = contributor`                   | Team membership and team read.                                                                              |
| `TeamUser.role = admin`                         | Contributor capabilities plus team management. Team deletion still requires organization access management. |
| `WorkspaceTeam.permission = read`               | `workspace.read`.                                                                                           |
| `WorkspaceTeam.permission = readWrite`          | `workspace.read` and `workspace.write`.                                                                     |
| `WorkspaceTeam.permission = manage`             | `workspace.read`, `workspace.write`, `workspace.manage`, and `workspace.share`.                             |
| `ApiKeyWorkspace.permission = read`             | `workspace.read`.                                                                                           |
| `ApiKeyWorkspace.permission = write`            | `workspace.read` and `workspace.write`.                                                                     |
| `ApiKeyWorkspace.permission = manage`           | `workspace.read`, `workspace.write`, `workspace.manage`, and `workspace.share`.                             |
| `ApiKey.organizationAccess.accessControl.read`  | Organization access-control and team read access.                                                           |
| `ApiKey.organizationAccess.accessControl.write` | Read access plus organization access management and team management/deletion.                               |

Surveys, dashboards, and responses inherit access through their workspace:

- Survey read/write/publish follow workspace read/write.
- Survey deletion in the web application and V3 API currently requires
  workspace write; legacy management deletion and language management require
  workspace manage.
- Dashboard read follows `workspace.dashboard_read` (workspace read, plus the
  workspace's Dashboard viewers); dashboard write follows workspace write,
  including dashboard deletion.
- Response read and export currently both follow workspace read. They remain
  separate actions so a future policy split is explicit.
- Response updates, tags, and web-application deletion follow workspace write;
  legacy management deletion follows workspace manage.

Feedback Datasets use `FeedbackDirectory` as their application resource. Organization owners and
managers administer every dataset in their organization. Team members and API keys receive dataset
read/write/manage through `FeedbackDirectoryWorkspace` and their existing permission on that exact
workspace. The `feedbackDirectoryAssignment` resource therefore requires both the directory ID and a
`workspaceId`; directory-wide gateway operations use the aggregate `feedbackDirectory` resource.

Brand kits (ADR-0068) use `brandKit` as their application resource, projected as `brand_kit`.
`brandKit.manage` (create, edit, set availability, delete) belongs to organization owners and managers
and is decided on the kit's organization. `brandKit.manage` admits users only: an API key reaches its
organization's kits through organization access instead, `organization.read_access` (Access Control read)
to list and read them and `organization.manage_access` (Access Control write) to manage them (see
`app/api/v3/brand-kits/lib/access.ts`). Using a kit in a workspace is asked
by `assertCanUseBrandKit` in `modules/brand-kits/lib/authorization.ts`: `workspace.write` on that
workspace, and the kit's `available_in` for that workspace (or, for a kit available in all workspaces,
its organization).

The downstream SpiceDB schema names these definitions `feedback_directory` and
`feedback_directory_assignment`. Product code must continue using the camel-case application names and
must not depend on that downstream naming convention.

## Configuration-sensitive policy

`organization.manage_access` is a stable application capability, and the SpiceDB
evaluator continues honoring `USER_MANAGEMENT_MINIMUM_ROLE` when selecting the
permission checked for user actors:

- `manager`: owners and managers may manage users.
- `owner`: only owners may manage users.
- `disabled`: no organization role may manage users through that policy.

This deployment setting is evaluator input. It is not encoded into the static
actor/action/resource types.

## Migration inventory and authority contract

The pinned bridge artifact uses the legacy evaluator only while its durable
relationship graph is established. The direct-authority candidate sends every
central decision to SpiceDB, including calls outside a request surface, and
contains no runtime selector or legacy fallback. A disabled or unhealthy
AuthZed client is an operational failure rather than permission denial or a
signal to select the bridge evaluator.

The immutable bridge and candidate artifacts, fail-closed semantics,
sandbox-first validation, environment gates, and deployment-only rollback are
defined in the [direct AuthZed cutover and rollback contract](https://linear.app/formbricks/document/direct-authzed-cutover-and-rollback-contract-b4c352aecdad).

### Historical bridge capabilities added by ENG-1738

- A private SpiceDB evaluator behind the unchanged `can()` and `assertCan()`
  interface.
- PostgreSQL actor/resource existence and tenant-boundary resolution before a
  SpiceDB check.
- Post-response comparison for selected authenticated request surfaces.
- Per-surface and per-organization migration cohorts.
- Bounded, identifier-free comparison metrics and mismatch/error logs.

These capabilities supported parity research. They are removed before direct
authority and are not a sandbox, staging, production, or self-hosted rollout
mechanism.

### Direct-authority telemetry

Every scalar decision and authoritative organization/workspace lookup records a
bounded outcome (`allow`, `deny`, or `operational_error`) plus latency. The
dimensions are limited to surface, actor type, action, resource type, and a
stable error code. Empty authoritative lists are aggregate denies. No actor,
resource, organization, relationship, token, or raw error is emitted.

The request context still records the number of central operations per request,
including unscoped calls, so the sole-evaluator cutover does not trade away N+1
visibility. Instrumentation failures are fail-safe and cannot change an
authorization result.

Surveys, dashboards, and responses are intentionally resolved to their owning
workspace before the SpiceDB check. Their parent relationships are not yet
projected, so checking those resource definitions directly would turn every
valid legacy decision into a false denial. This remains a current-model
migration; resource-level relationships belong to the later sharing phase.

### Migrated by ENG-1714

- Canonical organization, workspace-team, and team-admin patterns accepted by
  the action-client compatibility adapter.
- Organization membership and role helper decisions.
- Action-aware workspace access and shared analysis/V3 session workspace
  authorization.
- Organization settings, workspace settings, team operations, and
  user-managed API-key settings migrated to explicit actions.

### Migrated by ENG-1731

- API-key principals in V1, V2, V3, MCP, and storage authorization paths.
- `ApiKeyWorkspace` permissions and organization access-control flags.
- Organization-only API-key opt-in and API-key revocation behavior.

### Migrated by ENG-1737

- The broad, non-action-aware `hasUserWorkspaceAccess` helper is gone.
  `getWorkspaceAuth` asks for `workspace.read`; the four navigation callers ask
  `canUserNavigateWorkspace`, which is `workspace.read` or
  `organization.manage_billing` — the second disjunct exists only because
  reaching a workspace URL is how the `billing` role gets to billing.
- The action-client adapter's parallel legacy evaluator is gone. Every access
  shape the repository produces maps onto exactly one central action, so the
  fallback could only repeat a decision already made. Its `team` shape was
  removed with it, an unmapped organization role set is now refused and logged
  as a caller bug, and an empty requirement list is refused rather than passing.
- The two remaining role-name gates outside the module: workspace creation
  during onboarding, and the self-hosted license recheck. The latter denied the
  `member` role by name, which admitted `billing`; `organization.manage` is what
  its own message always claimed.

### Migrated by ENG-2388, ENG-2409 and ENG-2444

ENG-2388 added the `page` surface for server-rendered routes. Until then a `can`
call from a page or layout resolved no rollout target, so the coordinator
short-circuited to the legacy evaluator and scheduled no comparison — those
decisions were correct and invisible at the same time. The surface is opened at
the choke points routes already funnel through (`getWorkspaceAuth`,
`workspaceIdLayoutChecks`, `getWorkspaceLayoutData`) rather than at one boundary,
because Next gives no RSC equivalent of the API wrapper.

ENG-2444 then fixed how long that surface lasts. `AsyncLocalStorage` closes when
the awaited callback returns, so the surface used to end with the choke-point
helper — a page that awaited `getWorkspaceAuth()` and then authorized anything
else did so outside any surface, back on the unconditional legacy path. That was
not merely missing evidence: it would have bypassed enforcement invisibly, since
a check with no surface never compares and so never mismatches. Nine routes were
affected, two of them issuing one unscoped check _per feedback directory_ or _per
dashboard widget_.

`page` is now held in a React `cache()` slot, which is scoped to the whole render
pass, so a layout and its page share one context and it outlives every helper.
Every other surface keeps its `AsyncLocalStorage` boundary; outside a React
request scope — scripts, unit tests, any non-RSC caller — `page` falls back to
that same boundary, which is the pre-ENG-2444 behaviour.

Two things follow. A navigation now records **one** checks-per-request
observation instead of one per choke point. And **`page:user` is eligible for
`AUTHZED_ENFORCEMENT_TARGETS`** — before ENG-2444 it had to stay shadow-only.

`formbricks_authzed_authorization_unscoped_checks_total` should stay flat for
page traffic; it is kept deliberately as the regression detector if this boundary
is ever narrowed again.

### Per-request decision memo (ENG-7991)

Within one server render, `can()` memoizes each decision in the same React
`cache()` slot that holds the `page` surface, keyed by actor, action and every
resource field. A layout and its page asking the same question (the workspace
layout's and `getWorkspaceAuth`'s `workspace.read`) reach SpiceDB once. Nothing
outlives the request.

- Every call is still counted in checks per request, so that histogram keeps
  meaning "checks issued". The decision outcome/latency metric is recorded once
  per evaluator call, so a memo hit does not appear there.
- A rejected evaluator call is dropped from the memo: an operational failure is
  never a decision.
- Outside a React request scope (scripts, tests, route handlers) and inside any
  explicit `AsyncLocalStorage` surface (API, MCP, feedback gateway) nothing is
  memoized. Those are the paths that write grants, and an MCP check records its
  grant's reach on every call.
- Nothing in a server render may write a grant and then check it again; the
  memo would return the answer from before the write.

ENG-2409 then routed the organization-side gates, which a surface alone could not
help because they never called `can` at all:

| Gate                                                     | Was                               | Now                            |
| -------------------------------------------------------- | --------------------------------- | ------------------------------ |
| `getOrganizationAuth` tenancy check                      | `if (!membership) throw`          | `organization.read`            |
| `redirectBillingRoleFromRestrictedOrgSettings` (5 pages) | `isBilling`                       | `organization.read_access`     |
| Enterprise settings page                                 | `isMember`                        | `organization.manage_billing`  |
| Feedback directories page                                | `isOwner \|\| isManager`          | `organization.manage`          |
| API keys page                                            | `role === "owner" \|\| "manager"` | `organization.manage_api_keys` |

Two of those deserve their reasoning recorded, because the obvious mapping is
wrong in both cases:

- **`read_access`, not `read`,** for the billing redirect. `read_access` is the
  only permission whose expansion is "holds a product-eligible membership role",
  which is what "not the billing role" means here. `product_member` has the same
  expansion but is deliberately absent from the permission map — it exists to
  intersect into `team#member`, and giving it a second job would mean a future
  edit to it silently changed team-derived workspace access.
- **`manage_billing`, not `manage`,** for the enterprise page. On self-hosted,
  `getOrganizationBillingPath` resolves to that very page, so it is where the
  `billing` role is redirected _to_. Gating it on owner+manager would 404 that
  role on its own landing page.

#### Retained by design

These read a role but do not decide access, so they stay as they are:

- **Rendering.** Navigation, sidebars, settings forms, and role pickers take
  `getAccessFlags` output as props. Hiding a control is not a gate; the gate is
  on the action or page behind it.
- **Context output.** `getWorkspaceAuth` and `getOrganizationAuth` _return_ the
  flags for those consumers. Their own gates are `can` calls.
- **`getOrganizationAuth` gates on membership only.** Unlike `getWorkspaceAuth`,
  which redirects `billing` away from product data, the organization helper asks
  only `organization.read`. The asymmetry is required: the billing settings page
  is the `billing` role's own page, so a billing exclusion there would lock that
  role out of the one surface it exists to reach. Callers that need to exclude
  it do so themselves, via `redirectBillingRoleFromRestrictedOrgSettings`.
- **Invariants and finer rules.** An owner may not leave their organization; a
  manager may only assign the `member` role; `billing` is Cloud-only. The
  schema comments already name these as application rules — they constrain a
  request's _content_, not the principal's capability.
- **Invite fan-out.** The signup and invite paths derive from the _invited_
  role whether to create `TeamUser` rows, since owners and managers get
  workspace access from the role itself. That is a statement about the invite.
- **Authoritative list scoping.** Current-model organization and workspace discovery uses one
  `LookupResources` operation per resource type, followed by a tenant-scoped PostgreSQL data query. This
  covers the application organization/workspace switchers, survey-list workspace navigation, API v2 `/me`,
  and V3/MCP workspace discovery. PostgreSQL supplies current resource data and API-key permission labels;
  it does not widen the SpiceDB allowlist. Unknown, deleted, or foreign-tenant lookup results are discarded,
  and lookup or projection-freshness failures fail the list closed. Billing-role users receive no workspace
  results even if a stale team membership exists, matching their lack of product-data access instead of the
  former switcher-only exception. React request caching deduplicates identical lookup tuples inside an RSC
  request; API handlers do not rely on that cache and invoke each required lookup helper once. V3/MCP
  workspace discovery therefore performs one `LookupResources(workspace, read)` operation per list call,
  regardless of list size. Generic Phase 2 list authorization remains ENG-1713.

New authorization-sensitive code must use `can` or `assertCan`; it must not
reintroduce a role-name gate. (The action-client adapter went with the last
server actions, ENG-1825.)

## Resource coverage inventory

`resource-inventory.ts` classifies every Prisma model and audit target exactly once. Its regression test
fails when a new model or target has not been reviewed. The inventory distinguishes direct authorization
resources, relationship/grant sources, workspace-inherited resources, parent-derived integrity data,
authentication/application concerns, and explicit public/out-of-scope data.

Charts and workflows remain workspace-inherited. Feedback records remain protected by their
dataset/workspace authorization decision plus application-level tenant and integrity validation.

## Explicit exclusions

The current contract has no system/service principal, survey-level sharing,
per-dashboard ACL, audit-log permission, contextual data-policy capability, or
generic Phase 2 list-resource abstraction. Current-model organization/workspace discovery is part of the
direct cutover and must not be confused with future per-resource sharing.
