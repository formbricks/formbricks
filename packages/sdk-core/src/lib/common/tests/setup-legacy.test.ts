import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { type THarness, createHarness, isEnvironmentRequest, isUserRequest } from "@/tests/harness";

/*
 * Saved data from before the workspace rename (`setup-legacy.ts`), driven through the bridge. Moved
 * from packages/js-core/src/lib/common/tests/setup.test.ts like the rest of `setup.test.ts`.
 */

afterEach(() => {
  vi.useRealTimers();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const EPOCH = new Date(0).toISOString();

const startWith = async (saved: string | null, start: Record<string, unknown> = {}): Promise<THarness> => {
  const harness = await createHarness();
  harness.serve({ workspace: makeWorkspaceState() });
  harness.start({ saved, ...start });
  return harness;
};

/** Saved data from before the workspace rename, as the old JS Core could still find it. */
const legacySaved = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ appUrl: APP_URL, environmentId: WORKSPACE_ID, ...extra });

/** Parsed `storage.save` values, in order. */
const savedValues = (harness: THarness): Record<string, unknown>[] =>
  harness.messages("storage.save").map((message) => JSON.parse(message.value) as Record<string, unknown>);

describe("saved data from before the workspace rename", () => {
  const DEFAULT_USER = makeUserState();
  const LEGACY_USER_DATA = {
    userId: "user-1",
    contactId: "contact-1",
    segments: ["segment-1"],
    displays: [],
    responses: [],
    lastDisplayAt: null,
  };

  test("a user-less config is migrated with the default user, then reset and synced", async () => {
    const harness = await startWith(legacySaved());

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({ workspaceId: WORKSPACE_ID, user: DEFAULT_USER });
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
  });

  test("a user without data is replaced by the default user", async () => {
    const harness = await startWith(legacySaved({ user: {} }));

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({ workspaceId: WORKSPACE_ID, user: DEFAULT_USER });
  });

  test("a user with data but no expiresAt keeps its data", async () => {
    const data = { ...DEFAULT_USER.data };
    const harness = await startWith(legacySaved({ user: { data } }));

    await harness.run("setup", SETUP);

    expect(savedValues(harness)[0]).toMatchObject({ user: { expiresAt: null, data } });
  });

  test("an identified user is kept and re-identified, not turned anonymous", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState(),
      user: makeUserState(LEGACY_USER_DATA, inMinutes(30)),
    });
    harness.start({ saved: legacySaved({ user: { expiresAt: null, data: LEGACY_USER_DATA } }) });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      user: { expiresAt: null, data: LEGACY_USER_DATA },
    });
    // ENG-7620 #13: through the update queue, which always sends the (empty) attributes.
    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-1",
      attributes: {},
    });
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-1" } } });
  });

  // The migrated config belongs to WORKSPACE_ID on APP_URL. Either mismatch means a different
  // integration, whose user must not be carried across.
  test.each([
    ["workspace", { workspaceId: "workspace-999", appUrl: APP_URL }],
    ["app URL", { workspaceId: WORKSPACE_ID, appUrl: "https://other.formbricks.test" }],
  ])("does not carry a migrated user into a different %s", async (_label, args) => {
    const harness = await startWith(legacySaved({ user: { expiresAt: null, data: LEGACY_USER_DATA } }));

    expect(await harness.run("setup", args)).toMatchObject({ ok: true });

    expect(harness.requests(isUserRequest)).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: null } } });
  });

  test("keeps the migrated user, expired, when identifying it fails", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => "network");
    harness.start({ saved: legacySaved({ user: { expiresAt: null, data: LEGACY_USER_DATA } }) });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    // The migration is one-shot, so a failed sync must not save the anonymous default; kept expired, so
    // the next start retries the sync.
    expect(harness.lastSaved()).toMatchObject({ user: { expiresAt: EPOCH, data: LEGACY_USER_DATA } });
  });

  test("repairs a user whose data holds the wrong types", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => "network");
    harness.start({
      saved: legacySaved({
        user: { data: { userId: "user-1", displays: null, responses: [], segments: [] } },
      }),
    });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({ user: { data: { displays: [] } } });
  });

  test("re-syncs a migrated user whose data had to be completed", async () => {
    // `segments` is missing. Completed to [] and trusted, it would show an identified user no surveys.
    const harness = await createHarness();
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", segments: ["segment-1"] }, inMinutes(30))),
    }));
    harness.start({
      saved: legacySaved({
        environment: { expiresAt: inMinutes(60), data: { surveys: [], settings: {} } },
        // Not expired on its own: only the repair marks it for a re-sync.
        user: {
          expiresAt: inMinutes(60),
          data: { userId: "user-1", contactId: "contact-1", displays: [], responses: [] },
        },
      }),
    });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    // ENG-7620 #13: through the update queue, which always sends the (empty) attributes.
    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-1",
      attributes: {},
    });
    expect(harness.lastSaved()).toMatchObject({ user: { data: { segments: ["segment-1"] } } });
  });

  test("completes a user whose data is present but empty, expired so setup re-syncs", async () => {
    const harness = await startWith(legacySaved({ user: { data: {} } }));

    await harness.run("setup", SETUP);

    expect(savedValues(harness)[0]).toMatchObject({ user: { expiresAt: EPOCH, data: DEFAULT_USER.data } });
  });
});
