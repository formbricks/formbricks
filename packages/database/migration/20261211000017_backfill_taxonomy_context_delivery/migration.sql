-- Separate from DDL: do not hold source-table DDL locks while walking existing datasets.
INSERT INTO "TaxonomyContextDelivery" ("feedbackDirectoryId", "desiredGraphId", "desiredGraphRevision")
SELECT d."id", d."knowledgeGraphId", g."revision" FROM "FeedbackDirectory" d
JOIN "KnowledgeGraph" g ON g."id" = d."knowledgeGraphId" AND g."organizationId" = d."organizationId"
ORDER BY d."id"
ON CONFLICT ("feedbackDirectoryId") DO NOTHING;
