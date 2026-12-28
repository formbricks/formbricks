/**
 * The bridge contract (ENG-7623, ADR 0070): the only way SDK Core and a shell talk. Two pipes carry JSON
 * strings: the shell calls `sdkCore.receive(json)`, and SDK Core calls `host.send(json)`. A message that
 * needs an answer carries an `id`, and the answer repeats it.
 *
 * The web build ships inside the web shell's file, so the calls between those two may change in any PR.
 * Mobile shells are bound by the add-only rules: new messages are optional and gated by `features`, new
 * fields are always optional, unknown messages and fields are ignored, and only an SDK Core major changes
 * `protocol`. Never rename or remove anything below.
 */

export const PROTOCOL = 1;

export type TPlatform = "web-shell" | "ios" | "android" | "react-native" | "flutter";

export type TLogLevel = "error" | "warn" | "info" | "debug";

/** Values an Old SDK saved on the device, handed over once at the first start after the update (ENG-7625). */
export interface TOldSdkData {
  userId?: string;
  contactId?: string;
  segments?: string[];
  displays?: { surveyId: string; createdAt: string }[];
  responses?: string[];
  lastDisplayAt?: string;
}

export type TCommandName =
  | "setup"
  | "setUserId"
  | "setAttributes"
  | "setLanguage"
  | "setAppearance"
  | "track"
  | "setEmbeddedData"
  | "clearEmbeddedData"
  | "logout"
  // iOS only.
  | "cleanup";

/**
 * What each command's `args` holds. Shells convert native types at the edge (a `Date` becomes an ISO
 * string). An argument that doesn't fit gets the `invalid_input` error.
 */
export interface TCommandArgs {
  setup: {
    workspaceId?: string;
    /** @deprecated The old name of `workspaceId`, still accepted. */
    environmentId?: string;
    appUrl?: string;
    /** The old `init` shape, still accepted: identifies the user during setup. */
    userId?: string;
    attributes?: Record<string, string>;
    /** The old name of `appUrl`, still accepted. */
    apiHost?: string;
    appearance?: "light" | "dark" | "system";
    /** iOS/Android: set up again now, even when already set up (ENG-7620 #15). */
    force?: boolean;
  };
  setUserId: { userId: string };
  /** A boolean is sent as its string, as the old JS Core's server call stored it. */
  setAttributes: { attributes: Record<string, string | number | boolean> };
  setLanguage: { language: string };
  setAppearance: { appearance: string };
  track: { code: string; properties?: { hiddenFields: Record<string, string | number | string[]> } };
  setEmbeddedData: { data: Record<string, string | number | boolean | null> };
  clearEmbeddedData: { key?: string };
  logout: Record<string, never>;
  cleanup: { waitForOperations?: boolean };
}

export type TCommandErrorCode = "not_setup" | "invalid_input" | "network_error" | "forbidden" | "unsupported";

/** Passed to the renderer unchanged. A shell may add fields, never change one. */
export interface TSurveyProps {
  survey: unknown;
  appUrl: string;
  workspaceId: string;
  contactId: string | undefined;
  isBrandingEnabled: boolean;
  languageCode: string;
  placement: string;
  clickOutside: boolean;
  overlay: string;
  styling: unknown;
  appearance: "light" | "dark" | "system";
  customCss: unknown;
  hiddenFieldsRecord: Record<string, unknown>;
  // Added by the web build only (spec section 3: a shell may add fields, never change one). Mobile shells
  // never get them, except `continuedResponse`.
  /** The action that fired the survey; the renderer sends it as the response's `meta.action`. */
  action?: string;
  /** The creative whose click opened the survey (ENG-4001). */
  creativeId?: string;
  /** The visit when the survey shows (ENG-3876), saved as the response's visit fields. */
  visit?: unknown;
  /** Whether the survey renders in the page's font (ENG-3864). */
  pageFont?: boolean;
  recaptchaSiteKey?: string;
  isSpamProtectionEnabled?: boolean;
  /** `true` for a survey a creative's press opened: it takes the focus, overlay or not. */
  autoFocus?: boolean;
  /** The browser can keep a key to continue the response with (ADR 0119), so the create asks for one. */
  requestContinueKey?: boolean;
  /** The earlier answers of the response the survey continues, as the server sent them. */
  continuedResponse?: unknown;
  // Added by the mobile build only (ADR 0123).
  /** The secret the survey's create sends, so the app can continue the response later. Never log it. */
  continueSecret?: string;
  /** With `continuedResponse`: the hidden fields a Restart goes on with. */
  restartHiddenFieldsRecord?: Record<string, unknown>;
}

