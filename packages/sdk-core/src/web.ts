/**
 * The web build of SDK Core (`dist/web.js`), which the web shell bundles. It is the mobile build plus the
 * web-only rules, plugged in through the extension hooks (`lib/common/extensions.ts`), and the messages
 * only the web shell sends and gets (`web/messages.ts`).
 */
import type { THost, TSdkCore } from "@/bridge/types";
import { createSdkCore as createSharedSdkCore } from "@/core";
import { Config } from "@/lib/common/config";
import { registerExtensions } from "@/lib/common/extensions";
import { receiveWebMessage } from "@/web/commands";
import { settleCreativeShow, watchCreativeShow } from "@/web/creatives";
import { webExtensions } from "@/web/extensions";
import { connectWebHost, sendWebMessage } from "@/web/host";
import { watchPopupSurvey } from "@/web/popups";

registerExtensions(webExtensions);

const parse = (json: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * A creative's press counts once its survey showed (ENG-4000): the `survey.show` going out and the
 * shell's answer about it coming back are watched here, since only the shell knows whether it showed.
 */
const watchOutgoing = (json: string): void => {
  if (json.includes('"storage.save"')) announceEligibleSurveys();
  if (!json.includes('"survey.show"')) return;
  const message = parse(json);
  const survey = (message?.props as { survey?: { id?: unknown } } | undefined)?.survey;
  if (message?.type === "survey.show" && typeof message.id === "string" && typeof survey?.id === "string") {
    watchCreativeShow(message.id, survey.id);
  }
};

/**
 * Every config SDK Core keeps is saved. When it leaves a survey that can show to this visitor, the shell
 * warms the renderer cache, so visitors with none never download it (ENG-3776). Watched here so the code
 * both builds share stays the same.
 */
const announceEligibleSurveys = (): void => {
  // A config saved before setup completes it may hold no survey list yet.
  const surveys = Config.getInstance().peek()?.filteredSurveys as unknown;
  if (Array.isArray(surveys) && surveys.length > 0) sendWebMessage({ type: "surveys.eligible" });
};

const watchIncoming = (json: string): void => {
  if (!json.includes('"survey.')) return;
  const message = parse(json);
  if (typeof message?.id !== "string") return;
  // After SDK Core recorded it: a Pop-up's survey counts its Click, or closes the Pop-up as it finishes.
  watchPopupSurvey(message.type, message.id);
  if (message.type === "survey.failed") settleCreativeShow(message.id, false);
  else if (message.type === "survey.displayCreated" || message.type === "survey.closed") {
    settleCreativeShow(message.id, true);
  }
};

/** SDK Core with the web-only messages in front of the shared ones. */
export const createSdkCore = (host: THost): TSdkCore => {
  connectWebHost((json) => {
    host.send(json);
  });
  const core = createSharedSdkCore({
    send: (json) => {
      host.send(json);
      watchOutgoing(json);
    },
  });
  return {
    receive: (json: string): void => {
      if (receiveWebMessage(json)) return;
      core.receive(json);
      watchIncoming(json);
    },
  };
};

export { PROTOCOL } from "@/bridge/types";
export type * from "@/bridge/types";
export type * from "@/web/messages";
export { WEB_STORAGE_KEYS } from "@/web/messages";
export type { TWebCommandName } from "@/web/commands";
export type { TFormbricksEventName, TFormbricksEventPayloads } from "@/lib/common/events";
export type {
  TDebugEvent,
  TDebugPopupEvent,
  TDebugPopupOutcome,
  TDebugSurveyEvent,
  TDebugVisitEvent,
} from "@/types/debug";
