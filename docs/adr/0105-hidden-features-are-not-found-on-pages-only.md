# Hidden features are not found on pages only

A feature with Hidden access leaves the navigation, and its pages answer not found. API v3 and MCP keep today's 403 not-entitled errors, and MCP keeps listing the tools of a hidden feature.

## Considered Options

- **404 everywhere**, API and MCP included: rejected because it changes API responses and integrators lose the reason a call failed.
- **Hiding MCP tools of a hidden feature**: deferred; it changes what MCP clients see and is a follow-up.

## Consequences

- No API change and no deprecation notice.
- Error codes stay mixed as today: pages answer not found, API v3 and MCP answer not entitled.
