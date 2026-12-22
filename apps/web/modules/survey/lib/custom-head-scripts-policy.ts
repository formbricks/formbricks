import "server-only";
import { getPublicDomainHost } from "@/app/middleware/domain-utils";
import {
  ALLOW_CUSTOM_HEAD_SCRIPTS_ON_APP_DOMAIN,
  AUTH_TRUSTED_ORIGINS,
  IS_FORMBRICKS_CLOUD,
} from "@/lib/constants";

/**
 * Whether surveys have a hostname of their own. Hostnames, not hosts: cookies ignore the port, so
 * `PUBLIC_URL` on another port of the app's hostname still receives the app's session cookie. The app's
 * hostnames are those it signs users in on; with none configured, nothing shows that surveys are separate.
 */
const hasOwnSurveyHostname = (publicHost: string): boolean => {
  const surveyHostname = new URL(`http://${publicHost}`).hostname;
  return (
    AUTH_TRUSTED_ORIGINS.length > 0 &&
    AUTH_TRUSTED_ORIGINS.every((origin) => new URL(origin).hostname !== surveyHostname)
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
 * They run only on the survey domain, where the app's session doesn't exist. The request's own host
 * decides, not only the configuration: a survey page that the app's domain serves for any reason gets no
 * scripts.
 */
export const canRunCustomHeadScripts = (requestHost: string | null): boolean =>
  areCustomHeadScriptsEnabled() &&
  (ALLOW_CUSTOM_HEAD_SCRIPTS_ON_APP_DOMAIN || requestHost === getPublicDomainHost());
