import {
  PROTOCOL,
  type TCommandArgs,
  type TCommandName,
  type TFormbricksEventName,
  type TFormbricksEventPayloads,
  type THost,
  type TSdkCore,
  type TToShell,
  type TWebCommandName,
} from "@formbricks/sdk-core/web";
import { dispatchCoreEvent, offFormbricksEvent, onFormbricksEvent } from "@/lib/events";
import { sendHttpRequest } from "@/lib/http";
import { log, setLogLevel } from "@/lib/logger";
import { addPageChangeListeners, getIsDebug, getPreferredLanguages } from "@/lib/page";
import { addLiveRegion, prefetchRenderer, setRendererNonce } from "@/lib/renderer";
import { readSaved, removeSaved, writeSaved } from "@/lib/storage";
import { type TSurveyAnswer, createSurveyDisplay } from "@/lib/survey-display";

type TCommandResult = Extract<TToShell, { type: "command.result" }>;

/** What `setup()` takes: the setup command's arguments, plus the web-only `prefetch` option. */
export type TSetupConfig = TCommandArgs["setup"] & {
  /** Warm the renderer's cache during setup. Set it false when the host CSP blocks prefetch. Defaults to true. */
  prefetch?: boolean;
};

/** Every `window.formbricks` method the old JS Core had (its `src/index.ts`), with the same signatures. */
export interface TFormbricks {
  /** @deprecated Use setup() instead. */
  init: (initConfig: TSetupConfig) => Promise<void>;
  setup: (config: TSetupConfig) => Promise<void>;
  setEmail: (email: string) => Promise<void>;
  setAttribute: (key: string, value: string) => Promise<void>;
  setAttributes: (attributes: Record<string, string>) => Promise<void>;
  setLanguage: (language: string) => Promise<void>;
  setUserId: (userId: string) => Promise<void>;
  track: (code: string, properties?: TCommandArgs["track"]["properties"]) => Promise<void>;
  logout: () => Promise<void>;
  registerRouteChange: () => Promise<void>;
  setNonce: (nonce: string | undefined) => void;
  setAppearance: (appearance: "light" | "dark" | "system") => void;
  setEmbeddedData: (data: TCommandArgs["setEmbeddedData"]["data"]) => void;
  clearEmbeddedData: (...args: [] | [key: string]) => void;
  on: <E extends TFormbricksEventName>(
    event: E,
    handler: (payload: TFormbricksEventPayloads[E]) => void
  ) => () => void;
  off: <E extends TFormbricksEventName>(
    event: E,
    handler: (payload: TFormbricksEventPayloads[E]) => void
  ) => void;
}

/**
 * The web shell: SDK Core's web build plus everything that needs the browser (ENG-7621). It owns the
 * storage key, the network, page facts, the renderer and logging, and keeps every `window.formbricks`
 * method of the old JS Core. Every method resolves once SDK Core has answered and never rejects; a failure
 * is logged, as before.
 */
