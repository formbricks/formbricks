/**
 * Whether a `Set-Cookie` removes its cookie, as a browser reads it (RFC 6265 §5.3): a valid `Max-Age` decides
 * (≤ 0 removes) and overrides `Expires`; without one, a past `Expires` removes it.
 */
export const expiresCookie = (setCookie: string): boolean => {
  const attributes = new Map(
    setCookie
      .split(";")
      .slice(1)
      .map((part) => {
        const [name, value = ""] = part.trim().split("=");
        return [name.toLowerCase(), value.trim()] as const;
      })
  );
  const maxAge = attributes.get("max-age");
  if (maxAge !== undefined && /^-?\d+$/.test(maxAge)) return Number(maxAge) <= 0;
  const expires = attributes.get("expires");
  return expires !== undefined && Date.parse(expires) <= Date.now();
};

/**
 * The `Cookie` header a browser holds after the response set its cookies on top of `cookie`: a cookie the
 * response expires is dropped, as a browser drops it, and any other replaces the one of the same name.
 */
export const applySetCookies = (cookie: string, headers: Headers): string => {
  const jar = new Map(
    cookie
      .split("; ")
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const)
  );
  for (const setCookie of headers.getSetCookie()) {
    const pair = setCookie.split(";")[0];
    const name = pair.slice(0, pair.indexOf("="));
    if (expiresCookie(setCookie)) jar.delete(name);
    else jar.set(name, pair);
  }
  return [...jar.values()].join("; ");
};
