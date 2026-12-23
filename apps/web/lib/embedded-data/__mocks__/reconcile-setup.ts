import { beforeEach, vi } from "vitest";
import { type TDesiredEmbeddedField } from "@formbricks/types/embedded-data-mapping";
import { assertNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import { type TCurrentEmbeddedField } from "../reconcile";

vi.mock("@/lib/upgrade/compatibility", () => ({ assertNewReleaseWorkEnabled: vi.fn() }));
beforeEach(() => {
  vi.mocked(assertNewReleaseWorkEnabled).mockReset();
});

export const SURVEY_ID = "srv_1";

export const desiredPlan: TDesiredEmbeddedField = {
  storageKey: "plan",
  name: "plan",
  source: "ingested",
  dataType: "string",
  defaultValue: null,
  locked: false,
  key: null,
};

export const desiredScore: TDesiredEmbeddedField = {
  storageKey: "var_score",
  name: "score",
  source: "computed",
  dataType: "number",
  defaultValue: 0,
  locked: false,
  key: null,
};

/** A link to a definition this survey owns — the only kind the legacy cards may edit or delete. */
export const localField = (
  desired: TDesiredEmbeddedField,
  fieldId: string,
  order = 0
): TCurrentEmbeddedField => ({
  linkId: `link_${fieldId}`,
  storageKey: desired.storageKey,
  order,
  field: {
    id: fieldId,
    surveyId: SURVEY_ID,
    key: null,
    name: desired.name,
    source: desired.source,
    dataType: desired.dataType,
    defaultValue: desired.defaultValue,
    locked: desired.locked,
  },
});

/** A link to a workspace-owned library definition: no owning survey, and a library key. */
export const sharedLink = (
  desired: TDesiredEmbeddedField,
  fieldId: string,
  key: string,
  order = 0
): TCurrentEmbeddedField => ({
  ...localField(desired, fieldId, order),
  field: { ...localField(desired, fieldId, order).field, surveyId: null, key },
});

/** The same definition as a desired entry: the pair the editor sends back to keep the link. */
export const sharedDesired = (
  desired: TDesiredEmbeddedField,
  fieldId: string,
  key: string
): TDesiredEmbeddedField => ({ ...desired, key, embeddedDataId: fieldId });
