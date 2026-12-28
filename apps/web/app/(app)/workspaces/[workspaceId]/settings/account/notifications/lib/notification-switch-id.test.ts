import { describe, expect, test } from "vitest";
import type { TUserNotificationSettings } from "@formbricks/types/user";
import { getNotificationSwitchId, isNotificationSwitchChecked } from "./notification-switch-id";

describe("getNotificationSwitchId", () => {
  test("gives every switch on the page its own id", () => {
    const ids = [
      getNotificationSwitchId("alert", "survey-a"),
      getNotificationSwitchId("alert", "survey-b"),
      // A survey and an organization could share an id string; the type keeps their switches apart.
      getNotificationSwitchId("unsubscribedOrganizationIds", "survey-a"),
    ];

    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("isNotificationSwitchChecked", () => {
  const settings: TUserNotificationSettings = {
    alert: { "survey-on": true, "survey-off": false },
    unsubscribedOrganizationIds: ["org-out"],
  };

  test("reads a survey alert as stored", () => {
    expect(isNotificationSwitchChecked(settings, "alert", "survey-on")).toBe(true);
    expect(isNotificationSwitchChecked(settings, "alert", "survey-off")).toBe(false);
  });

  // `undefined` would make the Switch uncontrolled, so it would flip before the write landed.
  test("reads a survey with no stored alert as off, not undefined", () => {
    expect(isNotificationSwitchChecked(settings, "alert", "survey-never-set")).toBe(false);
  });

  test("reads an organization as on unless it is unsubscribed", () => {
    expect(isNotificationSwitchChecked(settings, "unsubscribedOrganizationIds", "org-in")).toBe(true);
    expect(isNotificationSwitchChecked(settings, "unsubscribedOrganizationIds", "org-out")).toBe(false);
  });
});
