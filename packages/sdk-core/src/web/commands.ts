import { errorName } from "@formbricks/types/error-handlers";
import { toCommandError } from "@/bridge/commands";
import { getIsStopped, getStartInfo, sendToShell } from "@/bridge/host";
import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { hasOwn } from "@/lib/common/has-own";
import { Logger } from "@/lib/common/logger";
import { type Result, err, okVoid } from "@/types/error";
import { sendCreativeEvents } from "@/web/creative-events";
import {
  handleCreativeClick,
  handleCreativeDismiss,
  handlePopupClick,
  reconcileCreatives,
  settleCreativeShow,
} from "@/web/creatives";
import { handleResponseSaved, handleRestart, receiveInProgress } from "@/web/finish-later";
import type { TPageFacts, TVisitEvent, TWebCommandArgs, TWebDevice } from "@/web/messages";
import { runNoCodeAction } from "@/web/no-code";
import { getPageFacts, setDevice, setPageFacts, setStoredValues } from "@/web/page";
import { checkPageUrl } from "@/web/page-url";
import { handlePopupClosed, handlePopupLanguage, handlePopupShown, watchPopupSurvey } from "@/web/popups";
import { handleSurveyClosing } from "@/web/show-unfinished";
import { receiveVisitEvent } from "@/web/visit";

/**
 * The messages only the web shell sends (`web/messages.ts`). The web build ships inside the web shell's
 * file, so these may change in any PR (ADR 0070); a mobile shell never sends them, and the mobile build
 * answers the commands `unsupported` and ignores the rest.
 */

type TCommandHandler = (args: Record<string, unknown>) => Promise<Result<void, unknown>>;

const invalid = (message: string): Promise<Result<void, unknown>> =>
  Promise.resolve(err({ code: "invalid_input", message }));

const NO_CODE_KINDS: ReadonlySet<string> = new Set(["click", "exitIntent", "fiftyPercentScroll"]);

const toNoCodeEvent = (args: Record<string, unknown>): TWebCommandArgs["noCodeAction"] | null => {
  if (typeof args.kind !== "string" || !NO_CODE_KINDS.has(args.kind)) return null;
  if (args.kind !== "click") return { kind: args.kind as "exitIntent" | "fiftyPercentScroll" };
  const names = Array.isArray(args.actionNames) ? args.actionNames : [];
  return { kind: "click", actionNames: names.filter((name): name is string => typeof name === "string") };
};

const webCommands = {
  checkPageUrl: (args) => {
    if (typeof args.url !== "string") return invalid("checkPageUrl needs a string `url`");
    const { url } = args;
    setPageFacts({ ...getPageFacts(), url });
    return CommandQueue.getInstance().add(checkPageUrl, CommandType.GeneralAction, true, url);
  },
  noCodeAction: (args) => {
    const event = toNoCodeEvent(args);
    if (!event) return invalid("noCodeAction needs a `kind` of click, exitIntent or fiftyPercentScroll");
    return CommandQueue.getInstance().add(runNoCodeAction, CommandType.GeneralAction, true, event);
  },
  redrawCreatives: () =>
    CommandQueue.getInstance().add(
      () => {
        reconcileCreatives();
        return okVoid();
      },
      CommandType.GeneralAction,
      true
    ),
} satisfies Record<keyof TWebCommandArgs, TCommandHandler>;

export type TWebCommandName = keyof typeof webCommands;

const isWebCommand = (name: unknown): name is TWebCommandName =>
  typeof name === "string" && hasOwn(webCommands, name);

const toRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const isPageFacts = (value: unknown): value is TPageFacts => {
  const facts = toRecord(value);
  return (
    typeof facts.url === "string" &&
    typeof facts.path === "string" &&
    typeof facts.search === "string" &&
    typeof facts.referrer === "string" &&
    typeof facts.screenWidth === "number"
  );
};

const VISIT_EVENTS: readonly string[] = ["navigation", "replace", "restore", "hide"] satisfies TVisitEvent[];

const toStored = (value: unknown): string | null | undefined =>
  typeof value === "string" || value === null ? value : undefined;

