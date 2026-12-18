import { sendToShell } from "@/bridge/host";
import { type TCommandArgs, type TCommandErrorCode, type TCommandName } from "@/bridge/types";
import * as Appearance from "@/lib/common/appearance";
import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { Config } from "@/lib/common/config";
import { hasOwn } from "@/lib/common/has-own";
import { Logger } from "@/lib/common/logger";
import * as Setup from "@/lib/common/setup";
import { getIsSetup } from "@/lib/common/status";
import * as Action from "@/lib/survey/action";
import { EmbeddedDataStore, type TEmbeddedDataInput } from "@/lib/survey/embedded-data";
import { updateOpenSurveyAppearance } from "@/lib/survey/widget";
import * as Attribute from "@/lib/user/attribute";
import { UpdateQueue } from "@/lib/user/update-queue";
import * as User from "@/lib/user/user";
import { type TConfigInput } from "@/types/config";
import { type Result, err, okVoid } from "@/types/error";

type TCommandResult = Result<void, unknown>;

// At error, as the command queue logs its own failures: a refused call changes nothing, and the shells
// log a command's answer only at debug.
const invalidInput = (message: string): TCommandResult => {
  Logger.getInstance().error(message);
  return err({ code: "invalid_input", message });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The command's `args`, or `{}` when the shell sent none. */
const toArgs = (args: unknown): Record<string, unknown> | null => {
  if (args === undefined || args === null) return {};
  return isRecord(args) ? args : null;
};

const isAttributeRecord = (value: unknown): value is Record<string, string | number | boolean> =>
  isRecord(value) &&
  Object.values(value).every(
    (entry) => typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean"
  );

/** A boolean becomes the string the server would store for it (`contacts/lib/attributes.ts`). */
const toAttributes = (
  attributes: Record<string, string | number | boolean>
): Record<string, string | number> =>
  Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => [
      key,
      typeof value === "boolean" ? String(value) : value,
    ])
  );

/**
 * A command that queued a user update answers once that update has gone out: the queue coalesces a
 * burst of them into one `/user` call, so this waits outside the command queue. A failed command queued
 * nothing, so it answers at once.
 */
const afterUserUpdates = async (result: TCommandResult): Promise<TCommandResult> => {
  if (!result.ok) return result;
  const outcome = await UpdateQueue.getInstance().whenSettled();
  if (typeof outcome === "string") return result;
  if (outcome.status === 409) {
    return err({
      code: "network_error",
      status: 409,
      message:
        "Contact data changed or is busy. Reconcile the latest attributes before submitting them again.",
    });
  }
  return err({
    code: outcome.code,
    message:
      outcome.status >= 500 || outcome.status === 408
        ? "The user update could not be confirmed."
        : "The server refused the user update.",
  });
};

const queue = (): CommandQueue => CommandQueue.getInstance();

/**
 * Runs without a finished setup: 2.3's mobile SDKs cleared the user at once, so a logout before setup
 * (or one a shell resends after SDK Core restarted) still logs out a saved user. Queued, it runs after
 * a setup sent before it. Saved data too broken to log out is thrown away by the next setup anyway.
 */
const logoutEvenIfNotSetUp = (): Result<void> =>
  getIsSetup() || Config.getInstance().peek() ? User.logout() : okVoid();

/**
 * Runs an Embedded Data change at once, or behind the commands already queued. A `setUserId` or
 * `logout` still waiting there clears the bag when it runs, so a change made after it must wait too.
 */
const inOrder = (change: () => void): TCommandResult | Promise<TCommandResult> => {
  const run = (): TCommandResult => {
    change();
    return okVoid();
  };
  return queue().isBusy() ? queue().add(run, CommandType.UserAction, false) : run();
};

type TCommandHandler = (args: Record<string, unknown>) => Promise<TCommandResult> | TCommandResult;

/** The commands only the mobile build answers: the mobile entry adds them with `addMobileCommand`. */
type TMobileCommandName = "cleanup";

