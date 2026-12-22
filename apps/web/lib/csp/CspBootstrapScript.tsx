import { FORMBRICKS_APP_URL, IS_FORMBRICKS_SURVEYS_CONFIGURED, POSTHOG_KEY } from "@/lib/constants";
import { env } from "@/lib/env";
import { NEXT_BASE_PATH } from "@/lib/env-client";
import { buildCspBootstrapScript, getTrustedScriptPrefixes } from "./bootstrap-script";

const BOOTSTRAP_SCRIPT = buildCspBootstrapScript(
  getTrustedScriptPrefixes({
    basePath: NEXT_BASE_PATH,
    assetPrefixUrl: env.ASSET_PREFIX_URL,
    posthogKey: POSTHOG_KEY,
    formbricksAppUrl: IS_FORMBRICKS_SURVEYS_CONFIGURED ? FORMBRICKS_APP_URL : undefined,
  })
);

/** Rendered by the root layout first in `<body>`; only a cached chunk from `<head>` can run before it. */
// Built from operator config with `<` escaped, run only with the request's nonce.
// nosemgrep: javascript.react.dangerouslysetinnerhtml
export const CspBootstrapScript = ({ nonce }: { readonly nonce: string | undefined }) => (
  <script nonce={nonce} dangerouslySetInnerHTML={{ __html: BOOTSTRAP_SCRIPT }} />
);
