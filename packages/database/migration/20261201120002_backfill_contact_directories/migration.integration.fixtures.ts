// The 6.2 shape of the tables the migration touches, as Prisma created them, plus the columns the
// online index list reads.
export const SCHEMA_6_2 = `
  CREATE TYPE "ContactAttributeType" AS ENUM ('default', 'custom');
  CREATE TYPE "ContactAttributeDataType" AS ENUM ('string', 'number', 'date');
  CREATE TABLE "Organization" ("id" text PRIMARY KEY, "name" text NOT NULL);
  CREATE TABLE "Workspace" (
    "id" text PRIMARY KEY, "name" text NOT NULL,
    "organizationId" text NOT NULL REFERENCES "Organization"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "appSetupCompleted" boolean NOT NULL DEFAULT false, "knowledgeGraphId" text
  );
  CREATE TABLE "ApiKey" ("id" text, "organizationId" text);
  CREATE TABLE "FeedbackDirectory" ("knowledgeGraphId" text, "organizationId" text);
  CREATE TABLE "User" ("id" text PRIMARY KEY, "isBootstrapAdmin" boolean);
  CREATE TABLE "Contact" (
    "id" text PRIMARY KEY, "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL, "workspaceId" text NOT NULL
  );
  ALTER TABLE "Contact" ADD CONSTRAINT "Contact_workspaceId_fkey" FOREIGN KEY ("workspaceId")
    REFERENCES "Workspace"("id") ON UPDATE CASCADE ON DELETE CASCADE;
  CREATE INDEX "Contact_workspaceId_idx" ON "Contact"("workspaceId");
  CREATE TABLE "ContactAttributeKey" (
    "id" text PRIMARY KEY, "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL, "name" text, "description" text,
    "type" "ContactAttributeType" NOT NULL DEFAULT 'custom', "key" text NOT NULL,
    "isUnique" boolean NOT NULL DEFAULT false,
    "dataType" "ContactAttributeDataType" NOT NULL DEFAULT 'string', "workspaceId" text NOT NULL
  );
  ALTER TABLE "ContactAttributeKey" ADD CONSTRAINT "ContactAttributeKey_workspaceId_fkey" FOREIGN KEY ("workspaceId")
    REFERENCES "Workspace"("id") ON UPDATE CASCADE ON DELETE CASCADE;
  CREATE UNIQUE INDEX "ContactAttributeKey_key_workspaceId_key" ON "ContactAttributeKey"("key", "workspaceId");
  CREATE INDEX "ContactAttributeKey_workspaceId_created_at_idx" ON "ContactAttributeKey"("workspaceId", "created_at");
  CREATE TABLE "ContactAttribute" (
    "id" text PRIMARY KEY,
    "attributeKeyId" text NOT NULL REFERENCES "ContactAttributeKey"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "contactId" text NOT NULL REFERENCES "Contact"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "value" text NOT NULL
  );
  CREATE UNIQUE INDEX "ContactAttribute_contactId_attributeKeyId_key" ON "ContactAttribute"("contactId", "attributeKeyId");
  CREATE INDEX "ContactAttribute_attributeKeyId_value_idx" ON "ContactAttribute"("attributeKeyId", "value");
  CREATE TABLE "Segment" (
    "id" text PRIMARY KEY, "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp(3) NOT NULL, "title" text NOT NULL, "description" text,
    "isPrivate" boolean NOT NULL DEFAULT true, "filters" jsonb NOT NULL DEFAULT '[]', "workspaceId" text NOT NULL
  );
  ALTER TABLE "Segment" ADD CONSTRAINT "Segment_workspaceId_fkey" FOREIGN KEY ("workspaceId")
    REFERENCES "Workspace"("id") ON UPDATE CASCADE ON DELETE CASCADE;
  CREATE UNIQUE INDEX "Segment_workspaceId_title_key" ON "Segment"("workspaceId", "title");
  CREATE INDEX "Segment_workspaceId_idx" ON "Segment"("workspaceId");
  CREATE TABLE "Survey" (
    "id" text PRIMARY KEY,
    "workspaceId" text NOT NULL REFERENCES "Workspace"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "segmentId" text REFERENCES "Segment"("id") ON UPDATE CASCADE ON DELETE SET NULL,
    "ownerId" text, "visibilityPending" boolean NOT NULL DEFAULT false
  );
  CREATE TABLE "Response" (
    "id" text PRIMARY KEY, "created_at" timestamp(3), "surveyId" text, "contactId" text, "inviteId" text,
    "distributionId" text
  );
`;

