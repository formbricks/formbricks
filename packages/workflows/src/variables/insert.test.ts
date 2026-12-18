import { describe, expect, test } from "vitest";
import { WORKFLOW_RENDER_LIMITS } from "../types/limits";
import { type TWorkflowRunContext } from "./context";
import {
  WORKFLOW_TRUNCATION_MARKER,
  WorkflowTemplateError,
  buildWorkflowQueryString,
  createWorkflowPayloadBudget,
  createWorkflowTextBudget,
  renderWorkflowHeaderValue,
  renderWorkflowJsonBody,
  renderWorkflowSubject,
  renderWorkflowText,
} from "./insert";

const context: TWorkflowRunContext = {
  payload: {
    name: "Ana",
    query: "a&b=c d",
    header: "x\r\nX-Injected: 1",
    count: 3,
    vip: true,
    customer: { id: 7, city: "Berlin" },
    quote: 'say "hi"\n',
    tags: ["a"],
    html: "<b>bold</b>",
  },
  response: { data: { colors: ["Red", "Blue"], q1: "Yes" } },
  steps: { http1: { status: 201 } },
};

const token = (path: string, fallback = "") => `#recall:${path}/fallback:${fallback}#`;

describe("renderWorkflowText", () => {
  test("replaces path tokens and leaves bare survey recall tokens alone", () => {
    expect(renderWorkflowText(`Hi ${token("payload.name")} (${token("steps.http1.status")})`, context)).toBe(
      "Hi Ana (201)"
    );
    expect(renderWorkflowText(`Answer ${token("q1")}`, context)).toBe(`Answer ${token("q1")}`);
  });

  test("a missing value uses the fallback, else empty", () => {
    expect(renderWorkflowText(`Hi ${token("payload.nick", "there")}`, context)).toBe("Hi there");
    expect(renderWorkflowText(`Hi ${token("payload.nick")}!`, context)).toBe("Hi !");
  });

  test("a payload list is not supported yet and reads as missing", () => {
    expect(renderWorkflowText(token("payload.tags", "none"), context)).toBe("none");
  });

  test("survey list answers are joined as text, objects as JSON", () => {
    expect(renderWorkflowText(token("response.colors"), context)).toBe("Red, Blue");
    expect(renderWorkflowText(token("payload.customer"), context)).toBe('{"id":7,"city":"Berlin"}');
  });
});

describe("buildWorkflowQueryString", () => {
  test("URL-encodes each parameter value, inserted Variables included", () => {
    expect(
      buildWorkflowQueryString(
        [
          { name: "q", value: token("payload.query") },
          { name: "who", value: `${token("payload.name")} & co` },
        ],
        context
      )
    ).toBe("q=a%26b%3Dc%20d&who=Ana%20%26%20co");
  });
});

describe("renderWorkflowHeaderValue", () => {
  test("strips line breaks so a value can't add a header", () => {
    expect(renderWorkflowHeaderValue(`Bearer ${token("payload.header")}`, context)).toBe(
      "Bearer xX-Injected: 1"
    );
  });

  test("a missing value with no fallback is empty", () => {
    expect(renderWorkflowHeaderValue(token("payload.nope"), context)).toBe("");
  });
});

describe("renderWorkflowJsonBody", () => {
  test("a token that is the whole value keeps its type", () => {
    const body = JSON.stringify({
      count: token("payload.count"),
      vip: token("payload.vip"),
      customer: token("payload.customer"),
      colors: token("response.colors"),
      name: token("payload.name"),
    });
    expect(JSON.parse(renderWorkflowJsonBody(body, context))).toEqual({
      count: 3,
      vip: true,
      customer: { id: 7, city: "Berlin" },
      colors: ["Red", "Blue"],
      name: "Ana",
    });
  });

  test("a token inside a string is escaped text", () => {
    const body = JSON.stringify({
      note: `They said ${token("payload.quote")}`,
      nested: [`#${token("payload.count")}`],
    });
    expect(JSON.parse(renderWorkflowJsonBody(body, context))).toEqual({
      note: 'They said say "hi"\n',
      nested: ["#3"],
    });
  });

  test("a missing whole value uses the fallback, else null", () => {
    const body = JSON.stringify({
      a: token("payload.nope", "n/a"),
      b: token("payload.nope"),
      c: `x${token("payload.nope")}`,
    });
    expect(JSON.parse(renderWorkflowJsonBody(body, context))).toEqual({ a: "n/a", b: null, c: "x" });
  });

  test("keys are never substituted", () => {
    const body = JSON.stringify({ [token("payload.name")]: 1 });
    expect(JSON.parse(renderWorkflowJsonBody(body, context))).toEqual({ [token("payload.name")]: 1 });
  });

  test("a template that is not JSON is refused", () => {
    expect(() => renderWorkflowJsonBody(`{"a": ${token("payload.count")}}`, context)).toThrow(
      WorkflowTemplateError
    );
  });
});

