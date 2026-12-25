import {
  chartCubeSchemaPath,
  dockerCubeSchemaPath,
  evaluateCubeSchema,
} from "./__mocks__/schema-definition-fixtures";
import { describe, expect, test } from "vitest";

// Without the materialized step PostgreSQL may re-evaluate Hub's topic view for every record it joins: a chart
// on 40 responses ran past Cube's 30 second limit.
describe.each([
  ["docker", dockerCubeSchemaPath],
  ["helm", chartCubeSchemaPath],
])("topic cubes of the %s schema", (_, path) => {
  test.each(["RecordTopic", "ResponseTopic"])("%s reads one tenant's topics once per query", (cubeName) => {
    const sql = evaluateCubeSchema(path, cubeName).sql ?? "";

    expect(sql).toMatch(/^WITH topics AS MATERIALIZED \(.+ AND tenant_id = tenantId/s);
    expect(sql).toMatch(/\) SELECT \* FROM topics$/);
  });
});
