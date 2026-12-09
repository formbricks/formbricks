# The v3 contacts API is addressed by contact directory

The public v3 API and the MCP tools address contacts, attribute keys and segments by their contact directory (`/contact-directories/{id}/…`), never by a workspace, because they belong to the directory and every workspace linked to it sees the same data. A workspace exposes the id of its directory. Two permissions stay apart:

- **The directory's contents** follow workspace permissions, as in the app: read on any linked workspace reads them, write on any linked workspace writes them. A directory with no workspaces has no contents reachable through a workspace, but keeps what it holds (ADR 0063).
- **The directory itself** (list, create, rename, link and unlink workspaces, archive) needs a new organization-level permission, `contactDirectories` with read and write, on API keys next to `accessControl`, and as an MCP permission in the organization category. Following ADR 0042, an MCP grant reaches it only when the grant selects the whole organization.

So an agent can manage contacts without managing directories, and the other way round.

Linking a workspace to a directory that already has workspaces also needs write on its contents, through one of those workspaces. Without it, Contact directories write plus manage on one workspace would reach every directory's contents: unlink the workspace, then link it to any directory, and write its contacts through it. Write, not read, because the link gives write through the new workspace. A directory with no workspaces is not empty for that: unlinking and archiving keep its contacts, custom attribute keys and shared segments (ADR 0063), so a populated one, restored or left without workspaces, would hand them all to whoever links a workspace to it. Linking into one needs access that already covers everything in it: organization manage for a session (Owner or Manager), the same for an MCP grant that selects the whole organization, and write on every workspace of the organization for an API key. Only a truly empty directory, with no contacts, no custom attribute keys and no shared segments, takes a link with just the two permissions above. The check runs under the directory's lock, so an unlink of the caller's last such workspace, or a contact added meanwhile, can't slip past it. Linking a workspace the directory already has changes nothing.

## Considered Options

- **Workspace routes only, as before.** Rejected: a write "through workspace A" silently changes what workspace B sees, and a directory with no workspaces can't be addressed at all.
- **Directory routes plus workspace shortcuts.** Rejected: it doubles the routes, the spec and the MCP tools for one lookup the workspace response already gives.
- **Contents need the permission on every linked workspace.** Rejected: stricter than the app, and linking one more workspace would take access away from callers that had it.
- **Reuse `accessControl` for directories, or derive it from workspace `manage`.** Rejected: `accessControl` gives far more away, and a new directory has no workspaces to derive from.

## Consequences

- The four v3 reads that took `workspaceId` move under the directory path. v3 is in private beta, so this breaking change goes in the release notes.
- The two new MCP write scopes, `audience:write` and `organization:write`, each need the two migrations from ADR 0040: four in all (`20261209130000`/`1` and `20261209140000`/`1`).
- A segment filter edit re-checks survey write access under a lock on the segments that nest it directly. A v3 attach at any depth waits on it (the attach holds the whole nested subtree), and so does an app, v1 or v2 attach to a direct parent. What stays open is an app, v1 or v2 attach to a segment two or more nesting levels up, which takes no lock on the edited segment: a known residual race.
