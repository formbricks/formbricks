# A survey stores its brand kit

A survey's look comes from a brand kit that the survey itself stores, not from its workspace. Every survey has exactly one kit; a new survey starts with its workspace's Workspace default kit, and changing that default later does not move existing surveys. The kit gives the theme, the logo and the custom CSS. When the kit allows survey-level styling and the survey turns its own on, the survey's styling, logo and CSS apply instead, on top of the kit's CSS. A locked kit ignores the survey's styling, logo and CSS without deleting them, so they come back if the kit is unlocked or the survey moves to an unlocked kit. Switching a survey to another kit keeps its Survey-level styling. A copy of a survey keeps a kit it can use: its own kit when that kit is available in the target workspace, otherwise the target's Workspace default kit.

Kits belong to the organization. A kit is available in all workspaces or in selected ones. A new workspace gets the Organization default kit as its Workspace default kit, and is added to that kit's availability if needed; when there is no Organization default kit, it gets a fresh kit with Formbricks' default styling. The upgrade turns each workspace's theme, logo and CSS into a kit named after the workspace, available only there and set as its default, so every existing survey renders as it did before.

## Considered Options

- **The workspace's default kit styles every survey in it.** Rejected: one workspace often holds surveys for several brands (an Electrolux and an AEG survey side by side), and moving a whole workspace's look to change one survey is the problem brand kits exist to solve.
- **A locked kit clears the survey's own styling.** Rejected: locking is a setting that can be turned off again, and deleting what survey editors built because of it would be irreversible.
- **The upgrade puts all of an organization's workspaces on one shared kit.** Rejected: workspaces had their own themes, and merging them would change how surveys look.

## Consequences

- One resolver (`resolveSurveyLook`) reads the survey's kit and applies the lock; every surface that shows a survey goes through it.
- The survey's kit column is required, so a survey can never be without a look.
- A kit in use by a survey, or as a Workspace default kit or the Organization default kit, cannot be deleted. Narrowing a kit's availability is blocked the same way; nothing is reassigned automatically.
- The Appearance page edits the Workspace default kit until it becomes a kit picker.
- Saving a kit drops the cached environment state of every workspace the kit reaches (all of the organization's workspaces while it is available in all of them), so app surveys show the change without waiting for the cache.
- Every plan has one kit. Only creating another is gated: Scale on Cloud, read from the Scale-only `custom-css` entitlement because the Stripe catalog has no kit feature, or any active Enterprise licence self-hosted. Existing kits stay editable and usable after a downgrade.
- A kit save accepts a new stored image (logo, favicon, link preview image, background) only from the kit itself or a workspace of its organization; another organization's file answers 422 `brand_kit_image_location`. The save locks that workspace's row (FOR KEY SHARE) before the kit's, and workspace deletion locks the row FOR UPDATE before it reads which files kits show, so a save either commits first and the file is kept for the kit, or waits and is refused because the workspace is gone.
