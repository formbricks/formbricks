# A collaborating team's level is capped through a workspace-team object

A team that collaborates on a Restricted survey never gets more than that team's own access to the workspace, and the cap applies to each team before a person's routes combine. SpiceDB gets one object per workspace and team pair, holding the team's level on that workspace, and a survey names the pair at Read or Write. Intersecting the team with `workspace->write` is wrong: that asks about the person, so someone in Team A (Read on the workspace, Write on the survey) and Team B (Write on the workspace, not a collaborator) would pass each half through a different team and get Write instead of Read. A member added by name needs no pair, because their cap is their own workspace access, whichever team it comes from.

## Considered Options

- **The projector writes the already capped level on each survey**: no new object, rejected because every change to a team's workspace access would rewrite all the surveys it collaborates on, and the old level would hold until that finished.

## Consequences

- A downgrade or upgrade of a team's workspace access changes one pair and reaches every survey. The level stored on the survey stays, so an upgrade restores it.
- Collaborator relationships never exceed workspace access, so they add nothing on a survey that is Visible to workspace. They are written whatever the visibility, and switching back to Restricted writes none.