const handlers: Record<Exclude<TCommandName, TMobileCommandName>, TCommandHandler> &
  Partial<Record<TMobileCommandName, TCommandHandler>> = {
  setup: (args) => {
    // Appearance is local, not part of the saved setup config, and must be in place before the first
    // survey shows, so it is applied here rather than through the queue.
    const { appearance, apiHost, ...setupConfig } = args as TCommandArgs["setup"];
    if (appearance !== undefined) Appearance.setAppearance(appearance);
    // The old `init` shape named the app URL `apiHost`.
    const configInput = {
      ...setupConfig,
      ...(apiHost !== undefined && setupConfig.appUrl === undefined && { appUrl: apiHost }),
    } as TConfigInput;
    return queue().add(Setup.setup, CommandType.Setup, false, configInput);
  },
  setUserId: async (args) => {
    if (typeof args.userId !== "string") return invalidInput("setUserId needs a string `userId`");
    return afterUserUpdates(await queue().add(User.setUserId, CommandType.UserAction, true, args.userId));
  },
  setAttributes: async (args) => {
    if (!isAttributeRecord(args.attributes)) {
      return invalidInput("setAttributes needs `attributes` with string, number or boolean values");
    }
    return afterUserUpdates(
      await queue().add(Attribute.setAttributes, CommandType.UserAction, true, toAttributes(args.attributes))
    );
  },
  setLanguage: async (args) => {
    if (typeof args.language !== "string") return invalidInput("setLanguage needs a string `language`");
    return afterUserUpdates(
      await queue().add(Attribute.setAttributes, CommandType.UserAction, true, { language: args.language })
    );
  },
  // Not queued, so it works before setup, and an open survey switches in place.
  setAppearance: (args) => {
    if (!Appearance.setAppearance(args.appearance)) {
      Logger.getInstance().warn(`Unknown appearance "${String(args.appearance)}", keeping the current one`);
      return invalidInput('setAppearance needs `appearance`: "light", "dark" or "system"');
    }
    updateOpenSurveyAppearance(Appearance.getAppearance());
    return okVoid();
  },
  track: (args) => {
    if (typeof args.code !== "string") return invalidInput("track needs a string `code`");
    const properties = isRecord(args.properties) ? args.properties : undefined;
    return queue().add(Action.trackCodeAction, CommandType.GeneralAction, true, args.code, properties);
  },
  // Network-free and needs no setup (ENG-1844).
  setEmbeddedData: (args) => {
    if (!isRecord(args.data)) return invalidInput("setEmbeddedData needs `data` as an object");
    // Values pass through unchecked, as from a host page: the renderer applies the ingest contract.
    const data = args.data as TEmbeddedDataInput;
    return inOrder(() => {
      EmbeddedDataStore.getInstance().setEmbeddedData(data);
    });
  },
  // Without `key`, clears the whole bag.
  clearEmbeddedData: (args) => {
    if (args.key !== undefined && typeof args.key !== "string") {
      return invalidInput("clearEmbeddedData needs a string `key`, or none");
    }
    const key = args.key;
    return inOrder(() => {
      const store = EmbeddedDataStore.getInstance();
      if (key === undefined) store.clearEmbeddedData();
      else store.clearEmbeddedData(key);
    });
  },
  logout: () => queue().add(logoutEvenIfNotSetUp, CommandType.GeneralAction, false),
};

const isCommandName = (name: string): name is TCommandName => hasOwn(handlers, name);

/**
 * Adds a command only the mobile build answers (`src/mobile.ts`), so the web file carries none of its
 * code and answers it `unsupported`, as the mobile file answers the web-only commands.
 */
export const addMobileCommand = (name: TMobileCommandName, handler: TCommandHandler): void => {
  handlers[name] = handler;
};

const ERROR_CODES: Readonly<Record<string, TCommandErrorCode>> = {
  not_setup: "not_setup",
  missing_field: "invalid_input",
  invalid_code: "invalid_input",
  invalid_input: "invalid_input",
  forbidden: "forbidden",
};

export const toCommandError = (
  error: unknown
): { code: TCommandErrorCode; message: string; status?: number } => {
  const { code, message, field, status } =
    isRecord(error) || error instanceof Error ? (error as Record<string, unknown>) : {};
  const errorCode = (typeof code === "string" ? ERROR_CODES[code] : undefined) ?? "network_error";
  if (typeof message === "string") {
    return { code: errorCode, message, ...(typeof status === "number" && { status }) };
  }
  return {
    code: errorCode,
    message: typeof field === "string" ? `Missing ${field}` : "Something went wrong",
  };
};

/** Runs one `command` and answers it with `command.result` once it has really finished. */
export const runCommand = async (id: string, name: string, rawArgs: unknown): Promise<void> => {
  let result: TCommandResult;
  const args = toArgs(rawArgs);

  const handler = isCommandName(name) ? handlers[name] : undefined;
  if (!handler) {
    sendToShell({
      type: "command.result",
      id,
      error: { code: "unsupported", message: `This SDK Core has no command "${name}"` },
    });
    return;
  }

  if (args === null) {
    result = invalidInput(`${name} needs its arguments as an object`);
  } else {
    try {
      result = await handler(args);
    } catch (error) {
      result = err(error);
    }
  }

  sendToShell(
    result.ok
      ? { type: "command.result", id, ok: true }
      : { type: "command.result", id, error: toCommandError(result.error) }
  );
};
