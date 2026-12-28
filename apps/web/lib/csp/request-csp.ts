import {
  E2E_TESTING,
  FORMBRICKS_APP_URL,
  IS_DEVELOPMENT,
  IS_FORMBRICKS_CLOUD,
  IS_FORMBRICKS_SURVEYS_CONFIGURED,
  IS_PRODUCTION,
  S3_BUCKET_NAME,
  S3_ENDPOINT_URL,
  S3_FORCE_PATH_STYLE,
  S3_REGION,
  SENTRY_DSN,
  WEBAPP_URL,
} from "@/lib/constants";
import { env } from "@/lib/env";
import {
  type TCspRoute,
  buildContentSecurityPolicy,
  buildReportOnlyPolicy,
  createCspNonce,
  getCspRoute,
} from "./content-security-policy";
import { getCspHosts } from "./hosts";

// Read once: these come from the environment the server started with.
const hosts = getCspHosts({
  webappUrl: WEBAPP_URL,
  publicUrl: env.PUBLIC_URL?.trim(),
  assetPrefixUrl: env.ASSET_PREFIX_URL,
  formbricksAppUrl: IS_FORMBRICKS_SURVEYS_CONFIGURED ? FORMBRICKS_APP_URL : undefined,
  s3EndpointUrl: S3_ENDPOINT_URL,
  s3BucketName: S3_BUCKET_NAME,
  s3Region: S3_REGION,
  awsSdkRegion: env.AWS_REGION,
  s3ForcePathStyle: S3_FORCE_PATH_STYLE,
  sentryDsn: SENTRY_DSN,
  allowLoopback: !IS_PRODUCTION || E2E_TESTING,
});

/**
 * Uploaded files get their own, stricter policy from next.config.mjs (ENG-7108); a second policy from
 * here would only be enforced alongside it, so they are left alone.
 */
const STORAGE_PATH = /^\/storage(?:\/|$)/i;

export interface TRequestCsp {
  nonce: string;
  /** Undefined for routes whose policy is set elsewhere. */
  policy?: string;
  /** Reported but never enforced; undefined where nothing is reported. */
  reportOnlyPolicy?: string;
}

/**
 * Without a session, the pages behind one only redirect to the login, and `/invite` links there. The login
 * then loads a new page, so nothing that a session's policy adds is ever needed in this one.
 */
const getRoute = (pathname: string, hasSessionCookie: boolean): TCspRoute => {
  const route = getCspRoute(pathname);
  if (hasSessionCookie || route.profile === "survey") return route;
  return { ...route, profile: "signedOut" };
};

/**
 * A fresh nonce and the policy for the route being requested. The cookie counts once its signature checks
 * out: looking up the session would cost every request a query, and an expired one only gets a redirect.
 */
export const getRequestCsp = (pathname: string, hasSessionCookie: boolean): TRequestCsp => {
  const nonce = createCspNonce();
  if (STORAGE_PATH.test(pathname)) return { nonce };
  const input = {
    route: getRoute(pathname, hasSessionCookie),
    isDevelopment: IS_DEVELOPMENT,
    runsCustomHeadScripts: !IS_FORMBRICKS_CLOUD,
  };
  return {
    nonce,
    policy: buildContentSecurityPolicy({ ...input, nonce, hosts }),
    reportOnlyPolicy: buildReportOnlyPolicy(input),
  };
};
