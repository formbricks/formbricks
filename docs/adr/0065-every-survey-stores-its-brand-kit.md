# Every survey stores its brand kit

Brand kits (P-ENG-106) move styling from the workspace to organization-level kits. Every survey stores the ID of the one brand kit it uses (`Survey.brandKitId`, required). A new survey copies it from its Workspace default kit, and changing that default later does not move existing surveys. Survey-level styling stays a full copy of a theme stored on the survey, as before brand kits, so editing a kit does not reach a survey that uses its own styling. A locked kit ignores the survey's styling, logo and custom CSS without deleting them, and they come back when the lock is turned off. Favicon and link preview image always come from the kit, except for a survey's own preview image set in Share.

## Considered Options

- **An empty kit means "follow the Workspace default kit".** Rejected: changing a workspace's default would restyle its live surveys with no warning, and the "which kit do these surveys switch to?" flows would have nothing concrete to reassign.
- **Survey-level styling stores only the fields it changes, layered on the kit.** Rejected: every existing survey-level copy would have to be turned into a delta on upgrade. Keeping the full copy leaves survey styling untouched by the upgrade.

## Consequences

- The upgrade sets `brandKitId` on every survey to its workspace's upgraded kit. The column is required from the first release, so surveys created by pods of the previous release fail during the rolling-upgrade window. This is accepted, and it is listed as an upgrade step in `docs/self-hosting/advanced/migration.mdx`.
- An organization may have no Organization default kit after the upgrade (it has one only if it has a single workspace). A workspace created while it has none gets a new kit with Formbricks' default styling, and the app explains why and asks the owner to pick an Organization default kit. Kits created by the upgrade or this way don't count against the plan's kit limit, which only blocks a user creating another kit.
- A kit that a survey or a Workspace default kit uses cannot be deleted, and a workspace that uses it cannot be removed from its availability. The UI lists what still uses it, as it does for a language still used in surveys, and the API answers 409. Surveys are moved to another kit first. This replaces the reassign dialog in the product decisions, so one rule holds in the UI and the API. The Organization default kit can never be deleted.
- Copying or importing a survey into a workspace where its kit isn't available gives it that workspace's Workspace default kit. Creatives take their style defaults from the kit of the survey they open, or from the Workspace default kit when they open a link or nothing.
- A survey's look is decided in one server-side resolver. The environment state sends each survey's resolved styling, and js-core keeps its own choice only for the payload shape older servers send.
