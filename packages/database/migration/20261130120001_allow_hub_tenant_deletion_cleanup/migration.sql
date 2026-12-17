-- Let `DeletionCleanup` hold a `hubTenant` row (ENG-7614): an organisation delete queues one per feedback
-- directory, and such a row has no workspace and no survey.
--
-- `workspaceId` and `surveyId` become nullable, and the CHECKs keep every other kind exactly as strict as
-- before: both set and non-empty, since a storage delete builds its prefix from them. A `hubTenant` row names
-- exactly one tenant and nothing else. Dropping NOT NULL only changes the catalog, so the table is not
-- rewritten or scanned. Every write of the previous release still passes: it never writes this kind.
--
-- The new constraints are added NOT VALID, which still checks every new write, and validated against the
-- existing rows by the next migration, so the check does not hold this transaction's lock. Drop and add share
-- one transaction: there is no moment without the guard. The old shapes are copied unchanged from
-- 20261027120000_allow_response_outcome_deletion_cleanup.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The previous release never reads these columns from a row of the new kind: its drain claims rows with raw
-- SQL and fails a kind it doesn't know (`unknownKind`) before touching them, and its other reads select
-- neither column. Every row it writes still sets both, which the CHECK below keeps required.
-- squawk-ignore ban-drop-not-null
ALTER TABLE "DeletionCleanup" ALTER COLUMN "workspaceId" DROP NOT NULL;
-- squawk-ignore ban-drop-not-null
ALTER TABLE "DeletionCleanup" ALTER COLUMN "surveyId" DROP NOT NULL;

ALTER TABLE "DeletionCleanup" DROP CONSTRAINT IF EXISTS "DeletionCleanup_kind_check";

ALTER TABLE "DeletionCleanup" ADD CONSTRAINT "DeletionCleanup_kind_check" CHECK (
    ("kind" = 'hubSurvey' AND COALESCE(cardinality("responseIds"), 0) = 0 AND COALESCE(cardinality("fileKeys"), 0) = 0)
    OR ("kind" = 'hubResponses' AND COALESCE(cardinality("responseIds"), 0) > 0 AND COALESCE(cardinality("fileKeys"), 0) = 0)
    OR ("kind" = 'hubResponseOutcome' AND COALESCE(cardinality("responseIds"), 0) = 1 AND COALESCE(cardinality("fileKeys"), 0) = 0)
    OR ("kind" = 'storageFiles' AND COALESCE(cardinality("fileKeys"), 0) > 0 AND COALESCE(cardinality("responseIds"), 0) = 0)
    OR ("kind" = 'storageSurveyFolder' AND COALESCE(cardinality("responseIds"), 0) = 0 AND COALESCE(cardinality("fileKeys"), 0) = 0)
    OR ("kind" = 'hubTenant' AND COALESCE(cardinality("tenantIds"), 0) = 1 AND COALESCE(cardinality("responseIds"), 0) = 0 AND COALESCE(cardinality("fileKeys"), 0) = 0)
) NOT VALID;

-- The ids are never empty, and the workspace and survey are set exactly when the kind is not `hubTenant`.
-- Every branch is NULL-safe: each nullable id is tested with IS [NOT] NULL before its length, so the CASE
-- is always true or false, never the NULL a CHECK would let through.
ALTER TABLE "DeletionCleanup" DROP CONSTRAINT IF EXISTS "DeletionCleanup_values_check";

ALTER TABLE "DeletionCleanup" ADD CONSTRAINT "DeletionCleanup_values_check" CHECK (
    "tenantIds" IS NOT NULL AND "responseIds" IS NOT NULL AND "fileKeys" IS NOT NULL
    AND length("organizationId") > 0
    AND CASE
      WHEN "kind" = 'hubTenant' THEN "workspaceId" IS NULL AND "surveyId" IS NULL
      ELSE "workspaceId" IS NOT NULL AND length("workspaceId") > 0
        AND "surveyId" IS NOT NULL AND length("surveyId") > 0
    END
) NOT VALID;

COMMIT;
