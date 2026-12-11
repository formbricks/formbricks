# AI Taxonomy 2 review recordings

These are real local Formbricks UI recordings with synthetic fixture data. Formbricks, Hub, PostgreSQL and River run locally; external model and embedding responses are scripted. The recordings do not qualify real-provider accuracy or cloud latency.

- `topic-tree-operations.mp4`: rename, add, move, merge and remove through the UI. Each mutation returned HTTP 200 and subsequent tree reads reflected revision 7. Idle intervals are cut; the GIF preview is accelerated. This is the curation segment only: the later reload assertion failed in that recording, so this clip is not a passing full-lifecycle test claim.
- `knowledge-graph-operations.mp4`: create a section/item, persist an edit, import/export JSON and reopen the saved document. The capture passed. Initial blank navigation is cut; the GIF previews the editing/import/export section.

Refresh and Start over/Apply/Discard were verified by the earlier full browser journey; their new continuous recording is still being prepared. No credentials or customer data appear in these assets.
