import { beforeEach, describe, expect, test, vi } from "vitest";
import { recordSurveyInviteLinkLookup } from "./metrics";

/** The invite link lookup counter (spec 5.1, "Guessing"): bounded labels, and never in a link's way. */

const { mockAdd } = vi.hoisted(() => ({ mockAdd: vi.fn() }));

vi.mock("@opentelemetry/api", () => ({
  metrics: { getMeter: () => ({ createCounter: () => ({ add: mockAdd }) }) },
}));

beforeEach(() => {
  mockAdd.mockReset();
});

describe("recordSurveyInviteLinkLookup", () => {
  test("counts one lookup labelled only by its outcome and surface", () => {
    recordSurveyInviteLinkLookup("unknown", "invite_page");

    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith(1, { outcome: "unknown", surface: "invite_page" });
  });

  test("a failing metrics exporter never changes what the link does", () => {
    mockAdd.mockImplementation(() => {
      throw new Error("exporter down");
    });

    expect(() => recordSurveyInviteLinkLookup("found", "client_response")).not.toThrow();
  });
});
