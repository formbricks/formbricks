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

/** Whether a host pattern, in which `*` and `?` are wildcards, matches the host. */
const matchesPattern = (pattern: string, host: string): boolean => {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, String.raw`\$&`)
    .replace(/\*+/g, ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${source}$`, "i").test(host);
};

/**
 * Whether a trusted-origin entry covers the survey hostname, on any port. An entry is read both as a URL,
 * which normalizes it as the app's origin check does, and as written: `BETTER_AUTH_TRUSTED_ORIGINS` also
 * takes wildcards (`https://*.example.com`, `:844*`) and entries without a scheme. A wildcard can span the
 * hostname and the port (`surveys*43`), so the entry is also compared with the host including its port.
 */
const coversSurveyHost = (trustedOrigin: string, survey: Pick<URL, "host" | "hostname">): boolean => {
  const address = trustedOrigin.replace(SCHEME, "");
  const [authority = ""] = address.split("/", 1);
  const written = authority.replace(/:[\d*?]*$/, "");
  const parsed = URL.canParse(`http://${address}`) ? new URL(`http://${address}`).hostname : written;
  return (
    matchesPattern(written, survey.hostname) ||
    matchesPattern(parsed, survey.hostname) ||
    matchesPattern(authority, survey.host)
  );
};

/**
 * Whether surveys have a hostname the app doesn't trust as its own. Ports are ignored. With no app URL
 * configured, nothing shows that surveys are separate.
 */
const hasOwnSurveyHostname = (publicHost: string): boolean => {
  const survey = new URL(`http://${publicHost}`);
  return (
    AUTH_TRUSTED_ORIGINS.length > 0 &&
    ![...AUTH_TRUSTED_ORIGINS, ...BETTER_AUTH_ENV_TRUSTED_ORIGINS].some((origin) =>
      coversSurveyHost(origin, survey)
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
