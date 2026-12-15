# Taxonomy credentials use dataset management and explicit graph grants

AI Taxonomy 2 (ENG-7748) uses the dataset capability model recorded in the [engineering design](https://linear.app/formbricks/document/5-engineering-design-83b97eb4e1fc). A person may curate a shared dataset when they manage any workspace assigned to it; Start over remains an organization administrator operation because it replaces the shared live vocabulary. This follows delegated workspace management rather than making every edit an organization administrator task.

API keys and MCP retain ENG-2189's exclusive-dataset rule for mutations: the dataset must be assigned to exactly the selected workspace. A grant for one workspace cannot silently widen a machine credential to another workspace's answers, even when it happens to manage both workspaces. Knowledge Graph access for machines is a separate, explicit organization-level capability, like contact directories (ADR 0096): an API key holds `organizationAccess.knowledgeGraphs` read or write, and an MCP grant holds the Knowledge Graphs permission and must reach the whole organization. Neither is ever inferred from workspace access or organization Access Control. A human delegation therefore does not automatically authorize the same breadth through a key. Per-graph named grants were dropped: they need a separate access UI outside API key and MCP settings, and graph-by-graph access is a need nobody has asked for.

## Consequences

- Existing per-graph grants stop conferring access when this ships. API keys need the Knowledge graphs flag set; MCP grants that select organizations now reach every graph in them (the user's own Knowledge Graph authority still applies).

- Adding a second workspace removes machine mutation access until the dataset is exclusive again. Each mutation checks current assignments; read access still follows workspace sharing.
- People can affect Topics shared with other assigned workspaces. The UI identifies the shared dataset; this is a deliberate consequence of delegated management.
- This records the implemented design and its credential consequences. It does not assert approval by any named reviewer; reviewers should assess this capability boundary explicitly.
