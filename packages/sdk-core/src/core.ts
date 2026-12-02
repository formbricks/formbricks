import { runCommand } from "@/bridge/commands";
import {
  connectHost,
  getIsStopped,
  getStartInfo,
  markStopped,
  sendToShell,
  setStartInfo,
} from "@/bridge/host";
import { receiveHttpResponse } from "@/bridge/http";
import { cancelAllTimers } from "@/bridge/timers";
import { PROTOCOL, type THost, type TLogLevel, type TPlatform, type TSdkCore } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { adoptOldSdkData } from "@/lib/common/old-sdk-data";
import { closeOpenShows, receiveSurveyCallback, receiveSurveyEnd } from "@/lib/survey/widget";

/** SDK Core's own semver, from `package.json`; a major is a protocol bump. */
declare const __SDK_CORE_VERSION__: string;

const LOG_LEVELS: readonly string[] = ["error", "warn", "info", "debug"] satisfies TLogLevel[];

const toStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const start = (message: Record<string, unknown>): void => {
  // A second `start` is ignored: the shell reads its storage once.
  if (getStartInfo()) return;

  const logLevel = (
    typeof message.logLevel === "string" && LOG_LEVELS.includes(message.logLevel) ? message.logLevel : "error"
  ) as TLogLevel;

  setStartInfo({
    platform: (typeof message.platform === "string" ? message.platform : "web-shell") as TPlatform,
    sdkVersion: typeof message.sdkVersion === "string" ? message.sdkVersion : "",
    features: toStringList(message.features),
    logLevel,
    debug: message.debug === true,
    preferredLanguages: toStringList(message.preferredLanguages),
  });
  Logger.getInstance().configure({ logLevel });
  const config = Config.getInstance();
  config.loadSaved(typeof message.saved === "string" ? message.saved : null);
  // The shell hands Old SDK data over only when its own key is empty (spec section 4); saved data wins.
  if (message.oldSdkData !== undefined) {
    const oldSdkUser = adoptOldSdkData(message.oldSdkData);
    if (oldSdkUser) config.loadOldSdkUser(oldSdkUser);
  }

  sendToShell({ type: "ready", protocol: PROTOCOL, coreVersion: __SDK_CORE_VERSION__ });
};

/** On `stop`, the open survey is closed, every timer is cancelled, and nothing more is sent. Saved data stays. */
const stop = (): void => {
  closeOpenShows();
  cancelAllTimers();
  markStopped();
};

const handleMessage = (message: Record<string, unknown>): void => {
  if (message.type === "start") {
    start(message);
    return;
  }
  // Nothing but `start` counts before `start`.
  if (!getStartInfo()) return;

  switch (message.type) {
    case "stop":
      stop();
      return;
    case "command":
      if (typeof message.id === "string" && typeof message.name === "string") {
        void runCommand(message.id, message.name, message.args);
      }
      return;
    case "http.response":
      receiveHttpResponse(message);
      return;
    case "survey.displayCreated":
    case "survey.responseCreated":
    case "survey.finished":
      if (typeof message.id === "string") {
        receiveSurveyCallback({ type: message.type, id: message.id, responseId: message.responseId });
      }
      return;
    case "survey.closed":
    case "survey.failed":
      if (typeof message.id === "string") {
        receiveSurveyEnd({ type: message.type, id: message.id, reason: message.reason });
      }
      return;
    default:
    // Unknown messages are ignored (ADR 0065): a newer shell may send what this SDK Core doesn't know.
  }
};

/**
 * Creates SDK Core and connects it to the shell. The shell calls `receive` with each message, from one
 * serial thread; SDK Core answers through `host.send`, on that same thread. One SDK Core per JS realm.
 */
export const createSdkCore = (host: THost): TSdkCore => {
  connectHost((json) => {
    host.send(json);
  });

  return {
    receive: (json: string): void => {
      if (getIsStopped()) return;
      let message: unknown;
      try {
        message = JSON.parse(json);
      } catch {
        return;
      }
      if (typeof message !== "object" || message === null || Array.isArray(message)) return;
      try {
        handleMessage(message as Record<string, unknown>);
      } catch (error) {
        Logger.getInstance().error(
          `Could not handle a "${String((message as { type?: unknown }).type)}" message: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    },
  };
};
