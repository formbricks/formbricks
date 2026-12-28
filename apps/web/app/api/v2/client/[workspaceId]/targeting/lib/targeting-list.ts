import "server-only";
import { createCacheKey } from "@formbricks/cache";
import type { TCreativePayload, TPopupOpenerPayload, TPopupPayload } from "@formbricks/creatives";
import type { TJsWorkspaceStateActionClass, TJsWorkspaceStateWorkspaceSetting } from "@formbricks/types/js";
import { markAppSetupCompleted } from "@/app/api/v1/client/[workspaceId]/environment/lib/app-setup";
import { readCachedState } from "@/app/api/v1/client/[workspaceId]/environment/lib/cached-state";
import { IS_RECAPTCHA_CONFIGURED, RECAPTCHA_SITE_KEY } from "@/lib/constants";
import { type TTargetingSurvey, getTargetingListData } from "./data";

/** The Targeting list's `data`: `/environment`'s, with surveys that carry no content (ADR 0101). */
export interface TTargetingListPayload {
  surveys: TTargetingSurvey[];
  actionClasses: TJsWorkspaceStateActionClass[];
  workspace: TJsWorkspaceStateWorkspaceSetting;
  recaptchaSiteKey?: string;
  creatives?: TCreativePayload[];
  /** Only on this list, never on `/environment` (ADR 0108); present only when it holds something. */
  popups?: TPopupPayload[];
  /** Feedback buttons and banners that open a Pop-up: like `popups`, only here and only when non-empty. */
  popupOpeners?: TPopupOpenerPayload[];
}

/** The Targeting list from Redis (60 s, its own key), built when it is missing. */
export const getTargetingList = async (workspaceId: string): Promise<{ data: TTargetingListPayload }> => {
  const load = async (): Promise<{ data: TTargetingListPayload }> => {
    const { workspace, surveys, actionClasses, creatives, popups, popupOpeners } =
      await getTargetingListData(workspaceId);

    // SDK Core on a 6.3+ server reads only this list, so it connects the app as `/environment` does.
    if (!workspace.appSetupCompleted) {
      await markAppSetupCompleted({
        workspaceId,
        organizationId: workspace.organizationId,
        numSurveys: surveys.length,
        actionClasses,
      });
    }

    return {
      data: {
        surveys,
        actionClasses,
        workspace: workspace.workspaceSettings,
        ...(IS_RECAPTCHA_CONFIGURED ? { recaptchaSiteKey: RECAPTCHA_SITE_KEY } : {}),
        ...(creatives.length > 0 ? { creatives } : {}),
        ...(popups.length > 0 ? { popups } : {}),
        ...(popupOpeners.length > 0 ? { popupOpeners } : {}),
      },
    };
  };

  return readCachedState(createCacheKey.workspace.targeting(workspaceId), load, 60 * 1000);
};
