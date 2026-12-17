/**
 * The name of one `name=value` segment of a `Cookie` header, read the way the cookie parsers Better Auth
 * relies on read it (better-call's and Better Auth's `parseCookies`): they trim whitespace around the
 * name, so `trust_device =v` and ` session_data=v` are those cookies to them. A segment with no `=` is
 * ignored by both, so it has no name here either.
 *
 * `String.trim` removes a superset of what the parsers trim (it also strips NBSP and other Unicode
 * spaces), which only ever makes a hook that strips a cookie strip more, never less (ENG-7559).
 */
export const cookieNameOf = (pair: string): string | null => {
  const eq = pair.indexOf("=");
  return eq === -1 ? null : pair.slice(0, eq).trim();
};

/** The `Cookie` header without the segments `matches` selects by name. Keeps segments with no `=`. */
export const withoutCookies = (cookieHeader: string, matches: (name: string) => boolean): string =>
  cookieHeader
    .split(";")
    .filter((pair) => {
      const name = cookieNameOf(pair);
      return name === null || !matches(name);
    })
    .join(";")
    .trim();
