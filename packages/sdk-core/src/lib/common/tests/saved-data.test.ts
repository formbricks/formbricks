import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSavedData,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";
import { type THarness, createHarness } from "@/tests/harness";

/*
 * The storage shape (spec section 4, ENG-7625 #7). Saved data only gains fields: SDK Core keeps every
 * field it doesn't know when it saves, so a bundled older copy never deletes what a downloaded newer one
 * wrote. And `formbricks-js` data the old JS Core wrote loads in SDK Core, which saves it back in a shape
 * the old JS Core still reads.
 */

afterEach(() => {
  vi.useRealTimers();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };

const startWith = async (saved: string): Promise<THarness> => {
  const harness = await createHarness();
  harness.serve({
    workspace: makeWorkspaceState(),
    user: makeUserState({ userId: "user-1", segments: ["segment-server"] }, inMinutes(30)),
  });
  harness.start({ saved });
  return harness;
};

/** Saved data as a newer SDK Core might write it: one unknown field on every level SDK Core keeps. */
const savedByNewerCopy = (userId: string | null = "user-1"): string => {
  const saved = JSON.parse(
    makeSavedData({
      workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }),
      user: makeUserState({ userId, language: "de" }, inMinutes(-1)),
    })
  ) as {
    workspace: Record<string, unknown>;
    user: { data: Record<string, unknown> } & Record<string, unknown>;
    status: Record<string, unknown>;
  } & Record<string, unknown>;
  saved.newerTopLevel = { kept: true };
  saved.workspace.newerWorkspaceField = 1;
  saved.user.newerUserField = "a";
  saved.user.data.newerUserDataField = ["b"];
  saved.status.newerStatusField = null;
  return JSON.stringify(saved);
};

describe("saved data only gains fields", () => {
  test("unknown fields survive a save that replaces the workspace and user", async () => {
    const harness = await startWith(savedByNewerCopy());

    // Both parts expired, so setup replaces them with what the server sent.
    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.lastSaved()).toMatchObject({
      newerTopLevel: { kept: true },
      workspace: { newerWorkspaceField: 1 },
      user: {
        newerUserField: "a",
        data: { userId: "user-1", segments: ["segment-server"], newerUserDataField: ["b"] },
      },
      status: { value: "success", newerStatusField: null },
    });
  });

  test("the user's unknown fields stay with that user only: logout drops them, the rest stays", async () => {
    const harness = await startWith(savedByNewerCopy());
    await harness.run("setup", SETUP);

    await harness.run("logout");

    const saved = harness.lastSaved() as {
      user: { data: Record<string, unknown> } & Record<string, unknown>;
    };
    expect(saved).toMatchObject({
      newerTopLevel: { kept: true },
      workspace: { newerWorkspaceField: 1 },
      user: { data: { userId: null } },
    });
    expect(saved.user).not.toHaveProperty("newerUserField");
    expect(saved.user.data).not.toHaveProperty("newerUserDataField");
  });

  test("an anonymous user keeps its unknown fields until logout, which drops them too", async () => {
    const harness = await startWith(savedByNewerCopy(null));
    await harness.run("setup", SETUP);
    expect(harness.lastSaved()).toMatchObject({
      user: { newerUserField: "a", data: { userId: null, newerUserDataField: ["b"] } },
    });

    await harness.run("logout");

    const saved = harness.lastSaved() as {
      user: { data: Record<string, unknown> } & Record<string, unknown>;
    };
    expect(saved).toMatchObject({ newerTopLevel: { kept: true }, user: { data: { userId: null } } });
    expect(saved.user).not.toHaveProperty("newerUserField");
    expect(saved.user.data).not.toHaveProperty("newerUserDataField");
  });

  test("a switch to another user drops the previous user's unknown fields too", async () => {
    const harness = await startWith(savedByNewerCopy());
    await harness.run("setup", SETUP);

    await harness.run("setUserId", { userId: "user-2" });

    const saved = harness.lastSaved() as {
      user: { data: Record<string, unknown> } & Record<string, unknown>;
    };
    expect(saved).toMatchObject({ newerTopLevel: { kept: true } });
    expect(saved.user).not.toHaveProperty("newerUserField");
    expect(saved.user.data).not.toHaveProperty("newerUserDataField");
  });

  test("a field SDK Core knows is not brought back once SDK Core drops it", async () => {
    const harness = await startWith(savedByNewerCopy());
    await harness.run("setup", SETUP);

    // Logout saves the default user, which has no language.
    await harness.run("logout");

    const saved = harness.lastSaved() as { user: { data: Record<string, unknown> } };
    expect(saved.user.data).not.toHaveProperty("language");
  });

  test("a reset throws unknown fields away with the rest", async () => {
    const harness = await startWith(savedByNewerCopy());

    await harness.run("setup", { ...SETUP, workspaceId: "workspace-2" });

    expect(harness.messages("storage.remove")).toHaveLength(1);
    expect(harness.lastSaved()).not.toHaveProperty("newerTopLevel");
  });
});

