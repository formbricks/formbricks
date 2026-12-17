import { afterEach, expect, test, vi } from "vitest";
import { sentJsonBody } from "./__fixtures__/sent-json-body";
import { ResponseQueue } from "./response-queue";
import { SurveyState } from "./survey-state";

afterEach(() => vi.unstubAllGlobals());

test("the real response queue sends aligned choice identities on both create and update", async () => {
  const requests: { url: string; method?: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, method: init.method, body: sentJsonBody(init) });
    return Response.json({ data: { id: "response", quotaFull: false } });
  });
  const state = new SurveyState("survey");
  const queue = new ResponseQueue(
    { appUrl: "https://survey.example", workspaceId: "workspace", retryAttempts: 0 },
    state
  );
  await expect(
    queue.sendResponse({
      finished: false,
      data: { colors: ["Blue", "Blue"] },
      choiceIds: { colors: ["blue", "other"] },
    })
  ).resolves.toEqual({ ok: true, data: true });
  await expect(
    queue.sendResponse({
      finished: true,
      data: { colors: ["Written answer"] },
      choiceIds: { colors: ["other"] },
    })
  ).resolves.toEqual({ ok: true, data: true });

  expect(requests).toEqual([
    {
      url: "https://survey.example/api/v2/client/workspace/responses",
      method: "POST",
      body: expect.objectContaining({
        data: { colors: ["Blue", "Blue"] },
        choiceIds: { colors: ["blue", "other"] },
      }),
    },
    {
      url: "https://survey.example/api/v1/client/workspace/responses/response",
      method: "PUT",
      body: expect.objectContaining({
        data: { colors: ["Written answer"] },
        choiceIds: { colors: ["other"] },
      }),
    },
  ]);
});
