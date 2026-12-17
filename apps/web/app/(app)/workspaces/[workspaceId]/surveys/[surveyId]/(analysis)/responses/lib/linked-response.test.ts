import { describe, expect, test, vi } from "vitest";
import type { TResponseWithQuotas } from "@formbricks/types/responses";
import { loadLinkedResponse, withLinkedResponse } from "./linked-response";

const SURVEY_ID = "cm9zr4q7i000108l84gozfggr";
const RESPONSE_ID = "cm9zr4r8j000108l8a1b2c3d4";

const response = (id: string) => ({ id, surveyId: SURVEY_ID }) as unknown as TResponseWithQuotas;

describe("loadLinkedResponse", () => {
  test("is nothing when the page was opened without ?responseId", async () => {
    const loadResponse = vi.fn();

    expect(
      await loadLinkedResponse({ surveyId: SURVEY_ID, responseIdParam: undefined, loadResponse })
    ).toEqual({
      kind: "none",
    });
    expect(loadResponse).not.toHaveBeenCalled();
  });

  test("loads that one response of this survey by its ID, apart from the list and its filters", async () => {
    const loadResponse = vi.fn().mockResolvedValue(response(RESPONSE_ID));

    const linked = await loadLinkedResponse({
      surveyId: SURVEY_ID,
      responseIdParam: RESPONSE_ID,
      loadResponse,
    });

    expect(loadResponse).toHaveBeenCalledWith(SURVEY_ID, RESPONSE_ID);
    expect(linked).toEqual({ kind: "found", response: response(RESPONSE_ID) });
  });

  test("says the response is missing when it was deleted or belongs to another survey", async () => {
    const loadResponse = vi.fn().mockResolvedValue(null);

    expect(
      await loadLinkedResponse({ surveyId: SURVEY_ID, responseIdParam: RESPONSE_ID, loadResponse })
    ).toEqual({ kind: "missing" });
  });

  test("says a value that is no response ID is missing, without looking it up", async () => {
    const loadResponse = vi.fn();

    expect(
      await loadLinkedResponse({ surveyId: SURVEY_ID, responseIdParam: "not an id", loadResponse })
    ).toEqual({ kind: "missing" });
    expect(
      await loadLinkedResponse({
        surveyId: SURVEY_ID,
        responseIdParam: [RESPONSE_ID, RESPONSE_ID],
        loadResponse,
      })
    ).toEqual({ kind: "missing" });
    expect(loadResponse).not.toHaveBeenCalled();
  });
});

describe("withLinkedResponse", () => {
  test("puts the linked response first when the list doesn't hold it, so its card can open", () => {
    const listed = [response("a"), response("b")];

    expect(withLinkedResponse(listed, response(RESPONSE_ID)).map((row) => row.id)).toEqual([
      RESPONSE_ID,
      "a",
      "b",
    ]);
  });

  test("keeps the list as it is when it already holds the response, or there is none", () => {
    const listed = [response("a"), response(RESPONSE_ID)];

    expect(withLinkedResponse(listed, response(RESPONSE_ID))).toBe(listed);
    expect(withLinkedResponse(listed, null)).toBe(listed);
  });
});
