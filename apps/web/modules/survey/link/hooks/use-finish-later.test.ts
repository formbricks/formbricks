// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  checkLinkSurveyContinuation,
  restartLinkSurvey,
  restartSurveyInvite,
} from "@/modules/survey/link/lib/api-client";
import { useFinishLater } from "./use-finish-later";

vi.mock("@/modules/survey/link/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/link/lib/api-client")>()),
  checkLinkSurveyContinuation: vi.fn(),
  restartLinkSurvey: vi.fn(),
  restartSurveyInvite: vi.fn(),
}));

const onRestarted = vi.fn();
const LINK = {
  distributionId: "link-1",
  requestContinueKey: true,
  hiddenFieldsRecord: { plan: "pro" },
  onRestarted,
};
const INVITE = { ...LINK, requestContinueKey: false, inviteToken: "token" };
const EMPTIED = { id: "response-1", data: {}, ttc: {}, language: null };
const refusal = (status: number) => new V3ApiError({ status, detail: "Refused" });

const open = (props: Parameters<typeof useFinishLater>[0]) => renderHook(() => useFinishLater(props)).result;

beforeEach(() => vi.resetAllMocks());

describe("when the progress counts as saved", () => {
  test.each([true, false])(
    "a link asks the server whether the browser kept the key: %s",
    async (canContinue) => {
      vi.mocked(checkLinkSurveyContinuation).mockResolvedValue({ canContinue });
      const page = open(LINK);
      expect(page.current.isProgressSaved).toBe(false);

      await act(async () => page.current.onResponseCreated?.("response-1"));

      expect(checkLinkSurveyContinuation).toHaveBeenCalledWith({
        distributionId: "link-1",
        responseId: "response-1",
      });
      expect(page.current.isProgressSaved).toBe(canContinue);
    }
  );

  test("a link whose check fails says nothing", async () => {
    vi.mocked(checkLinkSurveyContinuation).mockRejectedValue(refusal(400));
    const page = open(LINK);
    await act(async () => page.current.onResponseCreated?.("response-1"));
    expect(page.current.isProgressSaved).toBe(false);
  });

  test("an invite needs no check, and a continued response is saved at once", async () => {
    const page = open(INVITE);
    expect(page.current.isProgressSaved).toBe(false);
    await act(async () => page.current.onResponseCreated?.("response-1"));

    expect(page.current.isProgressSaved).toBe(true);
    expect(checkLinkSurveyContinuation).not.toHaveBeenCalled();
    expect(open({ ...LINK, continuedResponse: EMPTIED }).current.isProgressSaved).toBe(true);
  });

  test("a link that can't be continued, such as a single-use one, has no line and no Restart", () => {
    expect(open({ ...LINK, requestContinueKey: false }).current).toEqual({});
  });
});

describe("Restart", () => {
  test("a link starts over with its own hidden fields and is not saved until the server says so again", async () => {
    vi.mocked(restartLinkSurvey).mockResolvedValue(undefined);
    const page = open({ ...LINK, continuedResponse: EMPTIED });

    await act(async () => {
      expect(await page.current.onRestart?.()).toEqual({ hiddenFieldsRecord: { plan: "pro" } });
    });

    expect(page.current.isProgressSaved).toBe(false);
    expect(onRestarted).toHaveBeenCalledOnce();
    expect(restartLinkSurvey).toHaveBeenCalledWith({ distributionId: "link-1", responseId: "response-1" });
  });

  test("a link names the response this page created last", async () => {
    vi.mocked(checkLinkSurveyContinuation).mockResolvedValue({ canContinue: true });
    const page = open({ ...LINK, continuedResponse: EMPTIED });
    await act(async () => page.current.onResponseCreated?.("response-2"));
    await act(async () => {
      await page.current.onRestart?.();
    });
    expect(restartLinkSurvey).toHaveBeenCalledWith({ distributionId: "link-1", responseId: "response-2" });
  });

  test("an invite goes on in its emptied response", async () => {
    vi.mocked(restartSurveyInvite).mockResolvedValue({ continuedResponse: EMPTIED });
    const page = open({ ...INVITE, continuedResponse: EMPTIED });

    await act(async () => {
      expect(await page.current.onRestart?.()).toEqual({ continuedResponse: EMPTIED });
    });
    expect(onRestarted).toHaveBeenCalledOnce();

    expect(page.current.isProgressSaved).toBe(true);
  });

  test.each([404, 400])(
    "rejects when the server refuses with %s, and the progress stays saved",
    async (status) => {
      vi.mocked(restartLinkSurvey).mockRejectedValue(refusal(status));
      vi.mocked(restartSurveyInvite).mockRejectedValue(refusal(status));
      for (const props of [LINK, INVITE]) {
        const page = open({ ...props, continuedResponse: EMPTIED });
        await expect(page.current.onRestart?.()).rejects.toBeInstanceOf(Error);
        expect(page.current.isProgressSaved).toBe(true);
      }
      expect(onRestarted).not.toHaveBeenCalled();
    }
  );
});
