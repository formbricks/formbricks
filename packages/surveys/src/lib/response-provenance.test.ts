// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/preact";
import { expect, test } from "vitest";
import { useResponseProvenance } from "./response-provenance";

test("continued choice identity stays bound to its original answers across renders", async () => {
  const answers = { colors: ["Same", "Same"], legacy: "Same" };
  const { result, rerender } = renderHook(() =>
    useResponseProvenance(answers, { colors: ["blue", "other"] })
  );
  expect(result.current.forAnswers(answers)).toEqual({ colors: ["blue", "other"] });
  expect(result.current.forAnswers({ ...answers, colors: ["Different", "Same"] })).toEqual({});

  await act(() => result.current.capture({ colors: ["Changed"] }, { colors: ["other"] }));
  rerender();
  expect(result.current.forAnswers({ colors: ["Changed"] })).toEqual({ colors: ["other"] });
  expect(result.current.forAnswers(answers)).toEqual({});
});
