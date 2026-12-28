import { beforeEach, describe, expect, test, vi } from "vitest";
import { can } from "@/lib/authorization";
import { canEditDistributions } from "./edit-access";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("who sees the controls that change a survey's distributions", () => {
  test("a member whose role writes but who may only read this restricted survey sees none", async () => {
    vi.mocked(can).mockResolvedValue(false);

    expect(await canEditDistributions({ userId: "u1", surveyId: "s1", isReadOnly: false })).toBe(false);
    expect(can).toHaveBeenCalledWith({ type: "user", id: "u1" }, "survey.write", {
      type: "survey",
      id: "s1",
    });
  });

  test("a member who may edit the survey sees them", async () => {
    vi.mocked(can).mockResolvedValue(true);

    expect(await canEditDistributions({ userId: "u1", surveyId: "s1", isReadOnly: false })).toBe(true);
  });

  test("a read-only role sees none, whatever the survey allows", async () => {
    vi.mocked(can).mockResolvedValue(true);

    expect(await canEditDistributions({ userId: "u1", surveyId: "s1", isReadOnly: true })).toBe(false);
  });
});
