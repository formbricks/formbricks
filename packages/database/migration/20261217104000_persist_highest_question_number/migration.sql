BEGIN;
SET LOCAL lock_timeout = '1s';

-- Match fillMissingCodes, including its cap. Bound the significant digits before casting so even
-- an oversized custom code cannot overflow. Legacy questions only count when there are no blocks.
CREATE OR REPLACE FUNCTION survey_max_question_number(blocks jsonb[], questions jsonb)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(MAX(n), 0)::integer
  FROM (
    SELECT substring(element->>'code' FROM '^[qQ]0*([0-9]{1,10})$')::bigint AS n
    FROM unnest(CASE WHEN cardinality(blocks) > 0 THEN blocks
                     ELSE ARRAY[jsonb_build_object('elements', questions)] END) AS block
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(block->'elements') = 'array' THEN block->'elements' ELSE '[]' END
    ) AS element
  ) AS codes
  WHERE n <= 1000000000;
$$;

CREATE OR REPLACE FUNCTION survey_question_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."highestQuestionNumber" := survey_max_question_number(NEW.blocks, NEW.questions);
  IF TG_OP = 'UPDATE' THEN
    -- OLD is the row locked by this write. Until initialization reaches it, its last code
    -- may still exist only in the document that this very save is replacing.
    NEW."highestQuestionNumber" := GREATEST(NEW."highestQuestionNumber", OLD."highestQuestionNumber",
      CASE WHEN OLD."highestQuestionNumber" = 0
            AND (OLD.blocks IS DISTINCT FROM NEW.blocks OR OLD.questions IS DISTINCT FROM NEW.questions)
           THEN survey_max_question_number(OLD.blocks, OLD.questions) END);
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE "Survey" ADD COLUMN IF NOT EXISTS "highestQuestionNumber" INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER IF EXISTS survey_question_number ON "Survey";
CREATE TRIGGER survey_question_number BEFORE INSERT OR UPDATE OF blocks, questions, "highestQuestionNumber"
  ON "Survey" FOR EACH ROW EXECUTE FUNCTION survey_question_number();
COMMIT;
