/**
 * The two settings that choose what runs in the container (ADR 0132). Both are read once at start-up.
 *
 * Removal: each group's switch and its Next.js route files go one minor release after `split` becomes
 * the default; `FORMBRICKS_SERVER_MODE` goes one release after that.
 */
export const SERVER_MODES = ["single", "split"] as const;
export type TServerMode = (typeof SERVER_MODES)[number];

/** In the order the groups move (ADR 0132). */
export const ROUTE_GROUPS = ["internal", "v3", "management", "storage", "client", "auth"] as const;
export type TRouteGroup = (typeof ROUTE_GROUPS)[number];

const isOneOf = <TValue extends string>(values: readonly TValue[], value: string): value is TValue =>
  (values as readonly string[]).includes(value);

/** Unset means `single`: the container runs as it always has. */
export const parseServerMode = (value: string | undefined): TServerMode => {
  const mode = value?.trim() ?? "";
  if (mode === "") return "single";
  if (isOneOf(SERVER_MODES, mode)) return mode;
  throw new Error(`FORMBRICKS_SERVER_MODE must be one of ${SERVER_MODES.join(", ")}; got "${mode}"`);
};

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
