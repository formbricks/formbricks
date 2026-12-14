import { vi } from "vitest";
import type { TSdkCore, TStartMessage, TToShell } from "@/bridge/types";
import type { TWorkspaceStateSurvey } from "@/types/config";
import {
  APP_URL,
  type TUserStateJson,
  type TWorkspaceStateJson,
  WORKSPACE_ID,
  environmentBody,
  makeTargetingList,
  surveyBody,
  userBody,
} from "./fixtures";

/**
 * A fake shell. Tests drive SDK Core only as a shell does: JSON into `receive`, JSON out of `host.send`.
 * Each harness loads a fresh copy of SDK Core, so module state never leaks between tests. Timers are
 * faked: tests move the clock with `advance`.
 */

type TMessage<T extends TToShell["type"]> = Extract<TToShell, { type: T }>;
type THttpRequest = TMessage<"http.request">;
export type TCommandResult = TMessage<"command.result">;

/** How the fake shell answers a request: a response, a network error, or nothing (it hangs). */
export type THttpReply =
  | { status: number; body: string; headers?: Record<string, string> }
  | "network"
  | "hang";

interface TRoute {
  matches: (request: THttpRequest) => boolean;
  reply: (request: THttpRequest) => THttpReply;
}

export interface THarness {
  /** Every message SDK Core sent, parsed, in order. */
  sent: TToShell[];
  receive: (message: unknown) => void;
  receiveRaw: (json: string) => void;
  start: (overrides?: Partial<TStartMessage>) => void;
  /** Sends a command and returns its id, without waiting. */
  command: (name: string, args?: unknown) => string;
  /** Sends a command and moves the clock until its answer arrives (at most `maxMs`). */
  run: (name: string, args?: unknown, maxMs?: number) => Promise<TCommandResult>;
  resultOf: (id: string) => TCommandResult | undefined;
  messages: <T extends TToShell["type"]>(type: T) => TMessage<T>[];
  /** From now on, `host.send` throws for every message this matches, as a broken shell would. */
  failSend: (matches: (message: TToShell) => boolean) => void;
  /** Answers matching requests from now on. Later routes win. */
  route: (matches: (request: THttpRequest) => boolean, reply: (request: THttpRequest) => THttpReply) => void;
  /** Answers the environment and user endpoints with these states. */
  serve: (states: { workspace?: TWorkspaceStateJson; user?: TUserStateJson }) => void;
  /**
   * A 6.3+ server: answers the targeting endpoint with the Targeting list of these surveys, and the survey
   * endpoint with each one in full (404 for any other id).
   */
  serveTargeting: (
    options: Parameters<typeof makeTargetingList>[0] & { surveys: TWorkspaceStateSurvey[] }
  ) => void;
  respond: (id: string, reply: THttpReply) => void;
  requests: (match?: (request: THttpRequest) => boolean) => THttpRequest[];
  logs: (level?: string) => string[];
  events: (name: string) => unknown[];
  /** The survey ids SDK Core asked the shell to show, in order. */
  shownSurveyIds: () => string[];
  /** The `survey.show` message id for the last show of `surveyId`. */
  showIdOf: (surveyId: string) => string;
  /** Saved data from the last `storage.save`, parsed. */
  lastSaved: () => Record<string, unknown> | null;
  advance: (ms: number) => Promise<void>;
  settle: () => Promise<void>;
}

/** The URL without its query (`?sdk=&core=`, debug mode's cache parameter). */
const pathOf = (url: string): string => url.split("?")[0];

export const isEnvironmentRequest = (request: THttpRequest): boolean =>
  request.method === "GET" && request.url.includes("/environment");
export const isUserRequest = (request: THttpRequest): boolean =>
  request.method === "POST" && request.url.endsWith("/user");
export const isTargetingRequest = (request: THttpRequest): boolean =>
  request.method === "GET" && request.url.includes("/targeting");
/** The request that fetches one survey when it shows; any survey without `surveyId`. */
export const isSurveyRequest =
  (surveyId?: string) =>
  (request: THttpRequest): boolean =>
    request.method === "GET" &&
    request.url.includes("/surveys/") &&
    (surveyId === undefined || pathOf(request.url).endsWith(`/surveys/${surveyId}`));

const NOT_FOUND: THttpReply = {
  status: 404,
  body: JSON.stringify({ code: "not_found", message: "Not found" }),
};

/** A server before 6.3 has no `/targeting` route, so Next answers with its HTML not-found page. */
const NO_TARGETING_ROUTE: THttpReply = {
  status: 404,
  body: "<!DOCTYPE html><html><body><h1>404</h1><p>This page could not be found.</p></body></html>",
};