export const createWebShell = (createSdkCore: (host: THost) => TSdkCore): TFormbricks => {
  const pendingCommands = new Map<string, (result: TCommandResult) => void>();
  let nextCommandId = 0;

  // Messages for SDK Core, delivered in order on a later turn, so `receive` never runs from inside `send`
  // (a host `on()` handler that calls a method, for one, runs inside `send`).
  const inbox: string[] = [];
  let isDrainScheduled = false;
  const drainInbox = (): void => {
    isDrainScheduled = false;
    let json = inbox.shift();
    while (json !== undefined) {
      core.receive(json);
      json = inbox.shift();
    }
  };
  const toCore = (message: object): void => {
    inbox.push(JSON.stringify(message));
    if (isDrainScheduled) return;
    isDrainScheduled = true;
    queueMicrotask(drainInbox);
  };

  const surveyDisplay = createSurveyDisplay((answer: TSurveyAnswer) => {
    toCore(answer);
  });

  const handleMessage = (message: TToShell): void => {
    switch (message.type) {
      case "ready":
        log("info", `SDK Core ${message.coreVersion} (bundled), protocol ${message.protocol.toString()}`);
        return;
      case "storage.save":
        writeSaved(message.value);
        return;
      case "storage.remove":
        removeSaved();
        return;
      case "http.request":
        void sendHttpRequest(message).then(toCore);
        return;
      case "command.result": {
        const resolve = pendingCommands.get(message.id);
        pendingCommands.delete(message.id);
        resolve?.(message);
        return;
      }
      case "survey.show":
        void surveyDisplay.show(message.id, message.props);
        return;
      case "survey.update":
        surveyDisplay.update(message.id, message.appearance);
        return;
      case "survey.close":
        surveyDisplay.close(message.id);
        return;
      case "log":
        log(message.level, message.message);
        return;
      case "event":
        dispatchCoreEvent(message.name, message.payload);
        return;
      default:
      // A message this shell doesn't know: ignored (ADR 0065).
    }
  };

  const core = createSdkCore({
    send: (json: string) => {
      handleMessage(JSON.parse(json) as TToShell);
    },
  });

  const isDebug = getIsDebug();
  const logLevel = isDebug ? "debug" : "warn";
  setLogLevel(logLevel);
  toCore({
    type: "start",
    protocol: PROTOCOL,
    features: [],
    platform: "web-shell",
    sdkVersion: __WEB_SHELL_VERSION__,
    saved: readSaved(),
    logLevel,
    debug: isDebug,
    preferredLanguages: getPreferredLanguages(),
  });

  const run = (name: TCommandName | TWebCommandName, args: object = {}): Promise<TCommandResult> =>
    new Promise((resolve) => {
      nextCommandId += 1;
      const id = `web-${nextCommandId.toString()}`;
      pendingCommands.set(id, (result) => {
        if ("error" in result) log("debug", `${name}: ${result.error.code} - ${result.error.message}`);
        resolve(result);
      });
      toCore({ type: "command", id, name, args });
    });

  const runAndForget = async (name: TCommandName | TWebCommandName, args: object = {}): Promise<void> => {
    await run(name, args);
  };

  const checkPageUrl = (): Promise<void> => runAndForget("checkPageUrl", { url: window.location.href });

  const setup = async (config: TSetupConfig): Promise<void> => {
    const result = await run("setup", config);
    if (!("ok" in result)) return;

    addLiveRegion();
    const appUrl = config.appUrl ?? config.apiHost;
    if (config.prefetch !== false && appUrl) prefetchRenderer(appUrl);
    addPageChangeListeners(() => void checkPageUrl());
    // A turn later, so a method called right after `setup()` (a `setUserId`) is queued before the page's
    // first view is tracked.
    setTimeout(() => void checkPageUrl(), 0);
  };

  return {
    // oxlint-disable-next-line typescript/no-deprecated -- the old `init` shim, kept so old snippets keep working
    init: setup,
    setup,
    setEmail: (email) => runAndForget("setAttributes", { attributes: { email } }),
    setAttribute: (key, value) => runAndForget("setAttributes", { attributes: { [key]: value } }),
    setAttributes: (attributes) => runAndForget("setAttributes", { attributes }),
    setLanguage: (language) => runAndForget("setLanguage", { language }),
    setUserId: (userId) => runAndForget("setUserId", { userId }),
    track: (code, properties) => runAndForget("track", { code, properties }),
    logout: () => runAndForget("logout"),
    registerRouteChange: checkPageUrl,
    setNonce: setRendererNonce,
    // Not queued behind setup: it works before setup, and an open survey switches in place.
    setAppearance: (appearance) => void runAndForget("setAppearance", { appearance }),
    // Network-free and not queued behind setup, so it is free to call on every route change (ENG-1844).
    setEmbeddedData: (data) => void runAndForget("setEmbeddedData", { data }),
    // Only a call with no argument clears everything: `clearEmbeddedData(dataLayer.missingKey)` must not.
    clearEmbeddedData: (...args) => {
      if (args.length === 0) {
        void runAndForget("clearEmbeddedData");
        return;
      }
      const [key] = args;
      if (typeof key !== "string") {
        log(
          "error",
          "clearEmbeddedData: expected a field name — nothing was cleared (call with no argument to clear everything)"
        );
        return;
      }
      void runAndForget("clearEmbeddedData", { key });
    },
    on: onFormbricksEvent,
    off: offFormbricksEvent,
  };
};