/**
 * `formbricks-js` data as the old JS Core wrote it: its own test mock
 * (`packages/js-core/src/lib/common/tests/__mocks__/config.mock.ts`), unchanged.
 */
const OLD_JS_CORE_WORKSPACE_ID = "f5kptre0saxmltl7ram364qt";
const OLD_JS_CORE_APP_URL = "https://myapp.example";
const OLD_JS_CORE_SURVEY_ID = "lz5m554yqh1i3moa3y230wei";
const OLD_JS_CORE_SAVED = {
  workspaceId: OLD_JS_CORE_WORKSPACE_ID,
  appUrl: OLD_JS_CORE_APP_URL,
  workspace: {
    expiresAt: "2999-12-31T23:59:59Z",
    data: {
      surveys: [
        {
          id: OLD_JS_CORE_SURVEY_ID,
          name: "Onboarding Survey",
          welcomeCard: null,
          questions: [],
          variables: [],
          type: "app",
          showLanguageSwitch: true,
          endings: [],
          autoClose: 5,
          status: "inProgress",
          recontactDays: 7,
          displayLimit: 1,
          displayOption: "displayMultiple",
          hiddenFields: [],
          delay: 5,
          workspaceOverwrites: {},
          languages: [
            {
              surveyId: OLD_JS_CORE_SURVEY_ID,
              default: true,
              enabled: true,
              languageId: "n4ts6u7wy5lbn4q3jovikqot",
              language: {
                id: "n4ts6u7wy5lbn4q3jovikqot",
                code: "en",
                alias: "en",
                createdAt: "2025-01-01T10:00:00Z",
                updatedAt: "2025-01-01T10:00:00Z",
                workspaceId: OLD_JS_CORE_WORKSPACE_ID,
              },
            },
          ],
          triggers: [
            {
              actionClass: {
                id: "wypzu5qw7adgy66vq8s77tso",
                key: "onboardingTrigger",
                type: "code",
                name: "Manual Trigger",
                createdAt: "2025-01-01T10:00:00Z",
                updatedAt: "2025-01-01T10:00:00Z",
                workspaceId: OLD_JS_CORE_WORKSPACE_ID,
                description: "Manual Trigger",
                noCodeConfig: {},
              },
            },
          ],
          displayPercentage: 100,
          styling: { overwriteThemeStyling: false, brandColor: { light: "#2B6CB0" } },
        },
      ],
      actionClasses: [
        {
          id: "wypzu5qw7adgy66vq8s77tso",
          key: "onboardingTrigger",
          type: "code",
          name: "Manual Trigger",
          noCodeConfig: {},
        },
      ],
      settings: {
        recontactDays: 14,
        clickOutsideClose: true,
        overlay: "none",
        placement: "bottomRight",
        inAppSurveyBranding: true,
        styling: { allowStyleOverwrite: true, brandColor: { light: "#319795" } },
      },
    },
  },
  user: {
    expiresAt: null,
    data: {
      userId: "user_abc",
      segments: ["beta-testers"],
      displays: [{ surveyId: OLD_JS_CORE_SURVEY_ID, createdAt: "2025-01-01T10:00:00Z" }],
      responses: [OLD_JS_CORE_SURVEY_ID],
      lastDisplayAt: "2025-01-02T15:00:00Z",
      language: "en",
    },
  },
  filteredSurveys: [],
  attributes: { plan: "premium", region: "US" },
  status: { value: "success", expiresAt: null },
};

/** Every path to a value in `value`, e.g. `user.data.displays.0.surveyId`. */
const paths = (value: unknown, prefix = ""): string[] => {
  if (typeof value !== "object" || value === null) return [prefix];
  const entries = Object.entries(value);
  if (entries.length === 0) return [prefix];
  return entries.flatMap(([key, child]) => paths(child, prefix ? `${prefix}.${key}` : key));
};

describe("formbricks-js data the old JS Core wrote", () => {
  test("loads in SDK Core: setup uses it as it is, with no request", async () => {
    const harness = await createHarness({ build: "web" });
    harness.start({ platform: "web-shell", saved: JSON.stringify(OLD_JS_CORE_SAVED) });

    expect(
      await harness.run("setup", { workspaceId: OLD_JS_CORE_WORKSPACE_ID, appUrl: OLD_JS_CORE_APP_URL })
    ).toMatchObject({ ok: true });

    expect(harness.requests()).toEqual([]);
    expect(harness.messages("storage.remove")).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: OLD_JS_CORE_SAVED.user });
  });

  test("SDK Core's save keeps every field the old JS Core reads", async () => {
    const harness = await createHarness({ build: "web" });
    harness.start({ platform: "web-shell", saved: JSON.stringify(OLD_JS_CORE_SAVED) });
    await harness.run("setup", { workspaceId: OLD_JS_CORE_WORKSPACE_ID, appUrl: OLD_JS_CORE_APP_URL });

    const saved = harness.lastSaved();

    expect(paths(saved)).toEqual(expect.arrayContaining(paths(OLD_JS_CORE_SAVED)));
    expect(saved).toEqual(OLD_JS_CORE_SAVED);
  });
});
