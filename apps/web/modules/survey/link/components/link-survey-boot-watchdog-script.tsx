import { BOOT_WATCHDOG_SCRIPT } from "@/modules/survey/link/lib/boot-recovery";

/**
 * The link-survey boot watchdog (see `boot-recovery.ts`), rendered by the root layout first in `<body>` so
 * it listens before Next's chunks can run. It does nothing outside `/s/`. The page's CSP runs it only with
 * the request's nonce.
 */
// Build-time constant script, run only with the request's nonce.
// nosemgrep: javascript.react.dangerouslysetinnerhtml
export const LinkSurveyBootWatchdogScript = ({ nonce }: { readonly nonce: string | undefined }) => (
  <script nonce={nonce} dangerouslySetInnerHTML={{ __html: BOOT_WATCHDOG_SCRIPT }} />
);
