import { toCommandError } from "@/bridge/commands";
import { getIsStopped, getStartInfo, sendToShell } from "@/bridge/host";
import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { type Result, err } from "@/types/error";
import { checkPageUrl } from "@/web/page-url";

/**
 * Commands only the web shell sends. The web build ships inside the web shell's file, so these may change
 * in any PR (ADR 0065); a mobile shell never sends them, and the mobile build answers them `unsupported`.
 */
const webCommands = {
  // The page URL, sent after setup, on `registerRouteChange()` and on every SPA navigation.
  checkPageUrl: (args: Record<string, unknown>): Promise<Result<void, unknown>> => {
    if (typeof args.url !== "string") {
      return Promise.resolve(err({ code: "invalid_input", message: "checkPageUrl needs a string `url`" }));
    }
    return CommandQueue.getInstance().add(checkPageUrl, CommandType.GeneralAction, true, args.url);
  },
} satisfies Record<string, (args: Record<string, unknown>) => Promise<Result<void, unknown>>>;

export type TWebCommandName = keyof typeof webCommands;

const isWebCommand = (name: unknown): name is TWebCommandName =>
  typeof name === "string" && Object.hasOwn(webCommands, name);

const toArgs = (args: unknown): Record<string, unknown> =>
  typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};

/**
 * Runs `json` when it is a web command and says whether it was one. Anything else goes on to the SDK Core
 * every shell runs. Like any command, it counts only after `start` and never after `stop`.
 */
export const receiveWebCommand = (json: string): boolean => {
  let message: unknown;
  try {
    message = JSON.parse(json);
  } catch {
    return false;
  }
  if (typeof message !== "object" || message === null) return false;
  const { type, id, name, args } = message as Record<string, unknown>;
  if (type !== "command" || typeof id !== "string" || !isWebCommand(name)) return false;
  if (!getStartInfo() || getIsStopped()) return true;

  void webCommands[name](toArgs(args)).then((result) => {
    sendToShell(
      result.ok
        ? { type: "command.result", id, ok: true }
        : { type: "command.result", id, error: toCommandError(result.error) }
    );
  });
  return true;
};
