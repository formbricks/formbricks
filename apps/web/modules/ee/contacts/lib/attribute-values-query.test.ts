import { describe, expect, test } from "vitest";
import { buildAttributeValuesQuery } from "./attribute-values-query";

const attributeKeyId = "clak0000000000000000000001";
const directoryId = "clcd0000000000000000000001";

describe("buildAttributeValuesQuery", () => {
  test("is a DISTINCT, ordered query bounded by LIMIT at the database", () => {
    const sql = buildAttributeValuesQuery({ attributeKeyId, limit: 25 });
    // Placeholder style differs between the real and the mocked Prisma (`$1` vs `?`); normalise it.
    const text = sql.sql.replaceAll(/\s+/g, " ").replaceAll(/\$\d+/g, "?");

    expect(text).toContain('SELECT DISTINCT "value" FROM "ContactAttribute"');
    expect(text).toContain('WHERE "attributeKeyId" = ?');
    expect(text).toContain(`AND "value" <> ''`);
    expect(text).toContain('ORDER BY "value" ASC LIMIT ?');
    expect(sql.values).toEqual([attributeKeyId, 25]);
  });

  test("scopes the read to a key of the directory when one is given", () => {
    const sql = buildAttributeValuesQuery({ attributeKeyId, directoryId, limit: 100 });
    const text = sql.sql.replaceAll(/\s+/g, " ").replaceAll(/\$\d+/g, "?");

    expect(text).toContain(
      'AND EXISTS ( SELECT 1 FROM "ContactAttributeKey" WHERE "id" = ? AND "directoryId" = ? )'
    );
    expect(sql.values).toEqual([attributeKeyId, attributeKeyId, directoryId, 100]);
  });

  test("adds an escaped case-insensitive contains when searching", () => {
    const sql = buildAttributeValuesQuery({ attributeKeyId, search: "50%_off", limit: 10 });

    expect(sql.sql.replaceAll(/\s+/g, " ").replaceAll(/\$\d+/g, "?")).toContain('AND "value" ILIKE ?');
    expect(sql.values).toEqual([attributeKeyId, String.raw`%50\%\_off%`, 10]);
  });
});
