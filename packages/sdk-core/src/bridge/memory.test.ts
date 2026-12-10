import { afterEach, describe, expect, test, vi } from "vitest";
import { inMinutes, makeSurvey, makeUserState, makeWorkspaceState, userBody } from "@/tests/fixtures";
import { type THarness, createSetUpHarness, isUserRequest } from "@/tests/harness";

/*
 * Feature `memory`: SDK Core keeps the Embedded Data bag in memory only. A shell that restarts SDK Core (a
 * new engine, a remounted widget) keeps the last `memory.save` in memory and hands it to the next copy as
 * `start.memory`, so the bag's rules (merge, removal, cleared on logout and on a user switch) live here only.
 */

afterEach(() => {
  vi.useRealTimers();
});

const workspace = makeWorkspaceState({ surveys: [makeSurvey({ id: "survey-1" })] });

const setUp = (memory?: string): Promise<THarness> =>
  createSetUpHarness({
    workspace,
    start: { features: ["memory"], ...(memory === undefined ? {} : { memory }) },
  });

const lastMemory = (harness: THarness): string | undefined => harness.messages("memory.save").at(-1)?.value;

describe("memory", () => {
  test("a restarted copy gets the bag back, as the copy before it left it", async () => {
    const first = await setUp();
    await first.run("setEmbeddedData", { data: { plan: "pro", seats: 25, page: "home" } });
    await first.run("setEmbeddedData", { data: { seats: null } });
    await first.run("clearEmbeddedData", { key: "page" });

    const restarted = await setUp(lastMemory(first));
    await restarted.run("track", { code: "checkout" });

    expect(restarted.messages("survey.show")[0].props.hiddenFieldsRecord).toEqual({ plan: "pro" });
  });

  test("a logout hands over an empty bag", async () => {
    const harness = await setUp();
    await harness.run("setEmbeddedData", { data: { hashedId: "abc" } });

    await harness.run("logout");

    expect(JSON.parse(lastMemory(harness) ?? "")).toEqual({ embeddedData: {} });
  });

  test("a switch to another user hands over an empty bag", async () => {
    const harness = await setUp();
    harness.route(isUserRequest, (request) => {
      const { userId } = JSON.parse(request.body ?? "{}") as { userId: string };
      return { status: 200, body: userBody(makeUserState({ userId }, inMinutes(30))) };
    });
    await harness.run("setUserId", { userId: "user-1" });
    await harness.run("setEmbeddedData", { data: { hashedId: "abc" } });

    await harness.run("setUserId", { userId: "user-2" });

    expect(JSON.parse(lastMemory(harness) ?? "")).toEqual({ embeddedData: {} });
  });

  test("sends nothing when the bag didn't change, and nothing back for what it was handed", async () => {
    const harness = await setUp(JSON.stringify({ embeddedData: { plan: "pro" } }));

    await harness.run("setEmbeddedData", { data: { plan: "pro" } });
    await harness.run("clearEmbeddedData", { key: "never-set" });

    expect(harness.messages("memory.save")).toEqual([]);
  });

  test("a value it can't read is dropped, not thrown", async () => {
    const harness = await setUp("not json");
    await harness.run("setEmbeddedData", { data: { plan: "pro" } });

    expect(JSON.parse(lastMemory(harness) ?? "")).toEqual({ embeddedData: { plan: "pro" } });
  });
});
