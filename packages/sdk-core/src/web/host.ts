import { getIsStopped, getStartInfo } from "@/bridge/host";
import type { TWebToShell } from "@/web/messages";

let sendToHost: ((json: string) => void) | null = null;

export const connectWebHost = (send: (json: string) => void): void => {
  sendToHost = send;
};

/**
 * The web build's way out to the web shell, for its own messages (`web/messages.ts`). Like the shared
 * `sendToShell`: nothing before `start` or after `stop`, and a throwing shell never reaches SDK Core.
 */
export const sendWebMessage = (message: TWebToShell): void => {
  if (!sendToHost || !getStartInfo() || getIsStopped()) return;
  try {
    sendToHost(JSON.stringify(message));
  } catch {
    // The shell owns its side of the pipe.
  }
};
