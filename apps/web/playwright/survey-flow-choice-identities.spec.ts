import { test } from "./lib/fixtures";
import { runChoiceProvenanceJourney } from "./utils/choice-provenance";

test("respondent choice identities survive matching labels and ranking moves", async ({ page, users }) => {
  await runChoiceProvenanceJourney(page, users);
});
