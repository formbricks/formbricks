import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { type THarness, createHarness, isUserRequest } from "@/tests/harness";

/*
 * Moved from packages/js-core/src/lib/user/tests/user.test.ts, attribute.test.ts, update.test.ts,
 * update-queue.test.ts and state.test.ts, and driven through the bridge: `setUserId`, `setAttributes`,
 * `setLanguage` and `logout` commands in, `POST /user` requests and saved data out.
 *
 * Not moved: the singleton, getter and `hasPendingWork`/`waitForPendingWork` cases test the queue's
 * internals; their behaviour shows below as coalesced and ordered `/user` calls. That `on()` handlers
 * survive logout is the web shell's (ENG-7732).
 */

afterEach(() => {
  vi.useRealTimers();
});

const SEGMENT = { id: "segment-1", hasFilters: false };

/** Set up and anonymous; `/user` answers with the user it was asked about, in segment-1. */
const setUp = async (surveys = [makeSurvey({ segment: SEGMENT })]): Promise<THarness> => {
  const harness = await createHarness();
  harness.serve({ workspace: makeWorkspaceState({ surveys }) });
  harness.route(isUserRequest, (request) => {
    const { userId } = JSON.parse(request.body ?? "{}") as { userId: string };
    return {
      status: 200,
      body: userBody(
        makeUserState({ userId, contactId: `contact-of-${userId}`, segments: [SEGMENT.id] }, inMinutes(30))
      ),
    };
  });
  harness.start();
  await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
  return harness;
};

const userCalls = (harness: THarness) =>
  harness
    .requests(isUserRequest)
    .map((request) => JSON.parse(request.body ?? "{}") as Record<string, unknown>);

describe("setUserId", () => {
  test("identifies the user with the server, saves its state and answers once that's done", async () => {
    const harness = await setUp();

    const id = harness.command("setUserId", { userId: "user-1" });
    await harness.advance(499);
    expect(harness.requests(isUserRequest)).toEqual([]);
    expect(harness.resultOf(id)).toBeUndefined();
    await harness.advance(1);
    expect(harness.requests(isUserRequest)[0]).toMatchObject({
      method: "POST",
      url: `${APP_URL}/api/v2/client/${WORKSPACE_ID}/user`,
    });
    await harness.settle();

    expect(harness.resultOf(id)).toMatchObject({ ok: true });
    expect(userCalls(harness)).toEqual([{ userId: "user-1", attributes: {} }]);
    expect(harness.lastSaved()).toMatchObject({
      user: { data: { userId: "user-1", contactId: "contact-of-user-1", segments: ["segment-1"] } },
    });
    expect(harness.logs("debug")).toContain("User successfully identified: user-1");
  });

  test("the same userId again is a no-op", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });

    expect(await harness.run("setUserId", { userId: "user-1" })).toMatchObject({ ok: true });

    expect(userCalls(harness)).toHaveLength(1);
    expect(harness.logs("debug")).toContain("UserId is already set to the same value, skipping");
  });

  test("a different userId tears the previous user down first", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    await harness.run("track", { code: "checkout" });
    const shownTo1 = harness.showIdOf("survey-1");

    await harness.run("setUserId", { userId: "user-2" });

    expect(harness.logs("debug")).toContain("Different userId is being set, cleaning up previous user state");
    expect(harness.messages("survey.close")).toEqual([{ type: "survey.close", id: shownTo1 }]);
    expect(userCalls(harness).map((call) => call.userId)).toEqual(["user-1", "user-2"]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-2" } } });
  });

  test("a /user call for the previous user that answers after the switch is not written back", async () => {
    const harness = await setUp();
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(0.5))),
    }));
    await harness.run("setUserId", { userId: "user-1" });
    // The 60 s check's sync for user-1 goes out and waits for its answer.
    harness.route(isUserRequest, () => "hang");
    await harness.advance(60_000);
    const user1Sync = harness.requests(isUserRequest).at(-1);
    expect(user1Sync && JSON.parse(user1Sync.body ?? "{}")).toMatchObject({ userId: "user-1" });

    harness.route(isUserRequest, (request) => {
      const { userId } = JSON.parse(request.body ?? "{}") as { userId: string };
      return { status: 200, body: userBody(makeUserState({ userId }, inMinutes(30))) };
    });
    harness.command("setUserId", { userId: "user-2" });
    await harness.advance(0);
    const display = { surveyId: "survey-1", createdAt: new Date().toISOString() };
    harness.respond(user1Sync?.id ?? "", {
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", displays: [display] }, inMinutes(30))),
    });
    await harness.advance(1_000);
    await harness.settle();

    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-2", displays: [] } } });
  });

  test("a userId over 255 characters is refused before anything changes", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });

    // The old JS Core answered this call with success too; only the log says why.
    expect(await harness.run("setUserId", { userId: "a".repeat(256) })).toMatchObject({ ok: true });

    expect(harness.logs("error")).toContain("UserId exceeds maximum length of 255 characters");
    expect(userCalls(harness)).toHaveLength(1);
    expect(harness.messages("survey.close")).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-1" } } });
  });

  test("a failed identification is logged, and the next action still works", async () => {
    const harness = await setUp();
    harness.route(isUserRequest, () => ({ status: 500, body: JSON.stringify({ message: "boom" }) }));

    await harness.run("setUserId", { userId: "user-1" });

    expect(harness.logs("error")).toContain("Failed to send updates: network_error (status 500)");
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
  });
});

