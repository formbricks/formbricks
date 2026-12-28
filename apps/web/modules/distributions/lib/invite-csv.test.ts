import { describe, expect, test } from "vitest";
import { buildInviteLinksCsv } from "./invite-csv";

describe("buildInviteLinksCsv", () => {
  test("writes one row per invite under a header, with an empty cell for no expiry", () => {
    expect(
      buildInviteLinksCsv([
        {
          id: "clin1234567890123456789012",
          link: "https://app.formbricks.com/i/Q8xT2mVb7LpZ4nRc9KdWfA",
          expiresAt: "2027-01-31T00:00:00.000Z",
        },
        {
          id: "clin2234567890123456789012",
          link: "https://app.formbricks.com/i/K9vX3mK9vX3m",
          expiresAt: null,
        },
      ])
    ).toBe(
      '"Invite ID","Invite link","Expires at"\r\n' +
        '"clin1234567890123456789012","https://app.formbricks.com/i/Q8xT2mVb7LpZ4nRc9KdWfA","2027-01-31T00:00:00.000Z"\r\n' +
        '"clin2234567890123456789012","https://app.formbricks.com/i/K9vX3mK9vX3m",\r\n'
    );
  });
});
