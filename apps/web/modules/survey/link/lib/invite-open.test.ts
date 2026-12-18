import { describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { openSurveyInviteWithRetry } from "./invite-open";

const apiError = (status: number) => new V3ApiError({ status, detail: `problem ${status}` });
const noWait = () => Promise.resolve();

describe("openSurveyInviteWithRetry", () => {
  test("hands back what the open call answered", async () => {
    const open = vi.fn().mockResolvedValue("opened");

    await expect(openSurveyInviteWithRetry(open, noWait)).resolves.toEqual({
      kind: "opened",
      value: "opened",
    });
    expect(open).toHaveBeenCalledTimes(1);
  });

  test("a 404 means the link stopped being answerable: gone, not retried", async () => {
    const open = vi.fn().mockRejectedValue(apiError(404));

    await expect(openSurveyInviteWithRetry(open, noWait)).resolves.toEqual({ kind: "gone" });
    expect(open).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["a network error", apiError(0)],
    ["a 5xx", apiError(503)],
  ])("%s is retried once, and a retry that works opens the invite", async (_name, error) => {
    const open = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce("opened");
    const wait = vi.fn(noWait);

    await expect(openSurveyInviteWithRetry(open, wait)).resolves.toEqual({ kind: "opened", value: "opened" });
    expect(open).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  test("a second failure is a failure the page shows", async () => {
    const second = apiError(500);
    const open = vi.fn().mockRejectedValueOnce(apiError(0)).mockRejectedValueOnce(second);

    await expect(openSurveyInviteWithRetry(open, noWait)).resolves.toEqual({ kind: "failed", error: second });
    expect(open).toHaveBeenCalledTimes(2);
  });

  test("another 4xx is the server's answer: shown at once, not retried", async () => {
    const error = apiError(400);
    const open = vi.fn().mockRejectedValue(error);

    await expect(openSurveyInviteWithRetry(open, noWait)).resolves.toEqual({ kind: "failed", error });
    expect(open).toHaveBeenCalledTimes(1);
  });
});
