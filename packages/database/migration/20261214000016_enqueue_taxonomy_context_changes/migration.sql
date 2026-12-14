BEGIN;
SET LOCAL lock_timeout = '1s';
CREATE OR REPLACE FUNCTION taxonomy_context_request(dataset_id TEXT, graph_id TEXT, graph_revision INTEGER)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO "TaxonomyContextDelivery" ("feedbackDirectoryId", "desiredGraphId", "desiredGraphRevision")
  VALUES (dataset_id, graph_id, graph_revision)
  ON CONFLICT ("feedbackDirectoryId") DO UPDATE SET
    "desiredVersion" = "TaxonomyContextDelivery"."desiredVersion" + 1,
    "desiredGraphId" = EXCLUDED."desiredGraphId", "desiredGraphRevision" = EXCLUDED."desiredGraphRevision",
    "attempts" = 0, "nextAttemptAt" = CURRENT_TIMESTAMP, "lastFailureCategory" = NULL,
    "correlationId" = gen_random_uuid()::text, "updatedAt" = CURRENT_TIMESTAMP
  WHERE ("TaxonomyContextDelivery"."desiredGraphId", "TaxonomyContextDelivery"."desiredGraphRevision")
    IS DISTINCT FROM (EXCLUDED."desiredGraphId", EXCLUDED."desiredGraphRevision");
$$;
CREATE OR REPLACE FUNCTION taxonomy_context_dataset_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE graph_revision INTEGER;
BEGIN
  SELECT "revision" INTO STRICT graph_revision FROM "KnowledgeGraph"
    WHERE "id" = NEW."knowledgeGraphId" AND "organizationId" = NEW."organizationId";
  PERFORM taxonomy_context_request(NEW."id", NEW."knowledgeGraphId", graph_revision);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS taxonomy_context_dataset_changed ON "FeedbackDirectory";
CREATE TRIGGER taxonomy_context_dataset_changed AFTER INSERT OR UPDATE OF "knowledgeGraphId" ON "FeedbackDirectory"
  FOR EACH ROW EXECUTE FUNCTION taxonomy_context_dataset_changed();
CREATE OR REPLACE FUNCTION taxonomy_context_graph_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."revision" IS DISTINCT FROM OLD."revision" THEN
    PERFORM taxonomy_context_request(d."id", NEW."id", NEW."revision")
      FROM "FeedbackDirectory" d WHERE d."knowledgeGraphId" = NEW."id" AND d."organizationId" = NEW."organizationId"
      ORDER BY d."id";
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS taxonomy_context_graph_changed ON "KnowledgeGraph";
CREATE TRIGGER taxonomy_context_graph_changed AFTER UPDATE OF "revision" ON "KnowledgeGraph"
  FOR EACH ROW EXECUTE FUNCTION taxonomy_context_graph_changed();
COMMIT;