describe("Identify write reconciliation (ENG-3728)", () => {
  test("surfaces a conflict and sends only the caller's reconciled values on the next call", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    harness.route(isUserRequest, () => ({ status: 409, body: JSON.stringify({ message: "Conflict" }) }));
    const first = harness.command("setAttributes", { attributes: { plan: "pro" } });
    const second = harness.command("setAttributes", { attributes: { team: "old" } });

    await harness.advance(1_000);
    expect(harness.resultOf(first)).toMatchObject({ error: { code: "network_error", status: 409 } });
    expect(harness.resultOf(second)).toMatchObject({ error: { code: "network_error", status: 409 } });
    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { plan: "pro", team: "old" } });

    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30))),
    }));
    expect(await harness.run("setAttributes", { attributes: { plan: "max" } })).toMatchObject({ ok: true });
    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { plan: "max" } });
  });

  test.each(["user-1", "x".repeat(256)])(
    "a no-op identity command stays successful during a failed attribute update",
    async (userId) => {
      const harness = await setUp();
      await harness.run("setUserId", { userId: "user-1" });
      harness.route(isUserRequest, () => ({ status: 409, body: "{}" }));

      const update = harness.command("setAttributes", { attributes: { plan: "pro" } });
      const noOp = harness.command("setUserId", { userId });
      await harness.advance(1_000);

      expect(harness.resultOf(noOp)).toMatchObject({ ok: true });
      expect(harness.resultOf(update)).toMatchObject({ error: { status: 409 } });
      expect(userCalls(harness)).toHaveLength(2);
    }
  );

  test("an identity switch cancels the unsent batch instead of sharing the replacement's result", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    harness.route(isUserRequest, () => ({ status: 409, body: "{}" }));

    const update = harness.command("setAttributes", { attributes: { plan: "pro" } });
    await harness.advance(0);
    const replacement = harness.command("setUserId", { userId: "user-2" });
    await harness.advance(1_000);

    expect(harness.resultOf(update)).toMatchObject({
      error: { message: "The user update was cancelled before sending." },
    });
    expect(harness.resultOf(replacement)).toMatchObject({ error: { status: 409 } });
    expect(userCalls(harness).slice(1)).toEqual([{ userId: "user-2", attributes: {} }]);
  });

  test("reports a forbidden attribute update as a terminal refusal", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    harness.route(isUserRequest, () => ({ status: 403, body: "{}" }));

    expect(await harness.run("setAttributes", { attributes: { plan: "pro" } })).toMatchObject({
      error: { code: "forbidden", status: 403 },
    });
    expect(userCalls(harness)).toHaveLength(2);
  });

  test("a later successful batch cannot hide the conflict from a command in the first batch", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    harness.route(isUserRequest, () => "hang");

    const first = harness.command("setAttributes", { attributes: { plan: "pro" } });
    await harness.advance(500);
    const request = harness.requests(isUserRequest).at(-1);
    if (!request) throw new Error("Identify did not send the first batch");

    const later = harness.command("setAttributes", { attributes: { seat: 2 } });
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30))),
    }));
    harness.respond(request.id, { status: 409, body: "{}" });
    await harness.advance(1_000);

    expect(harness.resultOf(first)).toMatchObject({ error: { code: "network_error", status: 409 } });
    expect(harness.resultOf(later)).toMatchObject({ ok: true });
    expect(userCalls(harness).slice(1)).toEqual([
      { userId: "user-1", attributes: { plan: "pro" } },
      { userId: "user-1", attributes: { seat: 2 } },
    ]);
  });

  test.each(["{}", "not JSON"])(
    "a 200 with an invalid response (%s) does not confirm a write",
    async (body) => {
      const harness = await setUp();
      await harness.run("setUserId", { userId: "user-1" });
      harness.route(isUserRequest, () => ({ status: 200, body }));

      expect(await harness.run("setAttributes", { attributes: { plan: "pro" } })).toMatchObject({
        error: { code: "network_error", message: "The user update could not be confirmed." },
      });
      expect(userCalls(harness)).toHaveLength(2);
    }
  );

  test.each([
    ["a conflict", { status: 409, body: "{}" }],
    ["a server error", { status: 503, body: "{}" }],
    ["a timeout", "hang" as const],
  ])("after %s on the sign-in batch, later attributes still go to that user", async (_, failure) => {
    const harness = await setUp();
    harness.route(isUserRequest, () => failure);
    harness.command("setUserId", { userId: "user-1" });
    harness.command("setAttributes", { attributes: { plan: "pro" } });
    await harness.advance(15_000);
    expect(userCalls(harness)).toEqual([{ userId: "user-1", attributes: { plan: "pro" } }]);

    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30))),
    }));
    expect(await harness.run("setAttributes", { attributes: { seat: 2 } })).toMatchObject({ ok: true });

    expect(userCalls(harness).slice(1)).toEqual([{ userId: "user-1", attributes: { seat: 2 } }]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-1" } } });
  });

  test("a timed-out write is neither retried nor replayed on the next user request", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    const requestCount = userCalls(harness).length;
    harness.route(isUserRequest, () => "hang");
    const command = harness.command("setAttributes", { attributes: { plan: "pro" } });

    await harness.advance(15_000);
    expect(harness.resultOf(command)).toMatchObject({ error: { code: "network_error" } });
    expect(userCalls(harness)).toHaveLength(requestCount + 1);

    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30))),
    }));
    await harness.run("setAttributes", { attributes: { seat: 2 } });
    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { seat: 2 } });
  });
});

