/**
 * The route groups of the API server (ADR 0132), read once at start-up. `FORMBRICKS_SERVER_MODE` is
 * read by the container's start script, which decides which server to run.
 *
 * Removal: each group's switch and its Next.js route files go one minor release after `split` becomes
 * the default; `FORMBRICKS_SERVER_MODE` goes one release after that.
 */
/** In the order the groups move (ADR 0132). */
export const ROUTE_GROUPS = ["internal", "v3", "management", "storage", "client", "auth"] as const;
export type TRouteGroup = (typeof ROUTE_GROUPS)[number];

const isOneOf = <TValue extends string>(values: readonly TValue[], value: string): value is TValue =>
  (values as readonly string[]).includes(value);

/**
 * The groups the API server answers itself; every other request goes to Next.js. Unset means none,
 * `all` means every group. A name that is not a group stops the start: a typo must not silently leave
 * a group on the other server.
 */
export const parseRouteGroups = (value: string | undefined): ReadonlySet<TRouteGroup> => {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  if (names.includes("all")) {
    if (names.length > 1)
      throw new Error('FORMBRICKS_API_ROUTE_GROUPS: "all" cannot be combined with group names');
    return new Set(ROUTE_GROUPS);
  }
  const groups = new Set<TRouteGroup>();
  for (const name of names) {
    if (!isOneOf(ROUTE_GROUPS, name)) {
      throw new Error(
        `FORMBRICKS_API_ROUTE_GROUPS: unknown group "${name}"; use all or any of ${ROUTE_GROUPS.join(", ")}`
      );
    }
    groups.add(name);
  }
  return groups;
};
