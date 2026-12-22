import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fillMissingCodes } from "@formbricks/types/surveys/fill-missing-codes";
import { initializeHighestQuestionNumber } from "../20261217104001_initialize_highest_question_number/migration";
import { getPgConnectionConfig } from "../../src/pg-connection-config";
import { PrismaClient } from "../../src/prisma";
import { createPrismaPgAdapter } from "../../src/prisma-adapter";

const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;
const blocks = (...codes: string[]) => [{ elements: codes.map((code) => ({ code })) }];

describe.runIf(databaseUrl)("highest saved question number against PostgreSQL", () => {
  const schema = `question_number_${randomUUID().replaceAll("-", "")}`;
  const config = databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined;
  const client = new Client(config);
  const migrate = async () => client.query(await readFile(path.join(__dirname, "migration.sql"), "utf8"));
  const highest = async (id: string) => {
    const { rows } = await client.query<{ highestQuestionNumber: number }>(
      'SELECT * FROM "Survey" WHERE id = $1',
      [id]
    );
    return rows[0].highestQuestionNumber;
  };

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";
      CREATE TABLE "Survey" (id text PRIMARY KEY, blocks jsonb[] DEFAULT '{}', questions jsonb DEFAULT '[]')`);
    await client.query(
      `INSERT INTO "Survey" (id, blocks, questions) VALUES
      ('removed', $1, '[]'), ('existing', $2, '[{"code":"q99"}]'),
      ('legacy', '{}', '[{"code":"q7"}]'), ('empty', '{}', '[]')`,
      [blocks("q5"), blocks("q3")]
    );
    await client.query(
      `INSERT INTO "Survey" (id, blocks)
      SELECT 'batch-' || n, $1 FROM generate_series(1, 501) n`,
      [blocks("q8")]
    );
    await migrate();
    // An old pod saves after the trigger is installed but before initialization reaches its row.
    await client.query(`UPDATE "Survey" SET blocks = '{}' WHERE id = 'removed'`);
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const prisma = new PrismaClient({ adapter: createPrismaPgAdapter(url.toString()).adapter });
    try {
      await initializeHighestQuestionNumber.run({ prisma, signal: new AbortController().signal });
    } finally {
      await prisma.$disconnect();
    }
    await migrate();
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  test("deleting q5 retains 5, q9 advances it, and a stale save cannot reset it", async () => {
    const codes = ["q1", "q2", "q3", "q4", "q5"];
    const save = async (...next: string[]) =>
      client.query(`UPDATE "Survey" SET blocks = $1 WHERE id = 'draft'`, [blocks(...next)]);

    await client.query(`INSERT INTO "Survey" (id, blocks) VALUES ('draft', $1)`, [blocks(...codes)]);
    await save(...codes.slice(0, 4));
    expect(await highest("draft")).toBe(5);
    await save("q9", "q1");
    expect(await highest("draft")).toBe(9);
    await save(...codes.reverse());
    expect(await highest("draft")).toBe(9);
  });

  test("initializes every page of existing surveys", async () => {
    const { rowCount } = await client.query(
      `SELECT id FROM "Survey" WHERE id LIKE 'batch-%' AND "highestQuestionNumber" = 8`
    );
    expect(rowCount).toBe(501);
  });

  test("initializes from current blocks or legacy questions even when the first save deletes the maximum", async () => {
    expect(await highest("removed")).toBe(5);
    expect(await highest("existing")).toBe(3);
    expect(await highest("legacy")).toBe(7);
    expect(await highest("empty")).toBe(0);
  });

  test("overlapping saves keep the committed maximum and a rollback leaves it alone", async () => {
    await client.query(`INSERT INTO "Survey" (id, blocks) VALUES ('shared', $1)`, [blocks("q2")]);
    const other = new Client(config);
    await other.connect();
    try {
      await other.query(`SET search_path TO "${schema}"; BEGIN`);
      const stale = await other.query<{ blocks: unknown[] }>(
        `SELECT blocks FROM "Survey" WHERE id = 'shared'`
      );
      const update = `UPDATE "Survey" SET blocks = $1 WHERE id = 'shared'`;
      await client.query(update, [blocks("q12")]);
      await other.query(update, [stale.rows[0].blocks]);
      await other.query("COMMIT");
      expect(await highest("shared")).toBe(12);
      await other.query("BEGIN");
      await other.query(update, [blocks("q20")]);
      await other.query("ROLLBACK");
      expect(await highest("shared")).toBe(12);
    } finally {
      await other.end();
    }
  });

  test("new surveys use only their own codes and ignore supplied counters", async () => {
    await client.query(
      `INSERT INTO "Survey" (id, blocks, "highestQuestionNumber")
      VALUES ('copy', $1, 100), ('blank', '{}', 100)`,
      [blocks("q2")]
    );
    expect(await highest("copy")).toBe(2);
    await client.query(`UPDATE "Survey" SET "highestQuestionNumber" = 100 WHERE id = 'blank'`);
    expect(await highest("blank")).toBe(0);
  });

  test.each([
    ["Q00042", "q3", "q77a", "x22", "q1000000001", "q99999999999999999999999"],
    ["q1000000000"],
    ["q0000000000000000000000013", "q10", "q22_1"],
  ])("counts the same question numbers as fillMissingCodes for %s", async (...codes) => {
    const [{ elements }] = blocks(...codes);
    const [filled] = fillMissingCodes([{ elements: [...elements, { code: undefined }] }], []);
    await client.query(`INSERT INTO "Survey" (id, blocks) VALUES ($1, $2)`, [codes[0], blocks(...codes)]);
    expect(`q${(await highest(codes[0])) + 1}`).toBe(filled.elements.at(-1)?.code);
  });
});
