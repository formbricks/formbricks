// @vitest-environment node
import { describe, expect, test } from "vitest";
import { gzipSync } from "node:zlib";
import { buildPopupDrawingFile, buildWebShellFile } from "@/tests/build";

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
 * Raised to 33,400 by Pop-ups' skip rule (ADR 0108, 33,319 B gz, to the next 100): `resolve` skips a
 * creative whose type, Destination kind or way of opening a survey it doesn't know instead of drawing it as
 * another (~30 B).
 * Pop-ups may take this file to at most 38,800 over their whole project.
 *
 * Raised to 38,700 by Pop-ups on the website (ADR 0107, 0108; 38,618 B gz, to the next 100): the Pop-up
 * renderer (`renderPopup`, its CSS, focus handling and image wait, ~4 KB), SDK Core's show rules, delay,
 * survey slot and counting for it, and the shell's slot with the embedded survey (~1.3 KB together).
 * Its review fixes kept it there (38,649 B gz): the survey fetch during a delay and the renderer's answer
 * callbacks are shared with the website survey card, paying for the click-wins and appearance fixes.
 *
 * Lowered to 36,500 when the Pop-up's drawing code moved to its own file (ADR 0110; 36,383 B gz, plus the
 * same 40 B margin, to the next 100). Feedback buttons and Banners that open a Pop-up (~500 B: deciding
 * which show and the press that always opens its Pop-up) would have taken this file to 39,143 B, past the
 * project's 38,800; `renderPopup` with its stylesheet and focus handling and the image wait (~2.8 KB) now
 * load only on a page that shows a Pop-up (`web-popup.js`, held below).
 *
 * Raised to 36,600 by its review fixes (36,464 B gz, same margin, to the next 100): the drawing file named
 * by its content hash, and a 10 s limit on loading it (~80 B).
 *
 * Raised to 36,800 by the second Pop-up QA round (36,680 B gz, same margin, to the next 100), still within
 * the project's 38,800: the Pop-up's own texts follow its survey's language switch (`popup.language`,
 * `popup.update`), and a survey a creative's press opens takes the focus (~240 B together).
 *
 * Raised to 36,900 by the third Pop-up QA round (36,774 B gz, same margin, to the next 100), still within
 * the project's 38,800: the focus goes back to the pressed Feedback button or Banner when the survey it
 * opened closes (~90 B).
 * The final-answer rule for the 60 s recovery check (ENG-8122) fits within it (36,805 B gz): a saved-data
 * refresh answered with a 4xx other than 408 and 429 is not retried every minute (~20 B).
 *
 * Raised to 37,000 by the Pop-up review fixes (36,907 B gz, same margin, to the next 100), still within the
 * project's 38,800: a Click saved after its Pop-up closed still counts, a delay's end checks again, the
 * waiting view follows a language change, the survey unmounts with its Pop-up, and the drawing file's
 * server follows the setup SDK Core takes (~130 B together).
 *
 * Raised to 37,300 by the Pop-up UX review (37,213 B gz, same margin, to the next 100), still within the
 * project's 38,800: in debug mode only, SDK Core tells the debug panel why each Pop-up did or didn't open
 * (its rules, its survey's Display options, cooldown or segment, a newer Pop-up, a taken slot), ~245 B.
 * The panel itself, and its texts, load only with `?formbricksDebug=true`.
 *
 * Raised to 37,800 by Identify conflict recovery (ENG-3728; 37,686 B gz, same margin, to the next 100): the
 * SDK reports conflicts to the website and doesn't replay attribute writes whose outcome it can't confirm
 * (~470 B).
 *
 * Raised to 39,300 by Finish later on websites (ENG-8577; 39,248 B gz, same margin, to the next 100): keeping
 * a response's key in the browser, moving its end, and fetching the earlier answers
 * beside the survey (~1,550 B).
 *
 * Raised to 40,100 by showing an unfinished survey again (ENG-8578; 40,042 B gz, same margin, to the next
 * 100): skipping its display rules while this browser can continue it, keeping it away once closed, and
 * Restart (~800 B).
 *
 * Kept there by the Finish later review fixes (40,004 B gz on CI, same margin, to the next 100): the key has one
 * entry per survey, written the same way in localStorage and in a session cookie. Measure on Linux: macOS
 * gzips this file ~70 B smaller.
 *
 * Raised to 40,400 by the two-tab fixes of Finish later (40,279 B gz, same margin, to the next 100): a save that
 * returns late, or a Restart, leaves the key of a newer response another tab started, and a logout in another
 * tab keeps this one from storing a key again (~170 B).
 *
 * Raised to 40,500 by the interval recontact option (ADR 0128; 40,373 B gz, same margin, to the next 100):
 * a sync keeps the newest date of a display, so a survey seen before logging in isn't shown again too soon
 * (~70 B).
 */
const WEB_SHELL_MAX_GZIP_BYTES = 40_500;

/**
 * `/js/sdk/web-popup.js`, the Pop-up's drawing code (ADR 0110): 4,444 B gz when it moved out of the shell,
 * plus the same 40 B margin, to the next 100. It repeats a few of the creatives helpers the shell has too.
 * Raised to 4,700 by the first QA round's fixes (4,615 B gz, same margin): the reset against page CSS,
 * `lang` and direction, the X inset at large radii, the box that scrolls as a Tab stop, per-Section text
 * colours and the kit logo's background. Only pages that show a Pop-up load it.
 * Raised to 5,400 by the second QA round's fixes (5,270 B gz, same margin, to the next 100): a failed image
 * taken off, content kept out of large rounded corners, the dialog keeping its top as the survey changes
 * cards, the cue that more is below, the scroll box named only while it overflows, focus rings fitted
 * per Section, the phone Headline and landscape width, shared space between plain Sections, and the
 * texts redrawn in another language (`update`). This file has its own budget (ADR 0110): the creatives
 * renderer's in `packages/js-core/src/bundle-size.test.ts` holds only the code every page loads.
 * Raised to 5,500 by the third QA round's fixes (5,452 B gz, same margin, to the next 100): the cue that
 * more is below in the colour of the Section at the edge, a ring around the dialog for the box that
 * scrolls, content a failed image leaves empty taken off, and the image widths the editor shares.
 * Raised to 5,600 by the fourth review round (5,547 B gz, same margin, to the next 100): a Section a failed
 * image leaves empty goes too, so the next one keeps clear of the X; the scroll cue's layout read once per
 * frame; the drop shadow kept under the focus ring.
 * Raised to 5,800 by the review fixes (5,663 B gz, same margin, to the next 100): an item or Section
 * background this file doesn't know skips the Pop-up instead of drawing it with a piece missing, and a
 * photo-only Section whose photo fails goes (~120 B together).
 * Raised to 6,000 by the scrollbar the Pop-up shares with the survey (`getScrollbarCss`, ~90 B).
 */
const POPUP_DRAWING_MAX_GZIP_BYTES = 6_000;

/** A class only the Pop-up's stylesheet writes: the shell itself must not carry it. */
const POPUP_DRAWING_MARKER = "fb-creative-popup-fade";

describe("bundle size", () => {
  test("web.umd.cjs stays within its budget", async () => {
    const file = await buildWebShellFile();

    expect(gzipSync(file).length).toBeLessThanOrEqual(WEB_SHELL_MAX_GZIP_BYTES);
    // The Pop-up's drawing code loads on its own (ADR 0110), so it can't creep back into every page.
    expect(file).not.toContain(POPUP_DRAWING_MARKER);
  }, 60_000);

  test("web-popup.js stays within its budget", async () => {
    const { code } = await buildPopupDrawingFile();

    expect(code).toContain(POPUP_DRAWING_MARKER);
    expect(gzipSync(code).length).toBeLessThanOrEqual(POPUP_DRAWING_MAX_GZIP_BYTES);
  }, 60_000);
});
