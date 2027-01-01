/// <reference types="vite/client" />
import type { TMountedRoute } from "./app";
import { type TRouteModule, toRouteDefinition } from "./route-table";

/**
 * Every API route file, as the API server mounts it: the same module the Next.js route file is, loaded
 * the first time a request needs it. There is no second copy of a handler to drift (ADR 0132).
 */
const routeFiles = import.meta.glob<TRouteModule>([
  "../app/api/**/route.ts",
  // The social-preview image route stays in Next.js: it uses the framework's image renderer (ADR 0132).
  "../app/storage/**/route.ts",
  "../app/v1/**/route.ts",
  "../app/.well-known/**/route.ts",
]);

export const mountableRoutes: TMountedRoute[] = Object.entries(routeFiles).flatMap(([file, load]) => {
  const definition = toRouteDefinition(file.replace(/^\.\.\/app\//, ""));
  if (!definition) return [];
  let loaded: Promise<TRouteModule> | undefined;
  return [{ ...definition, load: () => (loaded ??= load()) }];
});
