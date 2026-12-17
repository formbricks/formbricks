import type { TActionClassNoCodeConfig, TActionClassPageUrlRule } from "@/types/config";

/**
 * The URL rules of no-code actions, moved from the old JS Core's `lib/common/utils.ts`. The old one read
 * `window.location.href` itself; here the web shell passes the page URL in.
 */
export const checkUrlMatch = (
  url: string,
  pageUrlValue: string,
  pageUrlRule: TActionClassPageUrlRule
): boolean => {
  switch (pageUrlRule) {
    case "exactMatch":
      return url === pageUrlValue;
    case "contains":
      return url.includes(pageUrlValue);
    case "startsWith":
      return url.startsWith(pageUrlValue);
    case "endsWith":
      return url.endsWith(pageUrlValue);
    case "notMatch":
      return url !== pageUrlValue;
    case "notContains":
      return !url.includes(pageUrlValue);
    case "matchesRegex":
      try {
        return new RegExp(pageUrlValue).test(url);
      } catch {
        // An invalid expression fails closed.
        return false;
      }
    default:
      return false;
  }
};

/** Whether the page URL passes an action's URL filters. No filters match every page. */
export const matchesUrlFilters = (
  url: string,
  urlFilters: TActionClassNoCodeConfig["urlFilters"],
  connector: "or" | "and" = "or"
): boolean => {
  if (urlFilters.length === 0) return true;
  const matches = (filter: TActionClassNoCodeConfig["urlFilters"][number]): boolean =>
    checkUrlMatch(url, filter.value, filter.rule);
  return connector === "and" ? urlFilters.every(matches) : urlFilters.some(matches);
};
