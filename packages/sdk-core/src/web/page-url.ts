import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { setIsSurveyRunning } from "@/lib/survey/widget";
import { type Result, okVoid } from "@/types/error";
import { reconcileCreatives } from "@/web/creatives";
import { reconcileInProgress } from "@/web/finish-later";
import { cancelScheduledSurvey, checkTimeOnPage, getNoCodeActions, trackNoCode } from "@/web/no-code";
import { matchesUrlFilters } from "@/web/url-filters";

/**
 * The old JS Core's `checkPageUrl` (`lib/survey/no-code-action.ts`). The web shell sends the page URL
 * after setup, on `registerRouteChange()` and on every SPA navigation. Creatives are decided first, so
 * they are on the page before any page-view action is tracked. Then a page that no longer matches a
 * page-view action calls off that action's survey if it is still waiting out its delay, and each
 * page-view action whose URL filters match is tracked. The time-on-page timers are checked last.
 *
 * It runs as one queued command, so it tracks directly rather than queueing each action: the queue answers
 * a command once it has run, so queueing from inside a queued command would wait on itself.
 */
export const checkPageUrl = async (url: string): Promise<Result<void, unknown>> => {
  Logger.getInstance().debug(`Checking page url: ${url}`);

  reconcileInProgress();
  reconcileCreatives();

  // No config (a reset while the page stays open): there is nothing to match.
  if (!Config.getInstance().peek()) return okVoid();

  const matching = getNoCodeActions("pageView").filter((action) => {
    const urlFilters = action.noCodeConfig?.urlFilters ?? [];
    const connector = action.noCodeConfig?.urlFiltersConnector ?? "or";
    if (matchesUrlFilters(url, urlFilters, connector)) return true;
    if (cancelScheduledSurvey(action.name)) setIsSurveyRunning(false);
    return false;
  });
  // Tracked only after every call-off, so a survey left waiting from the last page can't hold the
  // one-survey guard against this page's.
  for (const action of matching) await trackNoCode(action.name, "page view");

  checkTimeOnPage(url);

  return okVoid();
};