describe("renderWorkflowSubject", () => {
  test("fills Variables in as one line of plain text, cut at the limit", () => {
    expect(
      renderWorkflowSubject(`Hi ${token("payload.name")} ${token("payload.header")}`, context, 998)
    ).toBe("Hi Ana xX-Injected: 1");
    expect(renderWorkflowSubject(`Hi ${token("payload.name")}`, context, 4)).toBe("Hi A");
  });
});

describe("the filled-in characters budget (ENG-7940)", () => {
  const max = WORKFLOW_RENDER_LIMITS.maxInsertedPayloadLength;
  const withLong = (length: number): TWorkflowRunContext => ({
    payload: { long: "a".repeat(length), obj: { text: "a".repeat(length) } },
    response: { data: {} },
    steps: {},
  });

  test("a payload value at the limit goes in, one character past it fails naming the limit", () => {
    expect(renderWorkflowText(token("payload.long"), withLong(max))).toHaveLength(max);
    expect(() => renderWorkflowText(token("payload.long"), withLong(max + 1))).toThrow(
      new WorkflowTemplateError(
        `Variables can fill in at most ${max.toString()} characters in one step; this run's values are longer`
      )
    );
  });

  test("a JSON body repeating a long value fails instead of serializing it once per token", () => {
    // The ENG-7940 shape: a 100 KB template of single-token strings, each the whole long value.
    const body = JSON.stringify(Array.from({ length: 3000 }, () => token("payload.long")));

    expect(() => renderWorkflowJsonBody(body, withLong(1024 * 1024))).toThrow(WorkflowTemplateError);
  });

  test("a typed object costs what it serializes to", () => {
    const body = JSON.stringify([token("payload.obj"), token("payload.obj")]);

    expect(() => renderWorkflowJsonBody(body, withLong(max / 2))).toThrow(WorkflowTemplateError);
    expect(JSON.parse(renderWorkflowJsonBody(body, withLong(max / 4)))).toHaveLength(2);
  });

  test("one budget shared by several fields holds across them", () => {
    const budget = createWorkflowPayloadBudget();
    const half = withLong(max / 2);

    renderWorkflowHeaderValue(token("payload.long"), half, budget);
    buildWorkflowQueryString([{ name: "q", value: token("payload.long") }], half, budget);
    expect(() => renderWorkflowText(token("payload.long"), withLong(1), budget)).toThrow(
      WorkflowTemplateError
    );
  });

  test("a text budget cuts the crossing value with the marker and leaves later ones as the marker", () => {
    const budget = createWorkflowTextBudget(5);

    expect(renderWorkflowText(`${token("payload.long")}|${token("payload.long")}`, withLong(4), budget)).toBe(
      `aaaa|a${WORKFLOW_TRUNCATION_MARKER}`
    );
    expect(renderWorkflowText(token("payload.long"), withLong(4), budget)).toBe(WORKFLOW_TRUNCATION_MARKER);
  });

  test("a text budget never splits a surrogate pair or an HTML entity", () => {
    const pair = { payload: { v: "ab😀" }, response: { data: {} }, steps: {} } satisfies TWorkflowRunContext;
    const entity = {
      payload: { v: "ab&quot;" },
      response: { data: {} },
      steps: {},
    } satisfies TWorkflowRunContext;

    expect(renderWorkflowText(token("payload.v"), pair, createWorkflowTextBudget(3))).toBe(
      `ab${WORKFLOW_TRUNCATION_MARKER}`
    );
    expect(renderWorkflowText(token("payload.v"), entity, createWorkflowTextBudget(5, { html: true }))).toBe(
      `ab${WORKFLOW_TRUNCATION_MARKER}`
    );
  });

  test("a plain text budget keeps a `&` near the cut; an HTML one drops a cut entity", () => {
    const amp = {
      payload: { v: "ab&cdef" },
      response: { data: {} },
      steps: {},
    } satisfies TWorkflowRunContext;

    expect(renderWorkflowText(token("payload.v"), amp, createWorkflowTextBudget(4))).toBe(
      `ab&c${WORKFLOW_TRUNCATION_MARKER}`
    );
    expect(renderWorkflowText(token("payload.v"), amp, createWorkflowTextBudget(4, { html: true }))).toBe(
      `ab${WORKFLOW_TRUNCATION_MARKER}`
    );
  });

  test("a subject is cut as it is filled in, never built whole", () => {
    const subject = renderWorkflowSubject(token("payload.long").repeat(1000), withLong(1024 * 1024), 998);

    expect(subject).toHaveLength(998);
  });

  test("line breaks in a value don't take the subject's room", () => {
    const newlines: TWorkflowRunContext = { ...context, payload: { name: `${"\n".repeat(998)}Ana` } };

    expect(renderWorkflowSubject(`Hi ${token("payload.name")}`, newlines, 998)).toBe("Hi Ana");
  });

  test("control characters in a value don't take the subject's room either", () => {
    const controls: TWorkflowRunContext = { ...context, payload: { name: `${"\u0001\t".repeat(499)}Ana` } };

    expect(renderWorkflowSubject(`Hi ${token("payload.name")}`, controls, 998)).toBe("Hi Ana");
  });
});