describe("logout", () => {
  test("resets the user to anonymous, with or without a userId", async () => {
    const harness = await setUp();
    expect(await harness.run("logout")).toMatchObject({ ok: true });
    expect(harness.lastSaved()).toMatchObject({ user: makeUserState() });

    await harness.run("setUserId", { userId: "user-1" });
    expect(await harness.run("logout")).toMatchObject({ ok: true });
    expect(harness.lastSaved()).toMatchObject({ user: makeUserState() });
    expect(harness.logs("debug")).toContain("Logging out and cleaning user state");
  });
});

describe("the Embedded Data bag across identities (ENG-1844)", () => {
  const bagOnNextShow = async (harness: THarness) => {
    await harness.run("track", { code: "checkout" });
    const record = harness.messages("survey.show").at(-1)?.props.hiddenFieldsRecord;
    harness.receive({ type: "survey.closed", id: harness.messages("survey.show").at(-1)?.id });
    await harness.settle();
    return record;
  };

  test("logout clears it: the previous user's context must not leak", async () => {
    const harness = await setUp([makeSurvey()]);
    await harness.run("setEmbeddedData", { data: { hashedEmail: "abc" } });

    await harness.run("logout");

    expect(await bagOnNextShow(harness)).toEqual({});
  });

  test("switching to a different userId clears it", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });
    await harness.run("setEmbeddedData", { data: { hashedEmail: "abc" } });

    await harness.run("setUserId", { userId: "user-2" });

    expect(await bagOnNextShow(harness)).toEqual({});
  });

  test("first-time identification keeps it: context pushed before identifying is legitimate", async () => {
    const harness = await setUp();
    await harness.run("setEmbeddedData", { data: { plan: "pro" } });

    await harness.run("setUserId", { userId: "user-1" });

    expect(await bagOnNextShow(harness)).toEqual({ plan: "pro" });
  });
});

