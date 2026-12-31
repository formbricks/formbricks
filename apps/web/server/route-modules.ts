/// <reference types="vite/client" />

/**
 * Every route file the API server can answer, keyed by its path under `apps/web`. They are the same
 * modules Next.js serves (ADR 0131): the API server mounts a route file, it does not copy a handler.
 *
 * The social-preview image route is left out: it renders with `next/og` and stays in Next.js.
 */
export const routeModules = import.meta.glob<Record<string, unknown>>(
  [
    "../app/api/**/route.ts",
    "../app/storage/**/route.ts",
    "../app/v1/**/route.ts",
    "../app/.well-known/**/route.ts",
    "../app/health/**/route.ts",
  ],
  { eager: true }
);
