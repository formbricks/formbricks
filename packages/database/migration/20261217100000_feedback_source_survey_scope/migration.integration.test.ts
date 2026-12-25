import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { getPgConnectionConfig } from "../../src/pg-connection-config";

const databaseUrl = process.env.ONLINE_UPGRADE_TEST_DATABASE_URL;

describe.runIf(databaseUrl)("feedback source survey scopes against PostgreSQL", () => {
  const schema = `source_scopes_${randomUUID().replaceAll("-", "")}`;
  const client = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
  const migrate = async () => client.query(await readFile(path.join(__dirname, "migration.sql"), "utf8"));

  beforeAll(async () => {
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  afterEach(async () => {
    await client.query("ROLLBACK");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  });

  beforeEach(async () => {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    // Legacy keys and the columns used by the migration.
    await client.query(`
      CREATE TYPE "FeedbackSourceElementScope" AS ENUM ('all', 'specific');
      CREATE TABLE "FeedbackSource" (
        id text PRIMARY KEY, "workspaceId" text NOT NULL, type text NOT NULL,
        "elementScope" "FeedbackSourceElementScope" NOT NULL DEFAULT 'specific',
        UNIQUE (id, "workspaceId")
      );
      CREATE TABLE "Survey" (id text PRIMARY KEY, "workspaceId" text NOT NULL, UNIQUE (id, "workspaceId"));
      CREATE TABLE "FeedbackSourceFormbricksMapping" (
        id text PRIMARY KEY, "workspaceId" text NOT NULL, feedback_source_id text NOT NULL,
        "surveyId" text NOT NULL, "elementId" text NOT NULL,
        UNIQUE ("workspaceId", feedback_source_id, "surveyId", "elementId"),
        FOREIGN KEY (feedback_source_id, "workspaceId") REFERENCES "FeedbackSource" (id, "workspaceId") ON DELETE CASCADE,
        FOREIGN KEY ("surveyId", "workspaceId") REFERENCES "Survey" (id, "workspaceId") ON DELETE CASCADE
      );
      INSERT INTO "FeedbackSource" VALUES
        ('multi', 'w1', 'formbricks_survey', 'all'), ('single', 'w2', 'formbricks_survey', 'specific'),
        ('file', 'w1', 'csv', 'specific');
      INSERT INTO "Survey" VALUES ('a', 'w1'), ('b', 'w1'), ('c', 'w2');
      INSERT INTO "FeedbackSourceFormbricksMapping" VALUES
        ('1', 'w1', 'multi', 'a', 'q1'), ('2', 'w1', 'multi', 'a', 'q2'),
        ('3', 'w1', 'multi', 'b', 'q1'), ('4', 'w2', 'single', 'c', 'q1'),
        ('csv', 'w1', 'file', 'a', 'q0');
    `);
  });

  const selectSpecificQuestionsForB = () =>
    client.query(`UPDATE "FeedbackSourceSurveyScope" SET "elementScope" = 'specific' WHERE "surveyId" = 'b'`);

  const scopes = async () =>
    (
      await client.query<{
        workspaceId: string;
        feedback_source_id: string;
        surveyId: string;
        elementScope: string;
      }>(`SELECT "workspaceId", feedback_source_id, "surveyId", "elementScope"
      FROM "FeedbackSourceSurveyScope" ORDER BY "surveyId"`)
    ).rows;

  test("copies both legacy scopes once per mapped survey without rewriting mappings or sources", async () => {
    const legacy = async () =>
      (
        await client.query<
          Record<string, string>
        >(`SELECT m.*, s."elementScope" FROM "FeedbackSourceFormbricksMapping" m
        JOIN "FeedbackSource" s ON s.id = m.feedback_source_id ORDER BY m.id`)
      ).rows;
    const before = await legacy();
    await migrate();
    await migrate();
    expect(await scopes()).toEqual([
      { workspaceId: "w1", feedback_source_id: "multi", surveyId: "a", elementScope: "all" },
      { workspaceId: "w1", feedback_source_id: "multi", surveyId: "b", elementScope: "all" },
      { workspaceId: "w2", feedback_source_id: "single", surveyId: "c", elementScope: "specific" },
    ]);
    expect(await legacy()).toEqual(before);
  });

  test("keeps independent selections with zero elements until a survey or source is deleted", async () => {
    await migrate();
    await selectSpecificQuestionsForB();
    await client.query(`
      DELETE FROM "FeedbackSourceFormbricksMapping" WHERE "surveyId" = 'a';
    `);
    await migrate();
    expect(await scopes()).toMatchObject([
      { surveyId: "a", elementScope: "all" },
      { surveyId: "b", elementScope: "specific" },
      { surveyId: "c", elementScope: "specific" },
    ]);
    await client.query(`DELETE FROM "Survey" WHERE id = 'a'`);
    expect(await scopes()).toMatchObject([{ surveyId: "b" }, { surveyId: "c" }]);
    await client.query(`DELETE FROM "FeedbackSource" WHERE id = 'multi'`);
    expect(await scopes()).toMatchObject([{ workspaceId: "w2", surveyId: "c" }]);
  });

  test("rejects duplicate scopes and either parent from another workspace", async () => {
    await migrate();
    const insert = (source: string, survey: string) =>
      client.query(
        `INSERT INTO "FeedbackSourceSurveyScope" ("workspaceId", feedback_source_id, "surveyId") VALUES ('w1', $1, $2)`,
        [source, survey]
      );
    await expect(insert("multi", "a")).rejects.toMatchObject({ code: "23505" });
    await expect(insert("single", "a")).rejects.toMatchObject({ code: "23503" });
    await expect(insert("multi", "c")).rejects.toMatchObject({ code: "23503" });
  });

  test("accepts old mapping writers without resetting a survey's independent selection", async () => {
    await migrate();
    await selectSpecificQuestionsForB();
    await client.query(`
      INSERT INTO "FeedbackSource" VALUES ('new', 'w1', 'formbricks_survey', 'all');
      INSERT INTO "FeedbackSourceFormbricksMapping" VALUES
        ('5', 'w1', 'new', 'a', 'q1'), ('6', 'w1', 'new', 'a', 'q2'),
        ('7', 'w1', 'multi', 'b', 'q2'), ('8', 'w1', 'file', 'b', 'q1');
    `);
    expect(await scopes()).toHaveLength(4);
    expect(await scopes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feedback_source_id: "new", surveyId: "a", elementScope: "all" }),
        expect.objectContaining({ feedback_source_id: "multi", surveyId: "b", elementScope: "specific" }),
      ])
    );
  });

  test("tracks legacy scope changes until the surveys have independent selections", async () => {
    await migrate();
    await selectSpecificQuestionsForB();
    await client.query(`
      UPDATE "FeedbackSource" SET "elementScope" = 'specific' WHERE id = 'multi';
      UPDATE "FeedbackSource" SET "elementScope" = 'all' WHERE id = 'single';
      DELETE FROM "FeedbackSourceFormbricksMapping" WHERE feedback_source_id = 'single';
      INSERT INTO "FeedbackSourceFormbricksMapping" VALUES ('5', 'w2', 'single', 'c', 'q2');
    `);
    expect(await scopes()).toMatchObject([
      { surveyId: "a", elementScope: "all" },
      { surveyId: "b", elementScope: "specific" },
      { surveyId: "c", elementScope: "all" },
    ]);
  });

  test("a legacy repair updates a remapped survey but leaves an empty sibling's scope intact", async () => {
    await migrate();
    await client.query(`
      DELETE FROM "FeedbackSourceFormbricksMapping" WHERE "surveyId" = 'a';
      DELETE FROM "FeedbackSourceFormbricksMapping" WHERE "surveyId" = 'c';
    `);
    await client.query(`
      UPDATE "FeedbackSource" SET "elementScope" = 'specific' WHERE id = 'multi';
      UPDATE "FeedbackSource" SET "elementScope" = 'all' WHERE id = 'single';
      INSERT INTO "FeedbackSourceFormbricksMapping" VALUES ('5', 'w2', 'single', 'c', 'q3');
    `);
    await client.query(`
      INSERT INTO "FeedbackSourceFormbricksMapping" VALUES ('6', 'w1', 'multi', 'a', 'q3');
    `);
    expect(await scopes()).toMatchObject([
      { surveyId: "a", elementScope: "all" },
      { surveyId: "b", elementScope: "specific" },
      { surveyId: "c", elementScope: "all" },
    ]);
  });

  test("a concurrent first mapping cannot copy an obsolete scope during a legacy save", async () => {
    await migrate();
    await client.query(`INSERT INTO "FeedbackSource" VALUES ('new', 'w1', 'formbricks_survey', 'all')`);
    const writer = new Client(databaseUrl ? getPgConnectionConfig(databaseUrl) : undefined);
    await writer.connect();
    try {
      await writer.query(`SET search_path TO "${schema}"; SET lock_timeout = '200ms'`);
      await client.query(`BEGIN; UPDATE "FeedbackSource" SET "elementScope" = 'specific' WHERE id = 'new'`);
      // Reconciliation already holds a mapping that the save will replace. Waiting on the
      // parent for an existing selection would put the two writers in opposite lock order.
      await client.query(`UPDATE "FeedbackSource" SET "elementScope" = 'specific' WHERE id = 'multi'`);
      await writer.query(`
        DELETE FROM "FeedbackSourceFormbricksMapping" WHERE id = '1';
        INSERT INTO "FeedbackSourceFormbricksMapping" VALUES ('6', 'w1', 'multi', 'a', 'q3');
      `);
      await client.query(`DELETE FROM "FeedbackSourceFormbricksMapping" WHERE feedback_source_id = 'multi'`);

      const insert = () =>
        writer.query(`INSERT INTO "FeedbackSourceFormbricksMapping" VALUES ('5', 'w1', 'new', 'a', 'q1')`);
      await expect(insert()).rejects.toMatchObject({ code: "55P03" });
      await client.query("COMMIT");
      await insert();
      expect(await scopes()).toContainEqual({
        workspaceId: "w1",
        feedback_source_id: "new",
        surveyId: "a",
        elementScope: "specific",
      });
    } finally {
      await writer.end();
    }
  });

  test("a legacy save can change scope while adding a survey", async () => {
    await migrate();
    await client.query(`
      INSERT INTO "Survey" VALUES ('d', 'w2');
      UPDATE "FeedbackSource" SET "elementScope" = 'all' WHERE id = 'single';
      DELETE FROM "FeedbackSourceFormbricksMapping" WHERE feedback_source_id = 'single';
      INSERT INTO "FeedbackSourceFormbricksMapping" VALUES
        ('5', 'w2', 'single', 'c', 'q2'), ('6', 'w2', 'single', 'd', 'q1');
    `);
    expect((await scopes()).filter((scope) => scope.workspaceId === "w2")).toMatchObject([
      { surveyId: "c", elementScope: "all" },
      { surveyId: "d", elementScope: "all" },
    ]);
  });
});