export const createHarness = async ({
  build = "mobile",
}: { build?: "mobile" | "web" } = {}): Promise<THarness> => {
  vi.useFakeTimers();
  vi.resetModules();
  const { createSdkCore } = build === "web" ? await import("@/web") : await import("@/mobile");

  const sent: TToShell[] = [];
  // A server older than 6.3 has no targeting endpoint, until a test serves a Targeting list.
  const routes: TRoute[] = [{ matches: isTargetingRequest, reply: () => NO_TARGETING_ROUTE }];
  let sendFails: (message: TToShell) => boolean = () => false;
  let core: TSdkCore | null = null;
  let nextCommandId = 0;

  const receiveRaw = (json: string): void => {
    core?.receive(json);
  };
  const receive = (message: unknown): void => {
    receiveRaw(JSON.stringify(message));
  };

  const answer = (id: string, reply: THttpReply): void => {
    if (reply === "hang") return;
    // A real shell answers later, never from inside `send`.
    void Promise.resolve().then(() => {
      receive(
        reply === "network"
          ? { type: "http.response", id, error: "network" }
          : {
              type: "http.response",
              id,
              status: reply.status,
              headers: reply.headers ?? {},
              body: reply.body,
            }
      );
    });
  };

  core = createSdkCore({
    send: (json: string) => {
      const message = JSON.parse(json) as TToShell;
      if (sendFails(message)) throw new Error(`The shell could not take "${message.type}"`);
      sent.push(message);
      if (message.type === "http.request") {
        const route = [...routes].reverse().find((candidate) => candidate.matches(message));
        if (route) answer(message.id, route.reply(message));
      }
    },
  });

  const messages = <T extends TToShell["type"]>(type: T): TMessage<T>[] =>
    sent.filter((message): message is TMessage<T> => message.type === type);

  const resultOf = (id: string): TCommandResult | undefined =>
    messages("command.result").find((message) => message.id === id);

  const command = (name: string, args?: unknown): string => {
    nextCommandId += 1;
    const id = `command-${nextCommandId.toString()}`;
    receive({ type: "command", id, name, args });
    return id;
  };

  const advance = async (ms: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  const harness: THarness = {
    sent,
    receive,
    receiveRaw,
    start: (overrides = {}) => {
      receive({
        type: "start",
        protocol: 1,
        features: [],
        platform: "ios",
        sdkVersion: "2.4.0",
        saved: null,
        logLevel: "debug",
        debug: false,
        ...overrides,
      });
    },
    command,
    run: async (name, args, maxMs = 15_000) => {
      const id = command(name, args);
      for (let elapsed = 0; elapsed <= maxMs; elapsed += 50) {
        await advance(0);
        const result = resultOf(id);
        if (result) {
          // Whatever the command scheduled for now (a survey with no delay) runs before the test looks.
          // The fake clock runs a zero timeout set during a tick 1 ms later.
          await advance(1);
          return result;
        }
        await advance(50);
      }
      throw new Error(`No answer to "${name}" within ${maxMs.toString()} ms`);
    },
    resultOf,
    messages,
    failSend: (matches) => {
      sendFails = matches;
    },
    route: (matches, reply) => {
      routes.push({ matches, reply });
    },
    serve: ({ workspace, user }) => {
      if (workspace) {
        routes.push({
          matches: isEnvironmentRequest,
          reply: () => ({ status: 200, body: environmentBody(workspace) }),
        });
      }
      if (user) {
        routes.push({ matches: isUserRequest, reply: () => ({ status: 200, body: userBody(user) }) });
      }
    },
    serveTargeting: ({ surveys, ...options }) => {
      const list = makeTargetingList({ surveys, ...options });
      routes.push(
        {
          matches: isTargetingRequest,
          reply: () => ({ status: 200, body: environmentBody(list) }),
        },
        {
          matches: isSurveyRequest(),
          reply: (request) => {
            const survey = surveys.find(({ id }) => pathOf(request.url).endsWith(`/surveys/${id}`));
            return survey ? { status: 200, body: surveyBody(survey) } : NOT_FOUND;
          },
        }
      );
    },
    respond: answer,
    requests: (match = () => true) => messages("http.request").filter(match),
    logs: (level) =>
      messages("log")
        .filter((message) => level === undefined || message.level === level)
        .map((message) => message.message),
    events: (name) =>
      messages("event")
        .filter((message) => message.name === name)
        .map((message) => message.payload),
    shownSurveyIds: () =>
      messages("survey.show").map((message) => (message.props.survey as { id: string }).id),
    showIdOf: (surveyId) => {
      const show = messages("survey.show")
        .filter((message) => (message.props.survey as { id: string }).id === surveyId)
        .at(-1);
      if (!show) throw new Error(`Survey "${surveyId}" was never shown`);
      return show.id;
    },
    lastSaved: () => {
      const last = messages("storage.save").at(-1);
      return last ? (JSON.parse(last.value) as Record<string, unknown>) : null;
    },
    advance,
    settle: () => advance(0),
  };

  return harness;
};

/** The usual start: a set-up SDK Core with this workspace and user, from a fresh install. */
export const createSetUpHarness = async ({
  workspace,
  user,
  setupArgs = {},
  start = {},
  build,
}: {
  workspace: TWorkspaceStateJson;
  user?: TUserStateJson;
  setupArgs?: Record<string, unknown>;
  start?: Partial<TStartMessage>;
  build?: "mobile" | "web";
}): Promise<THarness> => {
  const harness = await createHarness({ build });
  harness.serve({ workspace, user });
  harness.start(start);
  const result = await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL, ...setupArgs });
  if (!("ok" in result)) throw new Error(`setup failed: ${JSON.stringify(result)}`);
  return harness;
};
