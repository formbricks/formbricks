import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";

// Every key reads as its last segment, so the operator labels below are the i18n keys' names; the
// sentences with placeholders read as their en-US text.
export const t = ((key: string, options?: { blockNumber?: number; value?: string; field?: string }) => {
  if (key === "workspace.surveys.edit.block_n") return `Block ${options?.blockNumber}`;
  if (key === "workspace.surveys.edit.flow.append_value_to_field") {
    return `append ${options?.value} to ${options?.field}`;
  }
  if (key === "workspace.surveys.edit.flow.preselect_answer_in") {
    const { answer, question } = options as { answer?: string; question?: string };
    return `Pre-select ${answer} in ${question}`;
  }
  return key.split(".").pop();
}) as never;

export const rule = (blockIdx: number, ruleIdx: number) => surveyFlowFixture.blocks[blockIdx].logic![ruleIdx];
