import { describe, expect, test } from "vitest";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { getFlowElementCodeBadge, getFlowElementName } from "./flow-element-name";

const element = (id: string): TSurveyElement =>
  surveyFlowFixture.blocks.flatMap((block) => block.elements).find((candidate) => candidate.id === id)!;

describe("getFlowElementName", () => {
  test("names a question by its code", () => {
    expect(getFlowElementName(element("consent"), surveyFlowFixture)).toBe("consent");
  });

  test("names a CTA, which has no code, by its headline (ENG-7036)", () => {
    expect(getFlowElementName(element("learn_more"), surveyFlowFixture)).toBe("Read about our panel");
  });
});

describe("getFlowElementCodeBadge", () => {
  test("shows a question's code, and the ID of a question that has none yet", () => {
    expect(getFlowElementCodeBadge(element("consent"))).toBe("consent");
    const uncoded = Object.assign(structuredClone(element("consent")), { id: "clx9k2pq", code: undefined });
    expect(getFlowElementCodeBadge(uncoded)).toBe("clx9k2pq");
  });

  test("shows no chip for a CTA, whose headline already names it on the row (ENG-7036)", () => {
    expect(getFlowElementCodeBadge(element("learn_more"))).toBeNull();
  });
});