describe("setAttributes and setLanguage", () => {
  test("sends attributes with the user, keeping numbers as numbers", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });

    expect(await harness.run("setAttributes", { attributes: { plan: "pro", seats: 5 } })).toMatchObject({
      ok: true,
    });

    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { plan: "pro", seats: 5 } });
    expect(harness.logs("debug")).toContain("Attributes successfully set: plan, seats");
  });

  test("calls made together go out as one /user call with the attributes merged", async () => {
    const harness = await setUp();

    harness.command("setUserId", { userId: "user-1" });
    harness.command("setAttributes", { attributes: { name: "Ada" } });
    const last = harness.command("setAttributes", { attributes: { email: "ada@example.test" } });
    await harness.advance(1_000);

    expect(harness.resultOf(last)).toMatchObject({ ok: true });
    expect(userCalls(harness)).toEqual([
      { userId: "user-1", attributes: { name: "Ada", email: "ada@example.test" } },
    ]);
  });

  test("without a userId, attributes are refused with an error line and no call", async () => {
    const harness = await setUp();

    await harness.run("setAttributes", { attributes: { name: "Ada" } });

    expect(harness.logs("error")).toContain(
      "Formbricks can't set attributes without a userId! Please set a userId first with the setUserId function"
    );
    expect(userCalls(harness)).toEqual([]);
  });

  test("without a userId, a language stays on the device", async () => {
    const harness = await setUp();

    expect(await harness.run("setLanguage", { language: "de" })).toMatchObject({ ok: true });

    expect(userCalls(harness)).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { language: "de" } } });
    expect(harness.logs("debug")).toContain("Updated language successfully");
  });

  test("with a userId, a language goes to the server as an attribute", async () => {
    const harness = await setUp();
    await harness.run("setUserId", { userId: "user-1" });

    await harness.run("setLanguage", { language: "de" });

    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { language: "de" } });
  });

  test("logs the server's messages at debug and its errors at error", async () => {
    const harness = await setUp();
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30)), {
        messages: ["email already exists"],
        errors: ["invalid attribute key: 1x"],
      }),
    }));

    await harness.run("setUserId", { userId: "user-1" });

    expect(harness.logs("debug")).toContain("User update message: email already exists");
    expect(harness.logs("error")).toContain("User update error: invalid attribute key: 1x");
  });
});

describe("the 60 s user check", () => {
  // ENG-7620 #9: the old JS Core pushed the expiry 30 minutes ahead every minute and never synced.
  test("syncs /user once an identified user's state has expired, taking the server's expiry", async () => {
    const harness = await setUp();
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", segments: [SEGMENT.id] }, inMinutes(5))),
    }));
    await harness.run("setUserId", { userId: "user-1" });

    await harness.advance(4 * 60_000);
    expect(harness.requests(isUserRequest)).toHaveLength(1);

    const fresh = makeUserState({ userId: "user-1", segments: ["segment-2"] }, inMinutes(35));
    harness.route(isUserRequest, () => ({ status: 200, body: userBody(fresh) }));
    await harness.advance(2 * 60_000);

    expect(userCalls(harness)).toEqual([
      { userId: "user-1", attributes: {} },
      { userId: "user-1", attributes: {} },
    ]);
    expect(harness.lastSaved()).toMatchObject({
      user: { expiresAt: fresh.expiresAt, data: { segments: ["segment-2"] } },
    });
  });

  test("when the sync fails after its retries, keeps the state and tries again 30 minutes later", async () => {
    const harness = await setUp();
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", segments: [SEGMENT.id] }, inMinutes(0.5))),
    }));
    await harness.run("setUserId", { userId: "user-1" });
    harness.route(isUserRequest, () => "network");

    await harness.advance(60_000 + 4_000);

    // One sync: the call and its 2 retries.
    expect(harness.requests(isUserRequest)).toHaveLength(1 + 3);
    const { user } = harness.lastSaved() as { user: { expiresAt: string; data: { segments: string[] } } };
    expect(user.data.segments).toEqual([SEGMENT.id]);
    expect(new Date(user.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);

    await harness.advance(29 * 60_000);
    expect(harness.requests(isUserRequest)).toHaveLength(4);
    await harness.advance(2 * 60_000);
    expect(harness.requests(isUserRequest).length).toBeGreaterThan(4);
  });

  test("leaves an anonymous user alone", async () => {
    const harness = await setUp();
    const savedCount = harness.messages("storage.save").length;

    await harness.advance(60_000);

    expect(harness.messages("storage.save")).toHaveLength(savedCount);
  });
});
