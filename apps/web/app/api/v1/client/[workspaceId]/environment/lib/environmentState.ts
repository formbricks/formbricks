import "server-only";
import { createCacheKey } from "@formbricks/cache";
import type { TCreativePayload } from "@formbricks/creatives";
import { TJsWorkspaceState } from "@formbricks/types/js";
import {
  addLegacyProjectOverwritesToList,
  addLegacyProjectToEnvironmentState,
} from "@/app/lib/api/api-backwards-compat";
import { IS_RECAPTCHA_CONFIGURED, RECAPTCHA_SITE_KEY } from "@/lib/constants";
import { markAppSetupCompleted } from "./app-setup";
import { readCachedState } from "./cached-state";
import { getWorkspaceStateData } from "./data";

/** The environment payload's `data`: the survey state plus the creatives (`@formbricks/creatives`). */
export type TWorkspaceStatePayload = TJsWorkspaceState["data"] & { creatives?: TCreativePayload[] };

type WorkspaceState = { data: TWorkspaceStatePayload };

/** Fetch workspace state from Redis, with a bounded local fallback during Redis outages. */
export const getWorkspaceState = async (workspaceId: string): Promise<{ data: TWorkspaceStatePayload }> => {
  const loadState = async (): Promise<WorkspaceState> => {
    // Single optimized database call replacing multiple service calls
    const { workspace, surveys, actionClasses, creatives } = await getWorkspaceStateData(workspaceId);

    // A one-time setup flag that can tolerate TTL-based cache expiration
    if (!workspace.appSetupCompleted) {
      await markAppSetupCompleted({
        workspaceId,
        organizationId: workspace.organizationId,
        numSurveys: surveys.length,
        actionClasses,
      });
    }

    // The legacy `project` alias below would otherwise repeat the workspace custom CSS (up to 100 KB)
    // in the same response. Only SDKs from before the rename read `project`, and none of them knows
    // custom CSS, so the alias leaves it out and the CSS is sent exactly once (ENG-3552).
    const { customCss: _workspaceCustomCss, ...legacyProjectSettings } = workspace.workspaceSettings;

    // Build the response data
    // Backwards compat: include `project` alongside `workspace`, and
    // `projectOverwrites` alongside `workspaceOverwrites` in each survey
    const data = addLegacyProjectToEnvironmentState({
      surveys: addLegacyProjectOverwritesToList(surveys),
      actionClasses,
      workspace: workspace.workspaceSettings,
      project: legacyProjectSettings,
      ...(IS_RECAPTCHA_CONFIGURED ? { recaptchaSiteKey: RECAPTCHA_SITE_KEY } : {}),
      // ENG-3994: only when there is something to show, so SDKs and cached states from before
      // creatives never meet the key.
      ...(creatives.length > 0 ? { creatives } : {}),
    } as TWorkspaceStatePayload);

    return { data };
  };

  return readCachedState(createCacheKey.workspace.state(workspaceId), loadState, 60 * 1000);
};
