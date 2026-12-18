// @vitest-environment node
import { describe, expect, test } from "vitest";
import { gzipSync } from "node:zlib";
import { buildWebShellFile } from "@/tests/build";

/**
 * `/js/sdk/web.umd.cjs` loads on every page of every customer site that uses it, so its size is held here
 * rather than noticed in review, like the old JS Core's (`packages/js-core/src/bundle-size.test.ts`). It is
 * built with this package's own config, minified as the production build is, and measured gzipped.
 * Raising the budget is a decision: say why in the PR.
 */

/**
 * Set from the first build with every web feature in (ENG-7734): 31,109 B gz, plus the old JS Core's
 * margin (its 21,200 budget over its 21,160 B build: 40 B), rounded up to the next 100. It is ~10 KB more
 * than the old JS Core: SDK Core's shared part alone is ~16 KB gz (the bridge, the network retries, the
 * language matcher it now carries itself), and the creatives renderer is ~6 KB of the rest.
 *
 * Raised to 31,500 by the SDK Core review fixes (31,441 B gz, same margin and rounding): the saved
 * workspace's expiry swap for the old JS Core (~150 B), the `var formbricks` guard (~70 B), and SDK Core's
 * fixed log texts and malformed-command answer (~110 B).
 *
 * Raised to 31,600 by the shell review fixes (31,571 B gz, to the next 100): a delayed survey called off
 * on logout and on a user switch, Embedded Data kept in order behind a queued user change, and the queue
 * drop the iOS `cleanup` uses (~70 B together).
 *
 * Raised to 31,700 by the one-server-per-run rule (31,698 B gz, to the next 100): a setup for another app
 * URL origin is refused, with its error text (~120 B).
 *
 * Raised to 31,800 by the security review fixes (31,730 B gz, to the next 100): saved data drops another
 * user's unknown fields on logout and a user switch (~30 B).
 *
 * Raised to 31,900 by the second review round (31,811 B gz, to the next 100): an anonymous logout drops the
 * user's unknown saved fields too, a default port is the same origin, and the 60 s workspace check drops an
 * answer that comes back after a forced setup moved to another workspace (~80 B together).
 *
 * Raised to 32,000 by the third review round (31,923 B gz, to the next 100): `setAttributes` takes booleans,
 * a refused command is logged at error, and a setup the 60 s recovery completes wires the page (~25 B).
 *
 * Raised to 32,200 by the fourth review round (32,165 B gz, to the next 100): the renderer is prefetched
 * only once a survey can show (ENG-3776's promise), and the Embedded Data bag is handed to a restarted mobile
 * copy (`memory.save`, shared code the web build carries but never sends) (~240 B together).
 *
 * Raised to 32,800 by fetching surveys on demand (ENG-7905, 32,702 B gz, to the next 100): the Targeting
 * list with its `/environment` fallback, the survey fetch during the delay, and the `fetchFailed` debug
 * outcome (~540 B).
 *
 * Raised to 32,900 by the fetch-on-demand review fixes (32,851 B gz, to the next 100): no `Content-Type`
 * on a bodiless request, so a pre-6.3 server's 404 for `/targeting` reaches SDK Core, and a broken saved
 * Targeting list dropped alone instead of the whole saved data (~100 B together).
 *
 * Raised to 33,000 by the second fetch-on-demand review round (32,934 B gz, to the next 100): debug mode's
 * cache parameter in place of `Cache-Control`, so a pre-6.3 server still falls back, a saved Targeting list
 * held to the fetched shape, the compatibility `workspace` written for a fresh one, and a creative's press
 * forgotten when its survey fetch fails (~80 B together).
 *
 * Raised to 33,100 by the third fetch-on-demand review round (33,038 B gz, to the next 100): a survey whose
 * fetch fails hands over to the next survey on the same trigger, and a creative's press called off while
 * its fetch is out is forgotten (~100 B together).
 *
 * Raised to 33,300 by the setup signals (ENG-7017, 33,208 B gz, to the next 100): `formbricks_setup_failed`
 * with its reason, and a late `formbricks_setup_successful` subscriber called at once (~170 B together).
 *
 * Raised to 33,400 by the final-answer rule for the 60 s recovery check (ENG-8122, 33,303 B gz, to the next
 * 100): a saved-data refresh answered with a 4xx other than 408 and 429 is not retried every minute (~20 B).

 *
 * Raised to 33,800 for Identify conflict recovery (ENG-3728, 33,764 B gz). The SDK reports conflicts
 * to host applications and avoids replaying attribute writes whose outcome it cannot confirm.
 */
const WEB_SHELL_MAX_GZIP_BYTES = 33_800;

describe("bundle size", () => {
  test("web.umd.cjs stays within its budget", async () => {
    const file = await buildWebShellFile();

    expect(gzipSync(file).length).toBeLessThanOrEqual(WEB_SHELL_MAX_GZIP_BYTES);
  }, 60_000);
});
