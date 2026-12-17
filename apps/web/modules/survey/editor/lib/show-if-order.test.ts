import { describe, expect, test } from "vitest";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { moveBlock, moveElementInBlock } from "./blocks";
import { breaksShowIfOrder, getShowIfOrderViolations } from "./show-if-order";

/**
 * The editor's move guard for show-if (ENG-2439). The fixture's blocks: 0 services (`services`),
 * 1 ratings, 2 heavy users (block show-if on `services`), 3 concept, 4 overall (`fav`, `apple_reason`
 * with a show-if on `fav`, `bundle` with an option show-if on `fav`, `email`), 5 profile.
 */

const blockId = (index: number) => surveyFlowFixture.blocks[index].id;

const unwrap = (result: ReturnType<typeof moveBlock>): TSurvey => {
  if (!result.ok) throw result.error;
  return result.data;
};

describe("getShowIfOrderViolations", () => {
  test("a survey whose show-ifs only use what is above them has none", () => {
    expect(getShowIfOrderViolations(surveyFlowFixture).size).toBe(0);
  });

  test("a question's show-if on itself is a violation", () => {
    const survey = structuredClone(surveyFlowFixture);
    const fav = survey.blocks[4].elements[0];
    fav.showIf = {
      id: "selfgroup",
      connector: "and",
      conditions: [
        {
          id: "selfcond",
          leftOperand: { type: "element", value: "fav" },
          operator: "isSubmitted",
        },
      ],
    };

    expect(getShowIfOrderViolations(survey)).toContain("element:fav->fav");
  });
});

describe("breaksShowIfOrder: moves that would put a referenced question below its show-if", () => {
  test("moving a question with a show-if above the question it reads is refused", () => {
    const after = unwrap(moveElementInBlock(surveyFlowFixture, blockId(4), "apple_reason", "up"));

    expect(breaksShowIfOrder(surveyFlowFixture, after)).toBe(true);
  });

  test("moving the referenced question below the show-if that reads it is refused", () => {
    const after = unwrap(moveElementInBlock(surveyFlowFixture, blockId(4), "fav", "down"));

    expect(breaksShowIfOrder(surveyFlowFixture, after)).toBe(true);
  });

  test("an option's show-if guards its question's moves too", () => {
    // Swap `bundle` above `apple_reason`, then above `fav`: the second move puts `bundle`'s hidden
    // option's show-if (on `fav`) above `fav`.
    const first = unwrap(moveElementInBlock(surveyFlowFixture, blockId(4), "bundle", "up"));
    const second = unwrap(moveElementInBlock(first, blockId(4), "bundle", "up"));

    expect(breaksShowIfOrder(surveyFlowFixture, first)).toBe(false);
    expect(breaksShowIfOrder(first, second)).toBe(true);
  });

  test("moving a block with a show-if above the block it reads is refused", () => {
    const once = unwrap(moveBlock(surveyFlowFixture, blockId(2), "up"));
    const twice = unwrap(moveBlock(once, blockId(2), "up"));

    expect(breaksShowIfOrder(surveyFlowFixture, once)).toBe(false);
    expect(breaksShowIfOrder(once, twice)).toBe(true);
  });

  test("a move that keeps every reference above its show-if is allowed", () => {
    const after = unwrap(moveElementInBlock(surveyFlowFixture, blockId(4), "email", "up"));

    expect(breaksShowIfOrder(surveyFlowFixture, after)).toBe(false);
  });

  test("a survey that already broke the rule can still be rearranged to fix it", () => {
    const broken = unwrap(moveElementInBlock(surveyFlowFixture, blockId(4), "apple_reason", "up"));
    const fixed = unwrap(moveElementInBlock(broken, blockId(4), "apple_reason", "down"));

    expect(breaksShowIfOrder(broken, fixed)).toBe(false);
  });
});
