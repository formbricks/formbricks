-- Keep the source-wide scope for current readers. A survey's selection outlives its last element.
BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE TABLE IF NOT EXISTS "FeedbackSourceSurveyScope" (
  "workspaceId" TEXT NOT NULL,
  "feedback_source_id" TEXT NOT NULL,
  "surveyId" TEXT NOT NULL,
  "elementScope" "FeedbackSourceElementScope" NOT NULL DEFAULT 'specific',
  PRIMARY KEY ("workspaceId", "feedback_source_id", "surveyId"),
  FOREIGN KEY ("feedback_source_id", "workspaceId") REFERENCES "FeedbackSource" ("id", "workspaceId")
    ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("surveyId", "workspaceId") REFERENCES "Survey" ("id", "workspaceId")
    ON DELETE CASCADE ON UPDATE CASCADE
);
-- New table. The primary key already covers lookups by workspace and source.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS "FeedbackSourceSurveyScope_surveyId_workspaceId_idx"
  ON "FeedbackSourceSurveyScope" ("surveyId", "workspaceId");

-- Install the bridge before backfill so an old pod can still create a source or add mappings.
-- Process bulk inserts once and never overwrite a survey-specific selection on a later insert.
CREATE OR REPLACE FUNCTION feedback_source_seed_survey_scopes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "FeedbackSourceSurveyScope" ("workspaceId", "feedback_source_id", "surveyId", "elementScope")
  SELECT m."workspaceId", m."feedback_source_id", m."surveyId", s."elementScope"
  FROM (
    SELECT DISTINCT "workspaceId", "feedback_source_id", "surveyId" FROM new_mappings
  ) m
  JOIN "FeedbackSource" s ON (s.id, s."workspaceId") = (m."feedback_source_id", m."workspaceId")
  WHERE s.type = 'formbricks_survey'
    -- Reconciliation can already hold mapping locks. Avoid taking the source lock in reverse
    -- order to a legacy save when the survey already has a selection.
    AND NOT EXISTS (
      SELECT FROM "FeedbackSourceSurveyScope" scope
      WHERE scope."workspaceId" = m."workspaceId" AND scope."feedback_source_id" = m."feedback_source_id"
        AND scope."surveyId" = m."surveyId"
    )
  -- Serialize the first mapping with changes to the parent scope, during concurrent saves.
  FOR SHARE OF s
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

-- A legacy save updates the source before replacing its mappings. Check agreement at that
-- point, before newly added surveys inherit the NEW value. Protect independent selections.
CREATE OR REPLACE FUNCTION feedback_source_inherits_scope(source_row "FeedbackSource") RETURNS boolean
LANGUAGE sql AS $$
  SELECT COALESCE(bool_and(locked."elementScope" = source_row."elementScope"), true)
  FROM (
    SELECT scope."elementScope"
    FROM "FeedbackSourceSurveyScope" scope
    WHERE scope."workspaceId" = source_row."workspaceId" AND scope."feedback_source_id" = source_row.id
      AND EXISTS (
        SELECT FROM "FeedbackSourceFormbricksMapping" m
        WHERE m."workspaceId" = scope."workspaceId" AND m."feedback_source_id" = scope."feedback_source_id"
          AND m."surveyId" = scope."surveyId"
      )
    FOR UPDATE
  ) locked;
$$;

-- Apply the change at commit to the surveys actually saved. A repaired survey can have
-- mappings again by then, while a sibling with no eligible elements retains its selection.
CREATE OR REPLACE FUNCTION feedback_source_sync_survey_scopes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "FeedbackSourceSurveyScope" scope SET "elementScope" = NEW."elementScope"
  WHERE scope."workspaceId" = NEW."workspaceId" AND scope."feedback_source_id" = NEW.id
    AND scope."elementScope" = OLD."elementScope"
    AND EXISTS (
      SELECT FROM "FeedbackSourceFormbricksMapping" m
      WHERE m."workspaceId" = NEW."workspaceId" AND m."feedback_source_id" = NEW.id
        AND m."surveyId" = scope."surveyId"
    );
  RETURN NULL;
END;
$$;

COMMIT;

-- Release the Survey FK lock before the scan. Publish both triggers and the backfill together:
-- no legacy writer can encounter a mapped survey without its scope. Trigger installation
-- briefly holds writes on sources and mappings, but allows reads. Bound lock acquisition.
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $$ BEGIN
  CREATE CONSTRAINT TRIGGER feedback_source_sync_survey_scopes
    AFTER UPDATE OF "elementScope" ON "FeedbackSource"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW.type = 'formbricks_survey' AND NEW."elementScope" <> OLD."elementScope"
      AND feedback_source_inherits_scope(OLD))
    EXECUTE FUNCTION feedback_source_sync_survey_scopes();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE TRIGGER feedback_source_seed_survey_scopes
  AFTER INSERT ON "FeedbackSourceFormbricksMapping"
  REFERENCING NEW TABLE AS new_mappings
  FOR EACH STATEMENT EXECUTE FUNCTION feedback_source_seed_survey_scopes();

INSERT INTO "FeedbackSourceSurveyScope" ("workspaceId", "feedback_source_id", "surveyId", "elementScope")
SELECT m."workspaceId", m."feedback_source_id", m."surveyId", s."elementScope"
FROM (
  SELECT DISTINCT "workspaceId", "feedback_source_id", "surveyId" FROM "FeedbackSourceFormbricksMapping"
) m
JOIN "FeedbackSource" s ON (s.id, s."workspaceId") = (m."feedback_source_id", m."workspaceId")
JOIN "Survey" survey ON (survey.id, survey."workspaceId") = (m."surveyId", m."workspaceId")
WHERE s.type = 'formbricks_survey'
-- Skip surveys deleted while the migration was acquiring locks.
FOR KEY SHARE OF survey
ON CONFLICT DO NOTHING;

COMMIT;
