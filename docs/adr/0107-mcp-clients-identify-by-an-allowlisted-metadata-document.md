# MCP clients may identify by an allowlisted metadata document

The MCP authorization server accepts a Client ID Metadata Document (CIMD) as a `client_id`, but fetches only URLs on an exact allowlist, and refuses a document whose `https` redirect URIs are on another origin (loopback and private-use-scheme redirects, which local and native clients use, are exempt). Dynamic Client Registration stays unchanged.

## Considered Options

- **Open CIMD, any public `https` URL**: rejected because the server would fetch whatever an anonymous caller names and show a consent screen for whoever hosts the document. Only trusted vendors' documents are worth that.
- **Matching by host or wildcard**: rejected for the same reason the DCR redirect allowlist matches exactly: a vendor host can serve other paths, queries and user content.
- **Built-in Cursor and Grok documents**: rejected because both list a redirect on another origin, which origin binding refuses. Relaxing the binding for one client is a follow-up, not a default.
- **Serving a stale document when the origin is down**: rejected, because a client whose document changed or was taken down would keep its old redirect URIs.
- **A shared cache across replicas**: rejected because each replica re-reading a document after its 60-minute revalidation is cheap, and a cache every replica trusts is one more place to poison.

## Consequences

- Claude, Claude Code, ChatGPT and VS Code connect without registering. A self-hoster adds another vendor with `MCP_CIMD_ALLOWED_CLIENT_IDS`.
- Each replica needs direct `https` egress to the listed vendors: the fetch pins the address it checked, so it can't go through `HTTPS_PROXY`. An instance without that egress sets `MCP_CIMD_DISABLED=1`, which stops advertising CIMD so clients register through DCR, as before this change. Turning it off ends connections made through a document; their users reconnect.
- Every installation of a CIMD client shares its `client_id`, so one user's installations share one grant: one entry on Authorized apps, edited and revoked together. The CIMD draft scopes a remembered authorization to the client_id and resource (draft-03 §10.12), and OAuth apps elsewhere work the same way. Self-registering (DCR) clients keep one grant per registration. The consent screen says when a CIMD client already has a grant. Two installations also share the consent row, so the compensation for a failed approval (`restoreConsents`) can undo one made by the other installation in the same second; that installation keeps its grant, its tokens end at their next refresh, and the consent screen shows again. The provider also writes an approval's consent before Formbricks saves its grant, so between the two a refresh from another installation already checks against the new scopes: if they are narrower, that installation's tokens end, even when the approval then fails and `restoreConsents` puts the old consent back. Restoring consent does not bring back ended tokens; the user reconnects that installation. The same limit already applies to two approvals of one DCR registration. Closing both would need the consent and the grant written in one transaction, which the provider's consent endpoint does not allow.
- A listed document is reused for at least 5 minutes whatever its `Cache-Control`, so anonymous requests naming it cannot spend the plugin's fetch budget (vscode.dev sends `no-store`).
- A CIMD client has no owner, so the existing 7-day cleanup removes it when nobody consented; it is fetched again on the next authorization. No migration.
- ENG-8047 (organization-approved apps) replaces the allowlist with a policy an organization admin owns.
