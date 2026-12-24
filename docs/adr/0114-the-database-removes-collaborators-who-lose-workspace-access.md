# The database removes collaborators who lose workspace access

A team or member that loses its access to a workspace entirely stops being a collaborator on every survey there, Restricted or Visible to workspace, and regaining access gives nothing back. PostgreSQL enforces this: a team's collaborator row references that team's workspace access and is deleted with it, and a trigger removes a member's rows when their last route to the workspace goes. About ten code paths can end workspace access (team edits, API v2, role changes, leaving the organization, account deletion, cascades), and a path that forgot the cleanup would leave an entry that quietly takes effect again months later.

## Considered Options

- **A shared helper called from every path**: easier to read and test, rejected because cascades bypass it and each new path has to remember it.
- **A periodic cleanup job**: rejected because someone who regains access before it runs keeps the old entry.

## Consequences

- A route is a team with access to the workspace, or being an organization Owner or Manager. A member promoted to Manager and taken off their teams stays a collaborator, and is removed if later demoted without a team. A change to Billing or Dashboard Viewer ends access.
- Lowering a level is not a loss: the stored level stays and is capped ([ADR-0113](0113-a-collaborating-teams-level-is-capped-through-a-workspace-team-object.md)).
- Deactivating a member is not a loss either. They can open nothing while deactivated, and their teams and collaborator rows apply again when they are reactivated.
- Two transactions that each remove one of a member's last two routes must not both see the other's route as still there, so the trigger has to serialize per member.
- The removal gives the survey a new version, in the same transaction. A sharing list read before it is refused, so a dialog left open can't add the person back, and SpiceDB doesn't decide a Restricted survey until it holds that version, so its old relationship can't revive access for someone who regains the workspace first. The price is that a Restricted survey's other collaborators are locked out until SpiceDB has caught up, normally a few seconds. A survey that is visible to the workspace stays visible.
