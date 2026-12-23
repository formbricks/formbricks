import "server-only";
import { getPublicDomainHost } from "@/app/middleware/domain-utils";
import {
  ALLOW_CUSTOM_HEAD_SCRIPTS_ON_APP_DOMAIN,
  AUTH_TRUSTED_ORIGINS,
  BETTER_AUTH_ENV_TRUSTED_ORIGINS,
  IS_FORMBRICKS_CLOUD,
} from "@/lib/constants";

/** Any scheme, wildcards included; slashes optional after http(s) because `new URL()` accepts `https:example.com` too. */
const SCHEME = /^(?:https?:\/*|[^/]*:\/\/)/i;

/** What a port and its colon can consist of in a trusted-origin entry, wildcards included. */
const PORT_CHARACTERS = "0123456789:*?";

/** Whether a hostname pattern, in which `*` and `?` are wildcards, matches the hostname. */
const matchesHostname = (pattern: string, hostname: string): boolean => {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, String.raw`\$&`)
    .replace(/\*+/g, ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${source}$`, "i").test(hostname);
};

/**
 * The hostname patterns of a trusted-origin entry as written: the whole entry, and what is left of it
 * wherever a port could start. Better Auth's wildcards also match the colon and the port, so in
 * `surveys*43` the `*` can span both, and in `surveys?8443` the `?` can be the colon. Its `\` escapes are
 * dropped: at worst the pattern covers more, which keeps scripts off.
 */
const writtenHostnamePatterns = (trustedOrigin: string): string[] => {
  const [authority = ""] = trustedOrigin.replaceAll("\\", "").replace(SCHEME, "").split("/", 1);
  const patterns = [authority];
  for (let index = authority.length - 1; index >= 0; index--) {
    const char = authority[index];
    if (!PORT_CHARACTERS.includes(char)) break;
    if (char === "*") patterns.push(authority.slice(0, index + 1));
    if (char === ":" || (char === "?" && index < authority.length - 1))
      patterns.push(authority.slice(0, index));
  }
  return patterns;
};

/**
 * Whether a trusted-origin entry covers the hostname, on any port. An entry is read both as a URL, which
 * normalizes it as the app's origin check does, and as written: `BETTER_AUTH_TRUSTED_ORIGINS` also takes
 * wildcards (`https://*.example.com`) and entries without a scheme.
 */
const coversHostname = (trustedOrigin: string, hostname: string): boolean => {
  if (writtenHostnamePatterns(trustedOrigin).some((pattern) => matchesHostname(pattern, hostname)))
    return true;
  const url = `http://${trustedOrigin.replace(SCHEME, "")}`;
  return URL.canParse(url) && matchesHostname(new URL(url).hostname, hostname);
};

/**
 * Whether surveys have a hostname the app doesn't trust as its own. Ports are ignored. With no app URL
 * configured, nothing shows that surveys are separate.
 */
const hasOwnSurveyHostname = (publicHost: string): boolean => {
  const surveyHostname = new URL(`http://${publicHost}`).hostname;
  return (
    AUTH_TRUSTED_ORIGINS.length > 0 &&
    ![...AUTH_TRUSTED_ORIGINS, ...BETTER_AUTH_ENV_TRUSTED_ORIGINS].some((origin) =>
      coversHostname(origin, surveyHostname)
    )
  );
};

/**
 * Whether this instance runs custom head scripts at all, for the settings that edit them. Never on
 * Formbricks Cloud; self-hosted, surveys need a hostname of their own or the operator's opt-in.
 */
export const areCustomHeadScriptsEnabled = (): boolean => {
  if (IS_FORMBRICKS_CLOUD) return false;
  if (ALLOW_CUSTOM_HEAD_SCRIPTS_ON_APP_DOMAIN) return true;

  const publicHost = getPublicDomainHost();
  return publicHost !== null && hasOwnSurveyHostname(publicHost);
};

/**
 * Whether a survey page requested on `requestHost` may run its custom head scripts (ENG-8338).
 *
 * Without the opt-in they run only on the survey domain, and the request's own host decides: a survey page
 * the app's domain serves for any reason gets none.
 */
export const canRunCustomHeadScripts = (requestHost: string | null): boolean =>
  areCustomHeadScriptsEnabled() &&
  (ALLOW_CUSTOM_HEAD_SCRIPTS_ON_APP_DOMAIN || requestHost === getPublicDomainHost());
