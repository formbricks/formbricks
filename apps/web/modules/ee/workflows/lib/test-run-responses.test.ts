import { describe, expect, test } from "vitest";
import {
  TEST_RESPONSE_FIRST_ANSWER_MAX_LENGTH,
  getElementsFromBlocks,
  getFirstAnswer,
  getTestResponseMismatch,
  resolveSelectedTestResponseId,
} from "./test-run-responses";

// The first answer as the picker shows it; only its text matters here.
const firstAnswerText = (ids: string[], data: unknown) =>
  getFirstAnswer(
    ids.map((id) => ({ id, type: null, headline: null })),
    data
  )?.text ?? null;

describe("getFirstAnswer text", () => {
  test("is the first answered question in survey order, not the data's key order", () => {
    expect(firstAnswerText(["q1", "q2"], { q2: "second", q1: "first" })).toBe("first");
  });

  test("skips unanswered and blank questions and questions the survey no longer has", () => {
    expect(firstAnswerText(["q1", "q2", "q3"], { q1: "  ", q2: [], q3: 9, gone: "x" })).toBe("9");
    expect(firstAnswerText(["q1"], { q1: "" })).toBeNull();
    expect(firstAnswerText(["q1"], "not data")).toBeNull();
  });

  test("joins choice lists and object answers into one line", () => {
    expect(firstAnswerText(["q1"], { q1: ["Email", "Phone"] })).toBe("Email, Phone");
    expect(firstAnswerText(["q1"], { q1: { street: "Main St", city: "Berlin", zip: "" } })).toBe(
      "Main St, Berlin"
    );
    expect(firstAnswerText(["q1"], { q1: "two\n\nlines" })).toBe("two lines");
  });

  test("cuts a long answer to the limit", () => {
    const text = firstAnswerText(["q1"], { q1: "a".repeat(500) });

    expect(text).toHaveLength(TEST_RESPONSE_FIRST_ANSWER_MAX_LENGTH);
    expect(text?.endsWith("…")).toBe(true);
  });
});

describe("getElementsFromBlocks skips malformed entries", () => {
  test("across blocks, keeping survey order", () => {
    const blocks = [
      { id: "b1", elements: [{ id: "q1" }, { id: "q2" }] },
      { id: "b2", elements: [{ type: "openText" }, { id: "q3" }] },
      { id: "b3" },
      null,
    ];
    expect(getElementsFromBlocks(blocks).map((element) => element.id)).toEqual(["q1", "q2", "q3"]);
  });
});

describe("resolveSelectedTestResponseId", () => {
  const responses = [
    { id: "partial-newest", finished: false },
    { id: "completed-newest", finished: true },
    { id: "completed-older", finished: true },
  ];

  test("defaults to the newest completed response", () => {
    expect(resolveSelectedTestResponseId(responses, null)).toBe("completed-newest");
  });

  test("keeps the picked response while it is listed", () => {
    expect(resolveSelectedTestResponseId(responses, "partial-newest")).toBe("partial-newest");
    expect(resolveSelectedTestResponseId(responses, "no-longer-listed")).toBe("completed-newest");
  });

  test("falls back to the newest response when none is completed, and to none when empty", () => {
    expect(resolveSelectedTestResponseId([{ id: "p1", finished: false }], null)).toBe("p1");
    expect(resolveSelectedTestResponseId([], null)).toBeNull();
  });
});

describe("getTestResponseMismatch", () => {
  test("a partial response would not fire a real run", () => {
    expect(getTestResponseMismatch({ finished: false, endingId: null }, [])).toBe("partial");
  });

  test("with no endings selected, any completed response would fire one, even with no ending", () => {
    expect(getTestResponseMismatch({ finished: true, endingId: null }, [])).toBeNull();
    expect(getTestResponseMismatch({ finished: true, endingId: "end-a" }, [])).toBeNull();
  });

  test("with endings selected, only a response that reached one of them would", () => {
    expect(getTestResponseMismatch({ finished: true, endingId: "end-a" }, ["end-a"])).toBeNull();
    expect(getTestResponseMismatch({ finished: true, endingId: "end-b" }, ["end-a"])).toBe("other_ending");
    expect(getTestResponseMismatch({ finished: true, endingId: null }, ["end-a"])).toBe("other_ending");
  });
});

describe("getElementsFromBlocks", () => {
  test("reads each question's type and headline as plain text, in survey order", () => {
    const blocks = [
      {
        elements: [
          {
            id: "q1",
            type: "nps",
            headline: { default: "<p>How likely are you to <b>recommend</b> us?</p>" },
          },
          { id: "q2", type: "openText", headline: { "en-US": "Why?" } },
          { id: "q3" },
        ],
      },
    ];
    expect(getElementsFromBlocks(blocks)).toEqual([
      { id: "q1", type: "nps", headline: "How likely are you to recommend us?" },
      { id: "q2", type: "openText", headline: "Why?" },
      { id: "q3", type: null, headline: null },
    ]);
    expect(getElementsFromBlocks("nope")).toEqual([]);
  });
});

describe("getFirstAnswer", () => {
  const elements = [
    { id: "q1", type: "nps", headline: "How likely?" },
    { id: "q2", type: "openText", headline: "Why?" },
  ];

  test("returns the first answered question with its answer", () => {
    expect(getFirstAnswer(elements, { q2: "Too slow" })).toEqual({ text: "Too slow", element: elements[1] });
    expect(getFirstAnswer(elements, { q1: 9, q2: "Great" })).toEqual({ text: "9", element: elements[0] });
  });

  test("returns null without an answer", () => {
    expect(getFirstAnswer(elements, {})).toBeNull();
    expect(getFirstAnswer(elements, null)).toBeNull();
  });
});
