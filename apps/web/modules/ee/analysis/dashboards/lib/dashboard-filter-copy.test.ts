import { createInstance } from "i18next";
import { expect, test } from "vitest";
import en from "@/locales/en-US.json";
import { EMPTY_GROUP_VALUE } from "@/modules/ee/analysis/charts/lib/chart-series";
import { createGroupValueFormatter } from "@/modules/ee/analysis/charts/lib/series-model";
import { NO_VALUE_PICK } from "./dashboard-filters";
import { buildToolbarProperties } from "./dashboard-toolbar-filters";

test("the dashboard filter and chart use the same English label for a missing source", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", resources: { "en-US": { translation: en } } });
  const field = "FeedbackRecords.sourceName";
  const fields = buildToolbarProperties({
    t: i18n.t,
    embeddedFields: [],
    dashboardId: "d1",
    filters: [],
    dateRange: null,
  });
  const source = fields.find(({ id }) => id === field);
  const emptyGroup = createGroupValueFormatter(i18n.t)(field, EMPTY_GROUP_VALUE);

  expect(source?.options).toContainEqual({ value: NO_VALUE_PICK, label: emptyGroup });
});
