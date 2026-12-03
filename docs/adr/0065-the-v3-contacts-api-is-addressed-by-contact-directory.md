# The v3 contacts API is addressed by contact directory

The public v3 API and the MCP tools address contacts, attribute keys and segments by their contact directory (`/contact-directories/{id}/…`), never by a workspace, because they belong to the directory and every workspace linked to it sees the same data. A workspace exposes the id of its directory. Two permissions stay apart:

- **The directory's contents** follow workspace permissions, as in the app: read on any linked workspace reads them, write on any linked workspace writes them. A directory with no workspaces has no reachable contents.
- **The directory itself** (list, create, rename, link and unlink workspaces, archive) needs a new organization-level permission, `contactDirectories` with read and write, on API keys next to `accessControl`, and as an MCP permission in the organization category. Following ADR 0042, an MCP grant reaches it only when the grant selects the whole organization.

So an agent can manage contacts without managing directories, and the other way round.

## Considered Options

- **Workspace routes only, as before.** Rejected: a write "through workspace A" silently changes what workspace B sees, and a directory with no workspaces can't be addressed at all.
- **Directory routes plus workspace shortcuts.** Rejected: it doubles the routes, the spec and the MCP tools for one lookup the workspace response already gives.
- **Contents need the permission on every linked workspace.** Rejected: stricter than the app, and linking one more workspace would take access away from callers that had it.
- **Reuse `accessControl` for directories, or derive it from workspace `manage`.** Rejected: `accessControl` gives far more away, and a new directory has no workspaces to derive from.

## Consequences

- The four v3 reads that took `workspaceId` move under the directory path. v3 is in private beta, so this breaking change goes in the release notes.
- The new MCP write scope needs the two migrations from ADR 0040.
