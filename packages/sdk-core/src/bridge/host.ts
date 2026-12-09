import {
  OPTIONAL_MESSAGES,
  PROTOCOL_1_MESSAGES,
  type TLogLevel,
  type TPlatform,
  type TToShell,
} from "@/bridge/types";

/** What the shell said in `start`. Fixed for the life of this SDK Core. */
export interface TStartInfo {
  platform: TPlatform;
  sdkVersion: string;
  features: readonly string[];
  logLevel: TLogLevel;
  debug: boolean;
  preferredLanguages: readonly string[];
}

let sendToHost: ((json: string) => void) | null = null;
let startInfo: TStartInfo | null = null;
let isStopped = false;

export const connectHost = (send: (json: string) => void): void => {
  sendToHost = send;
};

export const setStartInfo = (info: TStartInfo): void => {
  startInfo = info;
};

/** `null` until the shell sent `start`. */
export const getStartInfo = (): TStartInfo | null => startInfo;

export const isDebugEnabled = (): boolean => startInfo?.debug ?? false;

export const markStopped = (): void => {
  isStopped = true;
};

export const getIsStopped = (): boolean => isStopped;

/**
 * Whether the shell understands this message: every protocol-1 shell understands the protocol-1 set, and
 * an optional message goes only to a shell that listed its feature in `start.features` (ADR 0070).
 */
const isUnderstood = (type: string): boolean => {
  if (PROTOCOL_1_MESSAGES.has(type)) return true;
  const feature = OPTIONAL_MESSAGES[type] as string | undefined;
  return feature !== undefined && (startInfo?.features.includes(feature) ?? false);
};

/**
 * The one way out of SDK Core. After `stop` nothing more goes out, and a message the shell didn't ask
 * for is dropped. A throwing shell never reaches SDK Core's own state. Returns whether the shell took the
 * message, for the one caller that must undo its own state when it didn't (`survey.show`).
 */
export const sendToShell = (message: TToShell): boolean => {
  if (isStopped || !sendToHost) return false;
  if (!isUnderstood(message.type)) return false;
  try {
    sendToHost(JSON.stringify(message));
    return true;
  } catch {
    // The shell owns its side of the pipe; a throw there must not break SDK Core.
    return false;
  }
};
