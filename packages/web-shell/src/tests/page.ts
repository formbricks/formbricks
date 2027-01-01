import { vi } from "vitest";
import type { TFormbricksEventPayloads } from "@formbricks/sdk-core/web";
import type { TFormbricks } from "@/shell";
import type { TSurveyRenderer } from "@/types/global";
import { APP_URL, type TUserState, type TWorkspaceState, WORKSPACE_ID, createFakeServer } from "./fixtures";

/**
 * A fresh page (jsdom) with a fresh web shell and the real SDK Core web build inside, talking to a fake
 * Formbricks server through `fetch`. Tests drive it only through `window.formbricks`' methods.
 */

export type TEventHandler<E extends keyof TFormbricksEventPayloads> = (
  payload: TFormbricksEventPayloads[E]
) => void;
export type TFakeRenderer = ReturnType<typeof createFakeRenderer>;

/** Stands in for `/js/surveys.umd.cjs` once loaded: it mounts the container like the real one. */
export const createFakeRenderer = () => ({
  renderSurvey: vi.fn<TSurveyRenderer["renderSurvey"]>(() => {
    const container = document.createElement("div");
    container.id = "formbricks-modal-container";
    document.body.appendChild(container);
  }),
  setNonce: vi.fn<NonNullable<TSurveyRenderer["setNonce"]>>(),
  setAppearance: vi.fn<NonNullable<TSurveyRenderer["setAppearance"]>>(),
  removeCustomCss: vi.fn<NonNullable<TSurveyRenderer["removeCustomCss"]>>(),
});

/** The props and callbacks of the last `renderSurvey` call. */
export const lastRender = (renderer: TFakeRenderer) => {
  const props = renderer.renderSurvey.mock.calls.at(-1)?.[0];
  if (!props) throw new Error("renderSurvey was never called");
  return props as Record<string, unknown> & {
    survey: { id: string };
    onDisplayCreated: () => void;
    onResponseCreated: (responseId?: string) => void;
    onFinished: (responseId?: string) => void;
    onResponseSaved: (save: {
      responseId: string;
      continueKey?: string;
      finished: boolean;
    }) => Promise<boolean>;
    onClosing: () => void;
    onRestart?: () => Promise<{ hiddenFieldsRecord?: Record<string, unknown> }>;
    onClose: () => void;
  };
};

// Each test's shell patches `history` and adds listeners to the window, the document and the body; a fresh
// page must drop them, or an earlier shell still answers this test's navigations, clicks and scrolls.
// oxlint-disable-next-line typescript/unbound-method -- restored as they were, never called unbound
const { pushState, replaceState } = window.history;
const addedListeners: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
const trackListeners = (target: EventTarget): void => {
  const originalAddEventListener = target.addEventListener.bind(target);
  target.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ): void => {
    // A null listener does nothing in the DOM either.
    if (!listener) return;
    addedListeners.push([target, type, listener]);
    originalAddEventListener(type, listener, options);
  };
};
trackListeners(window);
trackListeners(document);
trackListeners(document.body);

export const resetPage = (): void => {
  for (const [target, type, listener] of addedListeners.splice(0)) target.removeEventListener(type, listener);
  window.history.pushState = pushState;
  window.history.replaceState = replaceState;
  vi.resetModules();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  for (const cookie of document.cookie.split("; "))
    document.cookie = `${cookie.split("=")[0]}=; Max-Age=0; Path=/`;
  document.head.replaceChildren();
  document.body.replaceChildren();
  delete window.formbricksSurveys;
  delete window.dataLayer;
  delete window.__formbricksNonce;
  window.history.replaceState(null, "", "/");
};

export const openPage = async ({
  workspace,
  user,
  saved = null,
  hasTargetingList = false,
  continuation,
  restartStatus,
}: {
  workspace: TWorkspaceState;
  user?: TUserState;
  saved?: string | null;
  hasTargetingList?: boolean;
  continuation?: Record<string, unknown>;
  restartStatus?: number;
}) => {
  const server = createFakeServer({ workspace, user, hasTargetingList, continuation, restartStatus });
  vi.stubGlobal("fetch", vi.fn<typeof server.fetch>(server.fetch));
  if (saved !== null) localStorage.setItem("formbricks-js", saved);

  const { createWebShell } = await import("@/shell");
  const { createSdkCore } = await import("@formbricks/sdk-core/web");
  const formbricks: TFormbricks = createWebShell(createSdkCore);

  return {
    formbricks,
    server,
    setup: (config: Record<string, unknown> = {}) =>
      formbricks.setup({ workspaceId: WORKSPACE_ID, appUrl: APP_URL, ...config }),
    saved: (): Record<string, unknown> | null => {
      const value = localStorage.getItem("formbricks-js");
      return value ? (JSON.parse(value) as Record<string, unknown>) : null;
    },
  };
};

/** Lets SDK Core and the shell finish what they started: promise jobs and zero-delay timers. */
export const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
