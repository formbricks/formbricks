import {
  PROTOCOL,
  type TCommandArgs,
  type TCommandName,
  type TFormbricksEventName,
  type TFormbricksEventPayloads,
  type THost,
  type TSdkCore,
  type TToCore,
  type TToShell,
  type TVisitEvent,
  type TWebCommandName,
  type TWebToCore,
  type TWebToShell,
} from "@formbricks/sdk-core/web";
import {
  openCreativeTab,
  redrawCreatives,
  sendCreativeEvents,
  setCreativeAppearance,
  setCreativeHandlers,
  showCreatives,
} from "@/lib/creatives";
import { loadDebugPanel } from "@/lib/debug-panel";
import { dispatchCoreEvent, offFormbricksEvent, onFormbricksEvent } from "@/lib/events";
import { sendHttpRequest } from "@/lib/http";
import { clearInProgress, isKeyStored, readInProgress, writeInProgress } from "@/lib/in-progress";
import { log, setLogLevel } from "@/lib/logger";
import { setClickActions } from "@/lib/no-code";
import { getDevice, getIsDebug, getPageFacts, getPreferredLanguages } from "@/lib/page";
import { addPageListeners } from "@/lib/page-listeners";
import { createPopupDisplay } from "@/lib/popup";
import { addLiveRegion, prefetchRenderer, setRendererNonce } from "@/lib/renderer";
import { readSaved, removeSaved, writeSaved } from "@/lib/storage";
import { type TSurveyAnswer, createSurveyDisplay, settleKeyKept, settleRestart } from "@/lib/survey-display";
import { addVisitListeners } from "@/lib/visit";
import { readStoredVisit, readWebStorage, writeWebStorage } from "@/lib/web-storage";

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
  // Set by a setup SDK Core refused: its 60 s recovery can still complete it, and announces that.
  let wirePageOnSetup: (() => void) | null = null;
  // Where to warm the renderer from once a survey can show; null with `prefetch: false` or before setup.
  let prefetchFrom: string | null = null;
  /** The server SDK Core took for setup, once one passed its checks: where the Pop-up's drawing code loads. */
  let appUrl: string | undefined;
  /** Until SDK Core takes one, the latest setup's server, as a creative's press can open a Pop-up meanwhile. */
  let pendingAppUrl: string | undefined;

  // Messages for SDK Core, delivered in order on a later turn, so `receive` never runs from inside `send`
  // (a host `on()` handler that calls a method, for one, runs inside `send`).
  const inbox: string[] = [];
  let isDrainScheduled = false;
  const drainInbox = (): void => {
    isDrainScheduled = false;
    let json = inbox.shift();
    while (json !== undefined) {
      core.receive(
        JSON.stringify({ type: "inProgress.entries", entries: readInProgress() } satisfies TWebToCore)
      );
      core.receive(json);
      json = inbox.shift();
    }
  };
  const toCore = (message: TToCore | TWebToCore | TSurveyAnswer): void => {
    inbox.push(JSON.stringify(message));
    if (isDrainScheduled) return;
    isDrainScheduled = true;
    queueMicrotask(drainInbox);
  };

  const surveyDisplay = createSurveyDisplay((answer: TSurveyAnswer) => {
    toCore(answer);
  });
  const popupDisplay = createPopupDisplay(toCore, () => appUrl ?? pendingAppUrl);

  const handleMessage = (message: TToShell | TWebToShell): void => {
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
        popupDisplay.update(message.id, message.appearance);
        return;
      case "survey.close":
        surveyDisplay.close(message.id);
        popupDisplay.close(message.id);
        return;
      case "log":
        log(message.level, message.message);
        return;
      case "event": {
        dispatchCoreEvent(message.name, message.payload);
        if (message.name !== "formbricks_setup_successful") return;
        const wirePage = wirePageOnSetup;
        wirePageOnSetup = null;
        wirePage?.();
        return;
      }
      // The web build's own messages (`@formbricks/sdk-core` `web/messages.ts`).
      case "web.storage.save":
        writeWebStorage(message.area, message.key, message.value);
        return;
      case "surveys.eligible":
        if (prefetchFrom) prefetchRenderer(prefetchFrom);
        return;
      case "noCode.clickActions":
        setClickActions(message.actions);
        return;
      case "creatives.show":
        showCreatives(message.views);
        return;
      case "creatives.events":
        sendCreativeEvents(message.url, message.body);
        return;
      case "creative.openTab":
        openCreativeTab(message.url);
        return;
      // A Pop-up waits out its delay: its images, and the renderer for its survey, load meanwhile.
      case "popup.prepare":
        popupDisplay.prepare(message.view);
        if (prefetchFrom && message.view.survey) prefetchRenderer(prefetchFrom);
        return;
      case "popup.show":
        void popupDisplay.show(message.view, message.survey);
        return;
      case "popup.close":
        popupDisplay.close();
        return;
      case "popup.update":
        popupDisplay.translate(message.view);
        return;
      case "survey.keyKept":
        settleKeyKept(message.id, message.key !== null && isKeyStored(message.key));
        return;
      case "survey.restarted":
        settleRestart(message);
        return;
      case "inProgress.save":
        writeInProgress(message.surveyId, message.value, message.isSession);
        return;
      case "inProgress.clear":
        clearInProgress();
        return;
      default:
      // A message this shell doesn't know: ignored (ADR 0070).
    }
  };

  const core = createSdkCore({
    send: (json: string) => {
      handleMessage(JSON.parse(json) as TToShell | TWebToShell);
    },
  });

  const isDebug = getIsDebug();
  // Errors only by default, like the old JS Core; everything in debug mode.
  const logLevel = isDebug ? "debug" : "error";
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
  let lastPageFacts = JSON.stringify(getPageFacts());
  toCore({
    type: "web.start",
    device: getDevice(),
    page: getPageFacts(),
    stored: readWebStorage(),
  });

  /** The page as SDK Core last heard of it, sent again only when it changed. */
  const syncPageFacts = (): void => {
    const page = getPageFacts();
    const json = JSON.stringify(page);
    if (json === lastPageFacts) return;
    lastPageFacts = json;
    toCore({ type: "page.facts", page });
  };

  const sendVisitEvent = (event: TVisitEvent): void => {
    const page = getPageFacts();
    lastPageFacts = JSON.stringify(page);
    toCore({ type: "visit", event, page, stored: readStoredVisit() });
  };
  addVisitListeners(sendVisitEvent);
  // A phone that rotates changes the width the device conditions read.
  window.addEventListener("resize", syncPageFacts, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") toCore({ type: "page.hidden" });
  });

  setCreativeHandlers({
    onClick: (id) => toCore({ type: "creative.click", id }),
    onDismiss: (id) => toCore({ type: "creative.dismiss", id }),
    onDraw: popupDisplay.redraw,
  });

  const run = (name: TCommandName | TWebCommandName, args: object = {}): Promise<TCommandResult> =>
    new Promise((resolve) => {
      nextCommandId += 1;
      const id = `web-${nextCommandId.toString()}`;
      pendingCommands.set(id, (result) => {
        if ("error" in result) log("debug", `${name}: ${result.error.code} - ${result.error.message}`);
        resolve(result);
      });
      // Rules that read the page (show conditions, URL filters, the visit) see it as it is now.
      syncPageFacts();
      toCore({ type: "command", id, name, args });
    });

  const runAndForget = async (name: TCommandName | TWebCommandName, args: object = {}): Promise<void> => {
    await run(name, args);
  };

  const checkPageUrl = (): Promise<void> => runAndForget("checkPageUrl", { url: window.location.href });

  const wirePage = (): void => {
    addLiveRegion();
    addPageListeners({
      onPageChange: () => void checkPageUrl(),
      onNoCodeEvent: (event) => void runAndForget("noCodeAction", event),
    });
    // A turn later, so a method called right after `setup()` (a `setUserId`) is queued before the page's
    // first view is tracked.
    setTimeout(() => void checkPageUrl(), 0);
  };

  const setup = async (config: TSetupConfig): Promise<void> => {
    if (config.appearance !== undefined) setCreativeAppearance(config.appearance);
    // Read before setup runs: SDK Core says a survey can show while it sets up.
    prefetchFrom = config.prefetch === false ? null : (config.appUrl ?? config.apiHost ?? null);
    wirePageOnSetup = null;
    const setupUrl = config.appUrl ?? config.apiHost;
    if (!appUrl) pendingAppUrl = setupUrl;
    const result = await run("setup", config);
    // SDK Core takes the server once the config passes its checks, before its refresh (`network_error` when
    // that fails and it retries every 60 s), and refuses any other server after that. A refused setup
    // (`missing_field`, `invalid_input`) takes none, so it can't move the drawing file.
    if ("ok" in result || result.error.code === "network_error") appUrl = setupUrl;
    // Also after a failed setup, as the old JS Core did: the panel shows what happened on the page.
    const debugUrl = appUrl ?? pendingAppUrl;
    if (isDebug && debugUrl) loadDebugPanel(debugUrl);
    if (!("ok" in result)) {
      // A failed refresh of saved state leaves SDK Core retrying every 60 s; when that works, the page
      // gets what an ok answer would have given it.
      wirePageOnSetup = wirePage;
      return;
    }
    wirePage();
  };

  return {
    // oxlint-disable-next-line typescript/no-deprecated -- the old `init` shim, kept so old snippets keep working
    init: setup,
    setup,
    setEmail: (email) => runAndForget("setAttributes", { attributes: { email } }),
    setAttribute: (key, value) => runAndForget("setAttributes", { attributes: { [key]: value } }),
    setAttributes: (attributes) => runAndForget("setAttributes", { attributes }),
    // Creatives pick their text from the language the site set.
    setLanguage: async (language) => {
      await runAndForget("setLanguage", { language });
      await runAndForget("redrawCreatives");
    },
    setUserId: (userId) => runAndForget("setUserId", { userId }),
    track: (code, properties) => runAndForget("track", { code, properties }),
    logout: () => runAndForget("logout"),
    registerRouteChange: checkPageUrl,
    setNonce: (nonce) => {
      setRendererNonce(nonce);
      // Creatives already on the page redraw with it: a style element without the nonce stays blocked.
      redrawCreatives();
    },
    // Not queued behind setup: it works before setup, and an open survey or a shown creative switches in place.
    setAppearance: (appearance) => {
      setCreativeAppearance(appearance);
      void runAndForget("setAppearance", { appearance });
    },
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