const receiveWebStart = (message: Record<string, unknown>): void => {
  if (isPageFacts(message.page)) setPageFacts(message.page);
  const device = toRecord(message.device);
  setDevice({
    userAgent: typeof device.userAgent === "string" ? device.userAgent : "",
    maxTouchPoints: typeof device.maxTouchPoints === "number" ? device.maxTouchPoints : 0,
    userAgentData: device.userAgentData as TWebDevice["userAgentData"],
  });
  const stored: Partial<Record<string, string | null>> = {};
  for (const [key, value] of Object.entries(toRecord(message.stored))) {
    const storedValue = toStored(value);
    if (storedValue !== undefined) stored[key] = storedValue;
  }
  setStoredValues(stored);
};

const receiveVisit = (message: Record<string, unknown>): void => {
  if (typeof message.event !== "string" || !VISIT_EVENTS.includes(message.event)) return;
  if (!isPageFacts(message.page)) return;
  receiveVisitEvent(message.event as TVisitEvent, message.page, toStored(message.stored));
  // The page is going away: what is waiting goes out now.
  if (message.event === "hide") sendCreativeEvents();
};

/** The messages that need no answer. */
const webEvents: Record<string, (message: Record<string, unknown>) => void> = {
  "web.start": receiveWebStart,
  "page.facts": (message) => {
    if (isPageFacts(message.page)) setPageFacts(message.page);
  },
  visit: receiveVisit,
  "inProgress.entries": (message) => {
    receiveInProgress(toRecord(message.entries));
  },
  "page.hidden": sendCreativeEvents,
  "creative.click": (message) => {
    if (typeof message.id === "string") handleCreativeClick(message.id);
  },
  "creative.dismiss": (message) => {
    if (typeof message.id === "string") handleCreativeDismiss(message.id);
  },
  "popup.shown": (message) => {
    if (typeof message.id === "string") handlePopupShown(message.id);
  },
  "popup.click": (message) => {
    if (typeof message.id === "string") handlePopupClick(message.id);
  },
  "popup.closed": (message) => {
    if (typeof message.id === "string") handlePopupClosed(message.id);
  },
  "popup.language": (message) => {
    if (typeof message.id === "string" && typeof message.language === "string") {
      handlePopupLanguage(message.id, message.language);
    }
  },
  "survey.responseSaved": (message) => {
    if (typeof message.id !== "string") return;
    handleResponseSaved(message.id, message);
    watchPopupSurvey(message.type, message.id);
  },
  "survey.closing": (message) => {
    if (typeof message.id === "string") handleSurveyClosing(message.id);
  },
  "survey.restart": (message) => {
    if (typeof message.id === "string") void handleRestart(message.id);
  },
  // It saves no display, so this says that a creative's press opened it.
  "survey.continued": (message) => {
    if (typeof message.id === "string") settleCreativeShow(message.id, true);
  },
};

/**
 * Handles `json` when it is a web-only message and says whether it was one. Anything else goes on to the
 * SDK Core every shell runs. Like any message, it counts only after `start` and never after `stop`.
 */
export const receiveWebMessage = (json: string): boolean => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null) return false;
  const message = parsed as Record<string, unknown>;
  const { type, id, name, args } = message;

  if (type === "command") {
    if (typeof id !== "string" || !isWebCommand(name)) return false;
    if (!getStartInfo() || getIsStopped()) return true;
    void webCommands[name](toRecord(args)).then((result) => {
      sendToShell(
        result.ok
          ? { type: "command.result", id, ok: true }
          : { type: "command.result", id, error: toCommandError(result.error) }
      );
    });
    return true;
  }

  const handle = typeof type === "string" && hasOwn(webEvents, type) ? webEvents[type] : undefined;
  if (!handle) return false;
  if (!getStartInfo() || getIsStopped()) return true;
  try {
    handle(message);
  } catch (error) {
    // As in the shared receive: a throw is logged and SDK Core carries on.
    Logger.getInstance().error(`Could not handle a "${String(type)}" message: ${errorName(error)}`);
  }
  return true;
};