// Shell → SDK Core (`sdkCore.receive`).
export interface TStartMessage {
  type: "start";
  protocol: number;
  /** The optional messages this shell understands. SDK Core never sends one it didn't list. */
  features: string[];
  platform: TPlatform;
  sdkVersion: string;
  /** What SDK Core last sent in `storage.save`, or `null`. */
  saved: string | null;
  /**
   * With the `memory` feature: what the copy before this one last sent in `memory.save`, in this app run.
   * Absent on the first start.
   */
  memory?: string;
  oldSdkData?: TOldSdkData;
  logLevel: TLogLevel;
  debug: boolean;
  /**
   * The browser's or device's preferred languages, most preferred first, as BCP-47 tags that
   * `Intl.getCanonicalLocales` accepts (so no extlang forms like `zh-cmn`). Mobile
   * shells put the app's own language first. Left out when there are none. The matcher tries only the
   * first `MAX_BROWSER_LANGUAGE_CANDIDATES` (10) entries.
   */
  preferredLanguages?: string[];
}

export type TToCore =
  | TStartMessage
  | { type: "stop" }
  | { type: "command"; id: string; name: string; args?: unknown }
  // Header names lower-case, body raw text.
  | { type: "http.response"; id: string; status: number; headers: Record<string, string>; body: string }
  | { type: "http.response"; id: string; error: "network" }
  | { type: "survey.displayCreated"; id: string }
  | { type: "survey.responseCreated"; id: string; responseId: string }
  | { type: "survey.finished"; id: string; responseId?: string }
  | { type: "survey.closed"; id: string }
  // "busy", a load error, a timeout or a render error.
  | { type: "survey.failed"; id: string; reason: string };

// SDK Core → shell (`host.send`).
export type TToShell =
  | { type: "ready"; protocol: number; coreVersion: string }
  // No answer; the shell applies them in order and logs a failed write.
  | { type: "storage.save"; value: string }
  | { type: "storage.remove" }
  /**
   * Feature `memory`: what SDK Core keeps in memory only (the Embedded Data bag). The shell keeps the
   * last value in memory, never on disk, and hands it back as `start.memory` to the next copy it starts.
   * Opaque to the shell, so the rules about it stay in SDK Core.
   */
  | { type: "memory.save"; value: string }
  // `timeoutMs` is a hint: SDK Core owns the timeout with its own timer.
  | {
      type: "http.request";
      id: string;
      method: "GET" | "POST";
      url: string;
      headers: Record<string, string>;
      body?: string;
      timeoutMs: number;
    }
  | { type: "command.result"; id: string; ok: true }
  | {
      type: "command.result";
      id: string;
      error: { code: TCommandErrorCode; message: string; status?: number };
    }
  | { type: "survey.show"; id: string; props: TSurveyProps }
  | { type: "survey.update"; id: string; appearance: string }
  | { type: "survey.close"; id: string }
  | { type: "log"; level: TLogLevel; message: string }
  | { type: "event"; name: string; payload: unknown };

export type TToShellType = TToShell["type"];

/**
 * The messages every protocol-1 shell understands. A message added later is optional: it goes in
 * `OPTIONAL_MESSAGES` under the feature a shell lists to receive it, never here.
 */
export const PROTOCOL_1_MESSAGES: ReadonlySet<string> = new Set<TToShellType>([
  "ready",
  "storage.save",
  "storage.remove",
  "http.request",
  "command.result",
  "survey.show",
  "survey.update",
  "survey.close",
  "log",
  "event",
]);

/** Optional message type → the feature a shell lists in `start.features` to receive it. */
export const OPTIONAL_MESSAGES: Readonly<Record<string, string>> = { "memory.save": "memory" };

/** The SDK Core interface a shell runs. */
export interface TSdkCore {
  receive: (json: string) => void;
}

/** What a shell hands SDK Core. */
export interface THost {
  send: (json: string) => void;
}