// 30,000 contacts, ids interleaved across workspaces: three large workspaces hold 80%. Four workspaces
// have no contacts: three use contacts in another way and get a directory, one never did and gets none.
export const LARGE_WORKSPACES = ["ws_big_1", "ws_big_2", "ws_big_3"];
export const SEED = `
  INSERT INTO "Organization" VALUES ('org_a', 'Acme'), ('org_b', 'Beta'), ('org_long', 'Long names');
  INSERT INTO "Workspace" VALUES
    ('ws_small_0', 'Small 0', 'org_a'), ('ws_small_1', 'Small 1', 'org_a'), ('ws_small_2', 'Small 2', 'org_a'),
    ('ws_small_3', 'Small 3', 'org_a'), ('ws_small_4', 'Small 4', 'org_a'),
    ('ws_big_1', 'Big 1', 'org_a'), ('ws_big_2', 'Big 2', 'org_a'), ('ws_big_3', 'Big 3', 'org_a'),
    ('ws_empty', 'No contacts', 'org_a'), ('ws_beta', 'Beta', 'org_b'),
    ('ws_custom', 'Custom key', 'org_a'), ('ws_filtered', 'Filtered segment', 'org_a');
  -- Names longer than a directory name may be: two share their first 100 characters, and a third is
  -- exactly those 100 characters, so it keeps them although its id sorts last.
  INSERT INTO "Workspace" ("id", "name", "organizationId", "appSetupCompleted") VALUES
    ('ws_app', 'App set up', 'org_a', true),
    ('ws_long_1', repeat('L', 100) || ' one', 'org_long', true),
    ('ws_long_2', repeat('L', 100) || ' two', 'org_long', true),
    ('ws_long_z', repeat('L', 100), 'org_long', true);
  INSERT INTO "Contact" ("id", "updated_at", "workspaceId")
  SELECT 'c' || lpad(n::text, 8, '0'), now(), CASE
      WHEN n % 10 = 0 THEN 'ws_small_' || ((n / 10) % 5)::text
      WHEN n % 10 = 1 THEN 'ws_beta'
      WHEN n % 10 IN (2, 3, 4) THEN 'ws_big_1'
      WHEN n % 10 IN (5, 6, 7) THEN 'ws_big_2'
      ELSE 'ws_big_3' END
  FROM generate_series(1, 30000) AS n;
  INSERT INTO "ContactAttributeKey" ("id", "updated_at", "type", "key", "workspaceId")
  SELECT 'key_' || w."id" || '_' || k."key", now(), k."type"::"ContactAttributeType", k."key", w."id"
  FROM "Workspace" w
  CROSS JOIN (VALUES ('userId', 'default'), ('email', 'default'), ('plan', 'custom')) AS k("key", "type")
  -- The small workspaces have contacts and nothing else that gives them a directory.
  WHERE k."type" = 'default' OR w."id" LIKE 'ws_big_%' OR w."id" IN ('ws_beta', 'ws_custom');
  INSERT INTO "ContactAttribute" ("id", "attributeKeyId", "contactId", "value")
  SELECT 'attr_' || c."id", 'key_' || c."workspaceId" || '_userId', c."id", 'user-' || c."id" FROM "Contact" c;
  INSERT INTO "Segment" ("id", "updated_at", "title", "isPrivate", "workspaceId") VALUES
    ('seg_public', now(), 'Power users', false, 'ws_small_0'),
    ('seg_private', now(), 'survey_1', true, 'ws_small_0'),
    ('seg_beta', now(), 'Power users', false, 'ws_beta'),
    ('seg_empty', now(), 'Nobody yet', false, 'ws_empty'),
    ('seg_empty_private', now(), 'survey_empty', true, 'ws_empty');
  INSERT INTO "Segment" ("id", "updated_at", "title", "isPrivate", "filters", "workspaceId") VALUES
    ('seg_filtered', now(), 'Admins', false, '[{"id": "f1", "connector": null}]', 'ws_filtered');
  INSERT INTO "Survey" ("id", "workspaceId", "segmentId", "ownerId") VALUES
    ('survey_1', 'ws_small_0', 'seg_private', 'user_1'),
    ('survey_empty', 'ws_empty', 'seg_empty_private', 'user_1');
`;
