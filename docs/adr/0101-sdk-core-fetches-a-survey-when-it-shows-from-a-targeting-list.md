# SDK Core fetches a survey when it shows, from a Targeting list

The environment response carried every live app survey in full, so the server capped it at the 30 newest and a workspace's older surveys could never show (P-ENG-135). On 6.3+ servers SDK Core now reads a Targeting list from `GET /api/v2/client/{workspaceId}/targeting`, with up to 250 surveys and no content, and fetches one survey from `GET /api/v2/client/{workspaceId}/surveys/{surveyId}` when it decides to show it. It then sends `survey.show` with the full survey as before, so shells and the renderer don't change.

## Considered Options

- **The renderer fetches the survey from a `surveyId`** (the brief's first draft). Rejected: every shell would open its survey view before knowing the fetch worked, `renderSurvey` would turn async with a loading and failure state, and the fetch could only start after the renderer loaded. SDK Core can fetch while the survey's delay runs and simply skip the survey when the fetch fails.
- **The v3 survey shape for the fetched survey.** Rejected for now: the renderer reads today's shape (translations keyed `default`, nested languages, resolved styling, compiled custom CSS), so it needed an adapter over every string, for a shape that changes again with client v3. The endpoint serves the same survey object `/environment` carries.
- **A flag on the `/environment` request instead of a new endpoint.** Rejected in favour of a new endpoint that leaves `/environment` untouched for Old SDKs.
- **The Targeting list in `workspace.data`.** Rejected: the Old JS Core shares the `formbricks-js` key (ADR 0072), never checks a survey for blocks, and would render a survey with no content.

## Consequences

- SDK Core saves the list under a new top-level `targeting` field, inside the one saved blob every shell already keeps, never in `workspace.data`. A blob without `workspace` makes the Old JS Core and SDK Core start over and drop the user's displays and responses, so when there is none SDK Core writes one, expired and with no surveys: an older reader then refetches `/environment` and keeps the user. A `workspace` that is already there, such as the one the Old JS Core saved after that refetch, is left as it is and never read, so the old script doesn't refetch each time it follows the new one.
- `/environment` keeps its `SDK_SURVEY_LIMIT` cap (30 by default) for Old SDKs and for servers older than 6.3. Any SDK Core copy that gets a 404 from `/targeting` falls back to `/environment` until its next start, which is how a bundled copy works against a 6.2 server.
- The fetch starts when the survey passes its checks and runs during its delay. A survey whose fetch fails, or that is no longer live, is skipped like one in a missing language: nothing opens, no display is counted and nothing retries until the next trigger. SDK Core keeps no copy of fetched surveys.
