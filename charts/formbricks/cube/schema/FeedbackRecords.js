// This schema maps to the `feedback_records` table owned by the Formbricks Hub Postgres.
// If the Hub changes column names or types, this schema must be updated to match.
//
// Compiled once per Feedback Dataset and embedded-data key set (cube.js `contextToAppId`): the dataset's
// keys arrive in the signed token and each becomes one `ed_<slug>_<hash>` dimension, with hidden `edc_`
// (equals) and `edn_` (number) twins. A dataset without keys compiles exactly the plain model. The helpers
// live in cube.js, as non-enumerable exports.
const {
  ANSWER_FILTER_ALIAS_COUNT,
  getEmbeddedContainmentSql,
  getEmbeddedDimensionSpecs,
  toSafeNumericSql,
} = require("/cube/conf/cube.js");

// Every code point JavaScript's `String.prototype.trim()` removes. A Dashboard Viewer's attribute value is
// trimmed with it (apps/web `normalizeMemberAttributeValue`, and the claim's values in cube.js), so the
// normalized twin below strips the same set, not only the ASCII spaces SQL `TRIM` removes: a value stored
// with a non-breaking space (U+00A0) around it then still matches.
const JS_TRIM_WHITESPACE_CODE_POINTS = [
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004,
  0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
// Built with chr() so the SQL holds no raw control characters, backslashes or `?`.
const JS_TRIM_WHITESPACE_SQL = JS_TRIM_WHITESPACE_CODE_POINTS.map((codePoint) => `chr(${codePoint})`).join(
  " || "
);
const trimLikeJavaScript = (sql) => `BTRIM(${sql}, ${JS_TRIM_WHITESPACE_SQL})`;

asyncModule(async () => {
  const embeddedSpecs = getEmbeddedDimensionSpecs(COMPILE_CONTEXT);

  const embeddedDimensions = {};
  for (const spec of embeddedSpecs) {
    embeddedDimensions[spec.name] = {
      sql: (CUBE) => `${CUBE}.${spec.valueSql}`,
      type: `string`,
      title: spec.key,
      description: `Embedded data: ${spec.key}`,
      meta: { embeddedDataKey: spec.key },
    };
    // `equals` filters are moved onto this twin by queryRewrite; its containment predicate is in `sql`.
    embeddedDimensions[spec.equalsName] = {
      sql: (CUBE) => `${CUBE}.${spec.valueSql}`,
      type: `string`,
      shown: false,
    };
    // The key's value lowercased and trimmed: what a Dashboard Viewer access condition matches on (ADR-0061).
    embeddedDimensions[spec.normalizedName] = {
      sql: (CUBE) => `LOWER(${trimLikeJavaScript(`${CUBE}.${spec.valueSql}`)})`,
      type: `string`,
      shown: false,
    };
    // The key's value as a number, NULL where it is not one: what a dashboard's "> 10" on the key compares.
    embeddedDimensions[spec.numberName] = {
      sql: (CUBE) => toSafeNumericSql(`${CUBE}.${spec.valueSql}`),
      type: `number`,
      shown: false,
    };
  }

  cube(`FeedbackRecords`, {
    // Each `equals` filter on an embedded key also narrows the scan with a containment predicate a GIN
    // index on `metadata->'embedded_data'` can serve. A filter FILTER_PARAMS cannot place (one nested
    // under `or`) renders `1 = 1`, never a wrong narrowing: the filter itself still applies.
    sql: (FILTER_PARAMS) => {
      const predicates = embeddedSpecs.map((spec) =>
        FILTER_PARAMS.FeedbackRecords[spec.equalsName].filter((...values) =>
          getEmbeddedContainmentSql(spec.keyLiteral, values)
        )
      );
      return predicates.length > 0
        ? `SELECT * FROM feedback_records WHERE ${predicates.join(" AND ")}`
        : `SELECT * FROM feedback_records`;
    },

    // One AnswerFilterN join per answer rule, written out because Cube reads a join's target
    // from the template. The tenant is part of the key, so a submission id never reaches another tenant.
    // ANSWER_FILTER_ALIAS_COUNT in cube.js is how many there are; a test keeps the two equal.
    joins: {
      AnswerFilter1: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter1}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter1}.submission_id`,
      },
      AnswerFilter2: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter2}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter2}.submission_id`,
      },
      AnswerFilter3: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter3}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter3}.submission_id`,
      },
      AnswerFilter4: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter4}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter4}.submission_id`,
      },
      AnswerFilter5: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter5}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter5}.submission_id`,
      },
      AnswerFilter6: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter6}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter6}.submission_id`,
      },
      AnswerFilter7: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter7}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter7}.submission_id`,
      },
      AnswerFilter8: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter8}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter8}.submission_id`,
      },
      AnswerFilter9: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter9}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter9}.submission_id`,
      },
      AnswerFilter10: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter10}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter10}.submission_id`,
      },
      AnswerFilter11: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter11}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter11}.submission_id`,
      },
      AnswerFilter12: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter12}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter12}.submission_id`,
      },
      AnswerFilter13: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter13}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter13}.submission_id`,
      },
      AnswerFilter14: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter14}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter14}.submission_id`,
      },
      AnswerFilter15: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter15}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter15}.submission_id`,
      },
      AnswerFilter16: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter16}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter16}.submission_id`,
      },
      AnswerFilter17: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter17}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter17}.submission_id`,
      },
      AnswerFilter18: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter18}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter18}.submission_id`,
      },
      AnswerFilter19: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter19}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter19}.submission_id`,
      },
      AnswerFilter20: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter20}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter20}.submission_id`,
      },
      AnswerFilter21: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter21}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter21}.submission_id`,
      },
      AnswerFilter22: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter22}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter22}.submission_id`,
      },
      AnswerFilter23: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter23}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter23}.submission_id`,
      },
      AnswerFilter24: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter24}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter24}.submission_id`,
      },
      AnswerFilter25: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${AnswerFilter25}.tenant_id AND ${CUBE}.submission_id = ${AnswerFilter25}.submission_id`,
      },
      // The record's own current topic: at most one row per record (see RecordTopic below).
      RecordTopic: {
        relationship: `one_to_one`,
        sql: `${CUBE}.tenant_id = ${RecordTopic}.tenant_id AND ${CUBE}.id = ${RecordTopic}.feedback_record_id`,
      },
      // The current topics of the classified answers in the same response: one row per answer, so Cube
      // counts each record once per topic, as it does for the AnswerFilter joins.
      ResponseTopic: {
        relationship: `one_to_many`,
        sql: `${CUBE}.tenant_id = ${ResponseTopic}.tenant_id AND ${CUBE}.submission_id = ${ResponseTopic}.submission_id`,
      },
    },

    measures: {
      count: {
        type: `count`,
        description: `Total number of feedback records`,
      },

      uniqueRespondents: {
        type: `countDistinct`,
        sql: `${CUBE}.user_id`,
        description: `Unique identified people who gave feedback, deduplicated by person — one respondent answering 3 questions counts once. Anonymous feedback (no identified respondent) isn't counted here, even though it counts as a Feedback Record.`,
      },

      uniqueResponses: {
        type: `countDistinct`,
        sql: `${CUBE}.submission_id`,
        description: `Unique survey submissions, deduplicated by submission — one respondent submitting twice counts twice`,
      },

      // The three NPS buckets must partition every non-null value_number, so that
      // promoterCount + passiveCount + detractorCount always equals the number of answered NPS
      // records. value_number is an unbounded numeric, so the buckets are half-open ranges rather
      // than the BETWEEN ranges the 0-10 scale suggests: a 6.5 used to fall in no bucket at all
      // while still counting in npsScore's denominator, silently dragging the score toward 0.
      promoterCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 9` }],
        description: `Number of NPS promoters (score >= 9; NPS scale is 0-10)`,
      },

      detractorCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'nps' AND ${CUBE}.value_number < 7` }],
        description: `Number of NPS detractors (score < 7; NPS scale is 0-10)`,
      },

      passiveCount: {
        type: `count`,
        filters: [
          { sql: `${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 7 AND ${CUBE}.value_number < 9` },
        ],
        description: `Number of NPS passives (score >= 7 and < 9; NPS scale is 0-10)`,
      },

      npsCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL` }],
        description: `Answered NPS responses (field_type = 'nps' with a numeric value). The denominator of npsScore.`,
      },

      npsScore: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                (COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 9 THEN 1 END)::numeric -
                 COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number < 7 THEN 1 END)::numeric)
                / COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Net Promoter Score: ((Promoters - Detractors) / Answered NPS responses) * 100. NULL when there are no answered NPS responses.`,
      },

      // The shares of the three buckets above in the answered responses, 0-100 (ENG-8561). Same half-open
      // ranges as the counts, so the three always add up to 100.
      npsPromoterPercent: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 9 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Share of answered NPS responses scoring 9–10. NULL when there are no answered NPS responses.`,
      },

      npsPassivePercent: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 7 AND ${CUBE}.value_number < 9 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Share of answered NPS responses scoring 7–8. NULL when there are no answered NPS responses.`,
      },

      npsDetractorPercent: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number < 7 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Share of answered NPS responses scoring 0–6. NULL when there are no answered NPS responses.`,
      },

      npsAverage: {
        type: `avg`,
        sql: `${CUBE}.value_number`,
        filters: [{ sql: `${CUBE}.field_type = 'nps'` }],
        description: `Average NPS rating (0-10)`,
      },

      csatCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL` }],
        description: `Number of answered CSAT responses (dismissed responses excluded).`,
      },

      // Same partition rule as the NPS buckets above: satisfied + neutral + dissatisfied always
      // equals the number of answered CSAT records, for any non-null value_number.
      csatSatisfiedCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 4` }],
        description: `Number of satisfied CSAT responses (score >= 4; CSAT scale is 1-5)`,
      },

      csatDissatisfiedCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'csat' AND ${CUBE}.value_number < 3` }],
        description: `Number of dissatisfied CSAT responses (score < 3; CSAT scale is 1-5)`,
      },

      csatNeutralCount: {
        type: `count`,
        filters: [
          { sql: `${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 3 AND ${CUBE}.value_number < 4` },
        ],
        description: `Number of neutral CSAT responses (score >= 3 and < 4; CSAT scale is 1-5)`,
      },

      csatScore: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 4 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `CSAT Score: % of answered CSAT responses scoring >= 4 (CSAT scale is 1-5). NULL when there are no answered CSAT responses.`,
      },

      csatSatisfiedPercent: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 4 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Share of answered CSAT responses scoring 4–5. NULL when there are no answered CSAT responses.`,
      },

      csatNeutralPercent: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 3 AND ${CUBE}.value_number < 4 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Share of answered CSAT responses scoring 3. NULL when there are no answered CSAT responses.`,
      },

      csatDissatisfiedPercent: {
        type: `number`,
        sql: `
          CASE
            WHEN COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END) = 0 THEN NULL
            ELSE ROUND(
              (
                COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number < 3 THEN 1 END)::numeric
                / COUNT(CASE WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number IS NOT NULL THEN 1 END)::numeric
              ) * 100,
              2
            )
          END
        `,
        description: `Share of answered CSAT responses scoring 1–2. NULL when there are no answered CSAT responses.`,
      },

      csatAverage: {
        type: `avg`,
        sql: `${CUBE}.value_number`,
        filters: [{ sql: `${CUBE}.field_type = 'csat'` }],
        description: `Average CSAT rating (1-5)`,
      },

      cesCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'ces' AND ${CUBE}.value_number IS NOT NULL` }],
        description: `Number of answered CES responses (dismissed responses excluded).`,
      },

      cesAverage: {
        type: `avg`,
        sql: `${CUBE}.value_number`,
        filters: [{ sql: `${CUBE}.field_type = 'ces'` }],
        description: `Average CES rating (scale is 1-5 or 1-7 depending on the question)`,
      },

      ratingCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.field_type = 'rating' AND ${CUBE}.value_number IS NOT NULL` }],
        description: `Number of answered rating responses (dismissed responses excluded).`,
      },

      ratingAverage: {
        type: `avg`,
        sql: `${CUBE}.value_number`,
        filters: [{ sql: `${CUBE}.field_type = 'rating'` }],
        description: `Average rating value (scale depends on the question, e.g. 1-5 or 1-10)`,
      },

      sentimentAverage: {
        type: `avg`,
        sql: `${CUBE}.sentiment_score`,
        description: `Average sentiment score (-1 to 1, negative to positive). Only enriched records count; "mixed" records score near 0 and are included.`,
      },

      // Emotion counts: a record carries 0..6 emotions (multi-label), so these
      // counts are not mutually exclusive and can sum to more than the record count.
      joyCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.emotions @> ARRAY['joy']::text[]` }],
        description: `Number of feedback records tagged with the "joy" emotion`,
      },

      angerCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.emotions @> ARRAY['anger']::text[]` }],
        description: `Number of feedback records tagged with the "anger" emotion`,
      },

      sadnessCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.emotions @> ARRAY['sadness']::text[]` }],
        description: `Number of feedback records tagged with the "sadness" emotion`,
      },

      fearCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.emotions @> ARRAY['fear']::text[]` }],
        description: `Number of feedback records tagged with the "fear" emotion`,
      },

      surpriseCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.emotions @> ARRAY['surprise']::text[]` }],
        description: `Number of feedback records tagged with the "surprise" emotion`,
      },

      disgustCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.emotions @> ARRAY['disgust']::text[]` }],
        description: `Number of feedback records tagged with the "disgust" emotion`,
      },

      // Sentiment label counts: sentiment is a single-value column (not multi-label), so unlike the
      // emotion counts these ARE mutually exclusive — they partition the enriched records and sum to
      // the enriched record count. NULL (not-yet-enriched) records fall into none of them.
      veryNegativeCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.sentiment = 'very_negative'` }],
        description: `Number of feedback records with "very_negative" sentiment`,
      },

      negativeCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.sentiment = 'negative'` }],
        description: `Number of feedback records with "negative" sentiment`,
      },

      neutralCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.sentiment = 'neutral'` }],
        description: `Number of feedback records with "neutral" sentiment`,
      },

      positiveCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.sentiment = 'positive'` }],
        description: `Number of feedback records with "positive" sentiment`,
      },

      veryPositiveCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.sentiment = 'very_positive'` }],
        description: `Number of feedback records with "very_positive" sentiment`,
      },

      mixedCount: {
        type: `count`,
        filters: [{ sql: `${CUBE}.sentiment = 'mixed'` }],
        description: `Number of feedback records with "mixed" sentiment`,
      },
    },

    dimensions: {
      id: {
        sql: `id`,
        type: `string`,
        primaryKey: true,
      },

      sourceType: {
        sql: `source_type`,
        type: `string`,
        description: `Source type of the feedback (e.g., nps_campaign, survey)`,
      },

      sourceName: {
        sql: `source_name`,
        type: `string`,
        description: `Human-readable name of the source`,
      },

      sourceId: {
        sql: `source_id`,
        type: `string`,
        description: `Stable id of the source (e.g. the survey id). Group/filter to disambiguate sources with the same name.`,
      },

      fieldType: {
        sql: `field_type`,
        type: `string`,
        description: `Type of feedback field (e.g., nps, text, rating)`,
      },

      fieldLabel: {
        sql: `field_label`,
        type: `string`,
        description: `Human-readable label of the question/field (e.g., "How satisfied are you with support?")`,
      },

      fieldId: {
        sql: `field_id`,
        type: `string`,
        description: `Stable identifier of the question/field (the source survey element id). Unlike fieldLabel it does not change across languages or when the label is edited, so group/filter by this to keep identical or translated labels as one question.`,
      },

      fieldGroupLabel: {
        sql: `field_group_label`,
        type: `string`,
        description: `Label of the parent composite question for matrix/ranking rows`,
      },

      language: {
        sql: `language`,
        type: `string`,
        description: `Response language code (e.g., "en", "de"). NULL when language is "default".`,
      },

      // ── Response context (ENG-1554 metadata) ──────────────────────────────────
      // Projections of the allowlisted keys `HUB_METADATA_FIELDS`
      // (apps/web/lib/feedback-source/response-metadata.ts) writes onto every record of a
      // submission. `metadata` is a free-form jsonb column that the public API, CSV import and MCP
      // can also fill, so the two non-text dimensions read their value through a CASE that yields
      // NULL for anything unparseable: a bare cast fails the whole query on a single malformed row.
      // Records ingested before those keys existed carry no metadata and read as NULL here.
      metadataSource: {
        sql: `${CUBE}.metadata->>'source'`,
        type: `string`,
        description: `Channel the response came in through (e.g. link, app, email). Distinct from sourceType, which names the system the record came from (formbricks_survey, csv).`,
      },

      metadataUrl: {
        sql: `${CUBE}.metadata->>'url'`,
        type: `string`,
        description: `Page the survey was answered on, reduced to origin + path — the query string and any personal-link token are stripped at ingestion. High cardinality: one bucket per path.`,
      },

      metadataBrowser: {
        sql: `${CUBE}.metadata->>'browser'`,
        type: `string`,
        description: `Browser reported by the respondent's user agent (e.g. Chrome, Safari)`,
      },

      metadataOs: {
        sql: `${CUBE}.metadata->>'os'`,
        type: `string`,
        description: `Operating system reported by the respondent's user agent (e.g. macOS, Android)`,
      },

      metadataDevice: {
        sql: `${CUBE}.metadata->>'device'`,
        type: `string`,
        description: `Device class reported by the respondent's user agent (e.g. desktop, mobile)`,
      },

      metadataCountry: {
        sql: `${CUBE}.metadata->>'country'`,
        type: `string`,
        description: `Country the response was collected from, as resolved at collection time`,
      },

      metadataAction: {
        sql: `${CUBE}.metadata->>'action'`,
        type: `string`,
        description: `Name of the action that triggered the survey. App surveys only; NULL for link surveys.`,
      },

      metadataFinished: {
        // LOWER on the extracted text rather than a jsonb_typeof check: a boolean stored as jsonb
        // renders as 'true'/'false' here anyway, and this also accepts the string form a CSV or API
        // writer can put in the same key. Anything else is NULL rather than a failed cast.
        sql: `
          CASE
            WHEN LOWER(${CUBE}.metadata->>'finished') IN ('true', 'false')
              THEN LOWER(${CUBE}.metadata->>'finished')::boolean
          END
        `,
        type: `boolean`,
        description: `Whether the respondent completed the survey. Live ingestion runs on responseFinished only, so this is true for everything except records from a historical import run over all responses.`,
      },

      metadataDurationSeconds: {
        // The regex accepts both a jsonb number (rendered '42' / '42.5' by ->>) and the string form;
        // everything else, including exponent notation, reads as no value instead of failing the cast.
        // The digit counts are the cast guard, not cosmetic: an unbounded run of digits still matches
        // "a number" but overflows double precision (400 nines) or underflows it (400 zeros after the
        // point), and either raises 22003 for the whole query rather than nulling that one row. 15
        // integer digits sit far inside the type's range and a duration in seconds never approaches
        // them — ingestion clamps its own at a week.
        //
        // \A and \Z, not ^ and $, and that is load-bearing. Cube splices a dimension's SQL into its
        // filter templates with String.prototype.replace, where this string is the REPLACEMENT
        // argument — so a trailing `$'` is not a literal, it is the "everything after the match"
        // token. Ending the pattern in `)?$'` made `set` / `notSet` on this dimension expand into
        // the middle of the string literal and come back as HTTP 400. The Postgres string anchors
        // carry no meaning to `replace` and match identically here.
        sql: `
          CASE
            WHEN ${CUBE}.metadata->>'duration_seconds' ~ '\\A-?[0-9]{1,15}(\\.[0-9]{1,6})?\\Z'
              THEN (${CUBE}.metadata->>'duration_seconds')::double precision
          END
        `,
        type: `number`,
        description: `Seconds the respondent took to complete the survey. A response-level value repeated on every record of the submission, so an average across records is weighted by question count.`,
      },

      metadataEndingId: {
        sql: `${CUBE}.metadata->>'ending_id'`,
        type: `string`,
        description: `Id of the ending the respondent reached — the branch they came out of. Stored as the id, not the ending's text.`,
      },

      metadataSurveyType: {
        sql: `${CUBE}.metadata->>'survey_type'`,
        type: `string`,
        description: `Type of the survey the response came from (link, app, website). Distinct from sourceType, which names the ingesting system.`,
      },

      // ── Hub enrichment fields ─────────────────────────────────────────────────
      // Server-generated by the Hub enrichment workers (migrations 014/015); NULL
      // until a record is enriched. Values are machine-generated lowercase tokens.
      sentiment: {
        sql: `sentiment`,
        type: `string`,
        description: `Sentiment label from Hub enrichment: very_negative, negative, neutral, positive, very_positive, or mixed. NULL until enriched.`,
      },

      sentimentScore: {
        sql: `sentiment_score`,
        type: `number`,
        description: `Signed sentiment polarity score (-1 to 1), set together with the sentiment label. NULL until enriched.`,
      },

      emotions: {
        sql: `ARRAY_TO_STRING(${CUBE}.emotions, ', ')`,
        type: `string`,
        description: `Detected emotions as a comma-separated multi-label set from: joy, anger, sadness, fear, surprise, disgust. NULL when not enriched or no emotion was detected. Filter a single emotion with "contains".`,
      },

      // ── Current taxonomy topics ───────────────────────────────────────────────
      // Read from Hub's taxonomy_current_record_topics view (Hub 0.15.0, migrations 030 to 033) when the
      // chart is queried, so renames, removals and a newly activated run show up with nothing to sync.
      // NULL for records with no current topic, outliers included. The view gives a record one topic: an
      // answer assigned to several gets the one Hub picks for it.
      topic: {
        sql: `${RecordTopic.topic}`,
        type: `string`,
        description: `Current level-1 topic of this record in the dataset's active taxonomy. Only classified open-text records have one; NULL otherwise.`,
      },

      subtopic: {
        sql: `${RecordTopic.subtopic}`,
        type: `string`,
        description: `Current level-2 subtopic of this record, written "Topic › Subtopic". NULL when the record has no current topic, or its topic has no level below it.`,
      },

      responseTopic: {
        sql: `${ResponseTopic.topic}`,
        type: `string`,
        description: `Current level-1 topics of the classified open-text answers in the same response. A response with answers in two topics counts once under each.`,
      },

      responseSubtopic: {
        sql: `${ResponseTopic.subtopic}`,
        type: `string`,
        description: `Current level-2 subtopics of the classified open-text answers in the same response, written "Topic › Subtopic". An answer whose topic has no level below it has no subtopic, so its response also counts under the empty value.`,
      },

      collectedAt: {
        sql: `collected_at`,
        type: `time`,
        description: `Timestamp when the feedback was collected`,
      },

      createdAt: {
        sql: `created_at`,
        type: `time`,
        description: `Timestamp when the feedback record was created in Hub`,
      },

      updatedAt: {
        sql: `updated_at`,
        type: `time`,
        description: `Timestamp when the feedback record was last updated in Hub`,
      },

      valueNumber: {
        sql: `value_number`,
        type: `number`,
        description: `Numeric answer value (NPS 0-10, CSAT 1-5, CES 1-5 or 1-7, rating, generic number). Pair with a fieldType filter to keep scales consistent.`,
      },

      // Each arm is the verbatim filter of the matching *Count bucket measure above, so a band and
      // its bucket count can never disagree (schema-definition.test.ts compares them textually).
      valueBand: {
        sql: `CASE
          WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 9 THEN 'promoter'
          WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number >= 7 AND ${CUBE}.value_number < 9 THEN 'passive'
          WHEN ${CUBE}.field_type = 'nps' AND ${CUBE}.value_number < 7 THEN 'detractor'
          WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 4 THEN 'satisfied'
          WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number >= 3 AND ${CUBE}.value_number < 4 THEN 'neutral'
          WHEN ${CUBE}.field_type = 'csat' AND ${CUBE}.value_number < 3 THEN 'dissatisfied'
          ELSE NULL
        END`,
        type: `string`,
        description: `Named band of a numeric answer, derived from field_type and value_number: nps → promoter (9–10), passive (7–8), detractor (0–6); csat → satisfied (4–5), neutral (3), dissatisfied (1–2). NULL for every other field type and for unanswered records.`,
      },

      valueText: {
        sql: `value_text`,
        type: `string`,
        description: `Text answer value (open text, or the label of a multiple-choice/categorical answer). Buckets by the exact text, so a translated label, an edited label or a free-text 'other' answer each becomes its own bucket — for choice questions prefer valueId. Pair with a fieldType filter to keep types consistent.`,
      },

      valueId: {
        sql: `value_id`,
        type: `string`,
        description: `Recommended for single-select and multi-select answers: the stable option id keeps one option in one bucket across languages, after a label edit, and for free-text 'other' answers. Charts show the option's label, not the id.`,
      },

      valueBoolean: {
        sql: `value_boolean`,
        type: `boolean`,
        description: `Boolean answer value (yes/no questions). Pair with a fieldType filter.`,
      },

      valueDate: {
        sql: `value_date`,
        type: `time`,
        description: `Date answer value (e.g., "preferred meeting date"). Pair with a fieldType filter.`,
      },

      responseId: {
        sql: `submission_id`,
        type: `string`,
        description: `Unique identifier linking related feedback records (submission_id in Hub)`,
      },

      userId: {
        sql: `user_id`,
        type: `string`,
        description: `Identifier of the user who provided feedback`,
      },

      // Every embedded-data key a record carries, one row per key (a set-returning function). Only the
      // app's key discovery reads it, grouped and counted, to rank a dataset's keys by frequency.
      embeddedDataKey: {
        sql: `jsonb_object_keys(CASE WHEN jsonb_typeof(${CUBE}.metadata->'embedded_data') = 'object' THEN ${CUBE}.metadata->'embedded_data' END)`,
        type: `string`,
        public: true,
      },

      tenantId: {
        sql: `tenant_id`,
        type: `string`,
        description: `Tenant ID linking to FeedbackDirectory`,
      },

      // ── Normalized (LOWER+TRIM) companions ────────────────────────────────────
      // Hidden helper dimensions for case- and whitespace-insensitive EXACT matching.
      // The Cube queryRewrite (docker/cube/cube.js) transparently swaps a user's
      // `equals`/`notEquals` filter on the visible dimension to its *Normalized
      // companion (and lowercases/trims the value), so exact-match filtering is not
      // defeated by casing/whitespace drift in human-entered source/field text. The
      // visible dimensions above are left untouched for grouping and display.
      // Keep this set in sync with CASE_INSENSITIVE_EQUALS_DIMENSIONS in cube.js.
      sourceTypeNormalized: {
        sql: `LOWER(TRIM(source_type))`,
        type: `string`,
        shown: false,
      },

      sourceNameNormalized: {
        sql: `LOWER(TRIM(source_name))`,
        type: `string`,
        shown: false,
      },

      fieldTypeNormalized: {
        // field_type is a Postgres enum (field_type_enum); TRIM/LOWER only accept text, so cast
        // first (btrim(field_type_enum) does not exist). The other companions are text columns.
        sql: `LOWER(TRIM(field_type::text))`,
        type: `string`,
        shown: false,
      },

      fieldLabelNormalized: {
        sql: `LOWER(TRIM(field_label))`,
        type: `string`,
        shown: false,
      },

      fieldGroupLabelNormalized: {
        sql: `LOWER(TRIM(field_group_label))`,
        type: `string`,
        shown: false,
      },

      languageNormalized: {
        sql: `LOWER(TRIM(language))`,
        type: `string`,
        shown: false,
      },

      valueTextNormalized: {
        sql: `LOWER(TRIM(value_text))`,
        type: `string`,
        shown: false,
      },

      // Response-context companions. Only the values a person, a user agent or an importing client
      // supplies get one; metadataEndingId and metadataSurveyType are values this product generates,
      // so they cannot drift in casing. metadataUrl is excluded for a different reason: scheme and
      // host are case-insensitive but the path is not, so folding case there would make /Foo and /foo
      // the same bucket for an exact filter when they are two different pages.
      metadataSourceNormalized: {
        sql: `LOWER(TRIM(${CUBE}.metadata->>'source'))`,
        type: `string`,
        shown: false,
      },

      metadataBrowserNormalized: {
        sql: `LOWER(TRIM(${CUBE}.metadata->>'browser'))`,
        type: `string`,
        shown: false,
      },

      metadataOsNormalized: {
        sql: `LOWER(TRIM(${CUBE}.metadata->>'os'))`,
        type: `string`,
        shown: false,
      },

      metadataDeviceNormalized: {
        sql: `LOWER(TRIM(${CUBE}.metadata->>'device'))`,
        type: `string`,
        shown: false,
      },

      metadataCountryNormalized: {
        sql: `LOWER(TRIM(${CUBE}.metadata->>'country'))`,
        type: `string`,
        shown: false,
      },

      metadataActionNormalized: {
        sql: `LOWER(TRIM(${CUBE}.metadata->>'action'))`,
        type: `string`,
        shown: false,
      },

      ...embeddedDimensions,
    },
  });
});

