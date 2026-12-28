import { describe, expect, test } from "vitest";
import { getInviteRowMenu } from "./invite-row-menu";

const LINK = "https://app.formbricks.com/i/Q8xT2mVb7LpZ4nRc9KdWfA";

describe("getInviteRowMenu", () => {
  test.each(["created", "opened", "started", "expired"] as const)(
    "offers copy, change expiry and revoke on a %s invite",
    (status) => {
      expect(getInviteRowMenu({ status, link: LINK }, { canEdit: true })).toEqual([
        "copyLink",
        "changeExpiry",
        "revoke",
      ]);
    }
  );

  test.each(["completed", "revoked"] as const)("offers only copy on a %s invite", (status) => {
    expect(getInviteRowMenu({ status, link: LINK }, { canEdit: true })).toEqual(["copyLink"]);
  });

  test("offers nothing to a reader, who gets no link", () => {
    expect(getInviteRowMenu({ status: "created", link: null }, { canEdit: false })).toEqual([]);
  });
});
