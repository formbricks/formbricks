# AI Taxonomy 2: readable review recordings

Both real-browser captures passed (2 tests, 3.7 minutes) on Formbricks 7adef5b2477c9618f9737157c00c111ce5bb9b97.

- Topic tree video: 34.6 seconds, showing rename, add, move, merge and remove. Gradual typing, hovered controls and reading/result pauses. The test also reloaded and verified the saved Shipping topic; the editing clip ends on the saved tree before that reload. The GIF previews one operation at normal speed.
- Knowledge Graph video: 51.7 seconds, showing create, persisted editing, JSON import/export and reopening the saved content. Its GIF previews editing at normal speed.

The videos play at the recorded speed, with no acceleration or internal jump cuts. Setup and cleanup are trimmed. Local development handlers were warmed first; stale-revision warmup requests were rejected without changing the tree.

Synthetic fixture data; real local Formbricks, Hub, PostgreSQL and River. External LLM/embedding compute is scripted. These demonstrate UI/state integration, not real-provider quality or cloud latency. No credentials or customer data appear.