// The rows an answer rule tests: the same Feedback Records, joined on the submission. Only queryRewrite
// writes these members (cube.js); a caller naming one is refused.
for (let index = 1; index <= ANSWER_FILTER_ALIAS_COUNT; index += 1) {
  cube(`AnswerFilter${index}`, {
    sql: `SELECT id, tenant_id, submission_id, field_id, field_group_id, value_id, value_number FROM feedback_records`,

    dimensions: {
      id: { sql: `id`, type: `string`, primaryKey: true, shown: false },
      fieldId: { sql: `field_id`, type: `string`, shown: false },
      fieldGroupId: { sql: `field_group_id`, type: `string`, shown: false },
      valueId: { sql: `value_id`, type: `string`, shown: false },
      valueNumber: { sql: `value_number`, type: `number`, shown: false },
    },
  });
}

// Each record's current topic in its dataset's active directory taxonomy, from Hub's
// taxonomy_current_record_topics view: at most one row per record. Outliers ("Uncategorized
// Feedback") are left out, so they read as no topic. RecordTopic joins a record to its own row;
// ResponseTopic joins it to the rows of every answer in its response. Only the FeedbackRecords topic
// dimensions read these members, and queryRewrite refuses a caller naming one (cube.js), since the
// tenant filter is only added for FeedbackRecords.
const TOPIC_VIEW_SQL = `SELECT tenant_id, feedback_record_id, submission_id, topic_label, subtopic_label FROM taxonomy_current_record_topics WHERE NOT is_outlier`;

for (const name of [`RecordTopic`, `ResponseTopic`]) {
  cube(name, {
    sql: TOPIC_VIEW_SQL,

    dimensions: {
      feedbackRecordId: { sql: `feedback_record_id`, type: `string`, primaryKey: true, shown: false },
      topic: { sql: `topic_label`, type: `string`, shown: false },
      // Cube prefixes a bare column with the cube's alias, but not an expression. Both cubes select the
      // same columns, so a query joining both would find an unqualified topic_label ambiguous.
      subtopic: {
        sql: `${CUBE}.topic_label || ' › ' || ${CUBE}.subtopic_label`,
        type: `string`,
        shown: false,
      },
    },
  });
}
