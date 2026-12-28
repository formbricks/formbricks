import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import {
  applyNotificationToggle,
  completeNotificationSettings,
  updateNotificationSetting,
} from "./notification-settings";

const db = mockedPrisma(prisma);
const updateUser = vi.hoisted(() => vi.fn());

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: () => Promise.resolve(true) }));
vi.mock("@/lib/user/service", () => ({ updateUser }));
vi.mock("@/lib/survey/visibility/predicate", () => ({
  buildVisibleSurveyWhereAcrossOrganizations: vi.fn(() => ({})),
}));

const membership = (surveyIds: string[]) => ({
  organization: {
    id: "org1",
    name: "Org",
    workspaces: [{ id: "ws1", name: "WS", surveys: surveyIds.map((id) => ({ id, name: id })) }],
  },
});

describe("completeNotificationSettings", () => {
  test("gives every visible survey a value: stored, legacy, or off", () => {
    const stored = {
      alert: { s1: true, s3: false },
      // Settings from before the `alert` key existed kept a per-survey object.
      s2: { responseFinished: true },
      s3: { responseFinished: true },
      unsubscribedOrganizationIds: ["org9"],
    };

    expect(completeNotificationSettings(stored, [membership(["s1", "s2", "s3"])])).toEqual({
      alert: { s1: true, s2: true, s3: false },
      unsubscribedOrganizationIds: ["org9"],
    });
  });

  test("drops alerts for surveys the user no longer sees", () => {
    expect(completeNotificationSettings({ alert: { gone: true } }, [membership(["s1"])]).alert).toEqual({
      s1: false,
    });
  });
});

describe("applyNotificationToggle", () => {
  const settings = { alert: { s1: true, s2: false }, unsubscribedOrganizationIds: ["org1"] };

  test("flips one survey alert and leaves the others alone", () => {
    expect(applyNotificationToggle(settings, { type: "alert", surveyId: "s2", enabled: true })).toEqual({
      alert: { s1: true, s2: true },
      unsubscribedOrganizationIds: ["org1"],
    });
  });

  test("resubscribes and unsubscribes an organization without duplicates", () => {
    expect(
      applyNotificationToggle(settings, {
        type: "organizationEmails",
        organizationId: "org1",
        subscribed: true,
      }).unsubscribedOrganizationIds
    ).toEqual([]);
    expect(
      applyNotificationToggle(settings, {
        type: "organizationEmails",
        organizationId: "org1",
        subscribed: false,
      }).unsubscribedOrganizationIds
    ).toEqual(["org1"]);
    expect(
      applyNotificationToggle(settings, {
        type: "organizationEmails",
        organizationId: "org2",
        subscribed: false,
      }).unsubscribedOrganizationIds
    ).toEqual(["org1", "org2"]);
  });

  test("does not mutate its input", () => {
    const frozen = structuredClone(settings);
    applyNotificationToggle(settings, { type: "alert", surveyId: "s1", enabled: false });
    expect(settings).toEqual(frozen);
  });
});

describe("updateNotificationSetting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation((run) => run(prisma));
    db.survey.findFirst.mockResolvedValue({ name: "Feedback" });
    db.membership.findMany.mockResolvedValue([membership(["s1", "s2"])]);
  });

  test("applies the toggle to the stored, completed settings, and reports what was stored before", async () => {
    db.$queryRaw.mockResolvedValue([{ notificationSettings: { alert: { s1: true } } }]);

    const result = await updateNotificationSetting("u1", { type: "alert", surveyId: "s2", enabled: true });

    const after = { alert: { s1: true, s2: true }, unsubscribedOrganizationIds: [] };
    // `before` is the stored value as it was, not the completed view: the audit log records what changed.
    expect(result).toEqual({ before: { alert: { s1: true } }, after, stored: after });
    expect(updateUser).toHaveBeenCalledWith("u1", { notificationSettings: after }, prisma);
  });

  test("keeps unrelated alerts even when their surveys are temporarily inaccessible", async () => {
    db.$queryRaw.mockResolvedValue([{ notificationSettings: { alert: { s1: true, hidden: true } } }]);
    await updateNotificationSetting("u1", { type: "alert", surveyId: "s1", enabled: false });
    expect(updateUser).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({
        notificationSettings: expect.objectContaining({ alert: { s1: false, hidden: true } }),
      }),
      prisma
    );
  });

  test("an email opt-out neither activates legacy alerts nor loads the full settings list", async () => {
    const before = {
      alert: { s1: false, s2: true },
      s1: { responseFinished: true },
      legacy: { responseFinished: true },
    };
    db.$queryRaw.mockResolvedValue([{ notificationSettings: before }]);
    db.membership.findFirst.mockResolvedValue({ organization: { name: "Org" } });
    const result = await updateNotificationSetting("u1", {
      type: "organizationEmails",
      organizationId: "org1",
      subscribed: false,
      expectedUserId: "u1",
    });
    expect(result?.stored).toEqual({ ...before, unsubscribedOrganizationIds: ["org1"] });
    expect(result?.after).toEqual({ alert: {}, unsubscribedOrganizationIds: ["org1"] });
    expect(db.membership.findMany).not.toHaveBeenCalled();
  });

  test.each([
    { type: "alert", surveyId: "gone", enabled: false },
    { type: "organizationEmails", organizationId: "gone", subscribed: false },
  ] as const)("refuses an inaccessible $type target even when stored", async (toggle) => {
    db.survey.findFirst.mockResolvedValue(null);
    db.membership.findFirst.mockResolvedValue(null);
    db.$queryRaw.mockResolvedValue([
      {
        notificationSettings: { alert: { gone: true }, unsubscribedOrganizationIds: ["gone"] },
      },
    ]);

    await expect(updateNotificationSetting("u1", toggle)).rejects.toThrow(AuthorizationError);
    expect(updateUser).not.toHaveBeenCalled();
  });

  test("returns null and writes nothing for a user that no longer exists", async () => {
    db.$queryRaw.mockResolvedValue([]);

    expect(
      await updateNotificationSetting("u1", { type: "alert", surveyId: "s1", enabled: false })
    ).toBeNull();
    expect(updateUser).not.toHaveBeenCalled();
  });
});
