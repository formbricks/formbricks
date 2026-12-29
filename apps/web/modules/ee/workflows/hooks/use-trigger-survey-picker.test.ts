/**
 * @vitest-environment jsdom
 */
import { useQuery } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { requestUrl } from "@/modules/api/lib/hook-test-utils";
import { createWrapper, newQueryClient } from "./test-utils";
import { useCreateInviteSurvey } from "./use-create-invite-survey";
import {
  useWorkflowSurvey,
  useWorkflowSurveyEndings,
  workflowSurveySearchQueryOptions,
} from "./use-trigger-survey-picker";

const jsonBody = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("the workflow survey pickers' reads", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("searches one page of link surveys by name on the server", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(
      jsonBody({
        data: [{ id: "s1", name: "Delivery feedback", type: "link", visibility: "workspace" }],
        meta: {},
      })
    );

    const { result } = renderHook(
      () =>
        useQuery(workflowSurveySearchQueryOptions({ workspaceId: "ws1", search: "deliv", linkOnly: true })),
      { wrapper: createWrapper(newQueryClient()) }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([
      { id: "s1", name: "Delivery feedback", type: "link", visibility: "workspace" },
    ]);
    const url = new URL(requestUrl(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.pathname).toBe("/api/v3/surveys");
    expect(url.searchParams.get("filter[name][contains]")).toBe("deliv");
    expect(url.searchParams.get("filter[type][in]")).toBe("link");
    expect(url.searchParams.get("limit")).toBe("50");
  });

  test("reads the picked survey by its id, and tells a survey that can't be read apart", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(
      jsonBody({ data: { id: "s1", name: "CSAT", type: "link", visibility: "restricted" } })
    );
    const found = renderHook(() => useWorkflowSurvey("s1"), { wrapper: createWrapper(newQueryClient()) });
    await waitFor(() => expect(found.result.current.survey).not.toBeNull());
    expect(found.result.current.survey).toEqual({
      id: "s1",
      name: "CSAT",
      type: "link",
      visibility: "restricted",
    });

    fetchMock.mockResolvedValue(jsonBody({ title: "Forbidden", status: 403 }, 403));
    const missing = renderHook(() => useWorkflowSurvey("gone"), { wrapper: createWrapper(newQueryClient()) });
    await waitFor(() => expect(missing.result.current.isMissing).toBe(true));
    expect(missing.result.current.survey).toBeNull();
  });

  test("reads nothing while no survey is picked", async () => {
    const fetchMock = vi.mocked(global.fetch);
    const { result } = renderHook(() => useWorkflowSurvey(null), {
      wrapper: createWrapper(newQueryClient()),
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.survey).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useWorkflowSurveyEndings", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  test("is disabled (no fetch) when surveyId is falsy", async () => {
    const fetchMock = vi.mocked(global.fetch);
    const { result } = renderHook(() => useWorkflowSurveyEndings(null), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.endings).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("derives labels for endScreen, redirectToUrl, and fallback endings", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: {
          defaultLanguage: "en",
          endings: [
            { id: "end-1", type: "endScreen", headline: { en: "<p>Thanks!</p>" } },
            // default-language slot missing -> falls back to any other string value
            { id: "end-2", type: "endScreen", headline: { de: "Danke" } },
            { id: "end-3", type: "redirectToUrl", label: " Go home " },
            // unknown type -> falls back to the id
            { id: "end-4", type: "other" },
            // endScreen whose headline has no usable string -> falls back to the id
            { id: "end-5", type: "endScreen", headline: { en: "   " } },
            // missing id -> filtered out entirely
            { type: "endScreen", headline: { en: "no id" } },
          ],
        },
      })
    );

    const { result } = renderHook(() => useWorkflowSurveyEndings("survey_1"), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.endings).toEqual([
      { id: "end-1", label: "Thanks!" },
      { id: "end-2", label: "Danke" },
      { id: "end-3", label: "Go home" },
      { id: "end-4", label: "end-4" },
      { id: "end-5", label: "end-5" },
    ]);
  });

  test("resolves recall tokens in ending headlines against the survey", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: {
          defaultLanguage: "en",
          blocks: [
            { id: "b1", elements: [{ id: "q1", headline: { en: "<p>What is your score?</p>" } }] },
            { id: "b2", elements: [{ id: "q2", headline: { en: "Nested #recall:q1/fallback:there#" } }] },
          ],
          variables: [{ id: "v1", name: "plan" }],
          hiddenFields: { enabled: true, fieldIds: ["userId"] },
          endings: [
            { id: "end-1", type: "endScreen", headline: { en: "Thanks! Score: #recall:q1/fallback:none#" } },
            // target deleted -> fallback text, never the raw cuid
            { id: "end-2", type: "endScreen", headline: { en: "Bye #recall:gone/fallback:friend#" } },
            { id: "end-3", type: "endScreen", headline: { en: "Plan #recall:v1/fallback:free#" } },
            { id: "end-4", type: "endScreen", headline: { en: "User #recall:userId/fallback:anon#" } },
            // recalling an element whose own headline recalls -> inner token blanked, not looped on
            { id: "end-5", type: "endScreen", headline: { en: "Q2: #recall:q2/fallback:x#" } },
            // no recall -> unchanged
            { id: "end-6", type: "endScreen", headline: { en: "Plain thanks" } },
            // an id that names an Object prototype member is an unknown target -> fallback text
            { id: "end-7", type: "endScreen", headline: { en: "Hi #recall:constructor/fallback:you#" } },
          ],
        },
      })
    );

    const { result } = renderHook(() => useWorkflowSurveyEndings("survey_1"), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.endings).toEqual([
      { id: "end-1", label: "Thanks! Score: @What is your score?" },
      { id: "end-2", label: "Bye friend" },
      { id: "end-3", label: "Plan @plan" },
      { id: "end-4", label: "User @userId" },
      { id: "end-5", label: "Q2: @Nested ___" },
      { id: "end-6", label: "Plain thanks" },
      { id: "end-7", label: "Hi you" },
    ]);
  });

  // The three recall sources are separate maps merged into one, so a shared id is resolved by merge
  // order alone. Distinct ids in the fixture above cannot catch a reordering; these collisions can.
  test("resolves a colliding recall id by source precedence: hidden field > element > variable", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: {
          defaultLanguage: "en",
          blocks: [
            {
              id: "b1",
              elements: [
                { id: "shared_qv", headline: { en: "Element headline" } },
                { id: "shared_qh", headline: { en: "Element loses to hidden field" } },
              ],
            },
          ],
          variables: [
            { id: "shared_qv", name: "variable name" },
            { id: "shared_vh", name: "variable loses to hidden field" },
          ],
          hiddenFields: { enabled: true, fieldIds: ["shared_qh", "shared_vh"] },
          endings: [
            { id: "end-1", type: "endScreen", headline: { en: "A #recall:shared_qv/fallback:x#" } },
            { id: "end-2", type: "endScreen", headline: { en: "B #recall:shared_qh/fallback:x#" } },
            { id: "end-3", type: "endScreen", headline: { en: "C #recall:shared_vh/fallback:x#" } },
          ],
        },
      })
    );

    const { result } = renderHook(() => useWorkflowSurveyEndings("survey_1"), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.endings).toEqual([
      // element over variable
      { id: "end-1", label: "A @Element headline" },
      // hidden field (which recalls as its own id) over element
      { id: "end-2", label: "B @shared_qh" },
      // hidden field over variable
      { id: "end-3", label: "C @shared_vh" },
    ]);
  });

  test("falls back to the ending id when a dangling recall leaves the headline empty", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: {
          defaultLanguage: "en",
          endings: [{ id: "end-1", type: "endScreen", headline: { en: "#recall:gone/fallback:#" } }],
        },
      })
    );

    const { result } = renderHook(() => useWorkflowSurveyEndings("survey_1"), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.endings).toEqual([{ id: "end-1", label: "end-1" }]);
  });

  // Errors rather than resolving to []: an empty success is indistinguishable from "every ending
  // was deleted", and callers that prune stored ids against this list would delete a valid
  // selection. Landing in the error branch keeps them on the "leave it alone" path.
  test("errors when endings is not an array", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { endings: "nope" } }));

    const { result } = renderHook(() => useWorkflowSurveyEndings("survey_1"), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.endings).toEqual([]);
    expect(result.current.resolvedSurveyId).toBeNull();
  });

  test("throws a parsed error when the response is not ok", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 404, detail: "Survey not found" }, 404));

    const { result } = renderHook(() => useWorkflowSurveyEndings("survey_1"), {
      wrapper: createWrapper(newQueryClient()),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.endings).toEqual([]);
  });

  test("shares one fetch of the survey with the Create invite panel", async () => {
    const fetchMock = vi.mocked(global.fetch);
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            id: "survey_1",
            type: "link",
            archivedAt: null,
            defaultLanguage: "en",
            embeddedFields: [],
            blocks: [{ elements: [{ id: "q1", headline: { en: "How was it?" } }] }],
            endings: [{ id: "end_1", type: "endScreen", headline: { en: "Thanks" } }],
          },
        })
      )
    );

    const { result } = renderHook(
      () => ({ endings: useWorkflowSurveyEndings("survey_1"), invite: useCreateInviteSurvey("survey_1") }),
      { wrapper: createWrapper(newQueryClient()) }
    );

    await waitFor(() => expect(result.current.invite.survey).not.toBeNull());
    await waitFor(() => expect(result.current.endings.isSuccess).toBe(true));
    expect(result.current.invite.survey).toMatchObject({ id: "survey_1", type: "link", questionIds: ["q1"] });
    expect(result.current.invite.questionLabels.get("q1")).toBe("How was it?");
    // A label lookup is a `Map` read: an id naming an Object prototype member is simply unknown, so the
    // Create invite card falls back to showing the id rather than a function's source text.
    expect(result.current.invite.questionLabels.get("constructor")).toBeUndefined();
    expect(result.current.endings.resolvedSurveyId).toBe("survey_1");
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
