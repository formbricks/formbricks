// Redirects and rewrites for API paths. Next.js applies them from next.config.mjs; the API server
// applies the same list to the route groups it answers (server/response-rules.ts), so there is one
// list and the two servers cannot drift.

/** @type {{ source: string; destination: string; permanent: boolean }[]} */
export const API_REDIRECTS = [
  {
    source: "/api/v1/surveys",
    destination: "/api/v1/management/surveys",
    permanent: true,
  },
  {
    source: "/api/v1/responses",
    destination: "/api/v1/management/responses",
    permanent: true,
  },
  {
    source: "/api/v1/me",
    destination: "/api/v1/management/me",
    permanent: true,
  },
];

/** @type {{ source: string; destination: string }[]} */
export const API_REWRITES = [
  {
    source: "/api/v2/organizations/:organizationId/project-teams",
    destination: "/api/v2/organizations/:organizationId/workspace-teams",
  },
];
