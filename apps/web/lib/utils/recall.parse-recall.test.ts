import "./__mocks__/recall-setup";
import { describe, expect, test, vi } from "vitest";
import { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyRecallItem } from "@formbricks/types/surveys/types";
import {
  RECALL_MAX_INSERTED_LENGTH,
  RECALL_TRUNCATION_MARKER,
  fallbacks,
  headlineToRecall,
  parseRecallInfo,
  parseRecallInfoIntoHtml,
} from "./recall";

describe("recall utility functions", () => {
  describe("headlineToRecall", () => {
    // A replacement string would read `$&` in the fallback as the matched `@Label`.
    test("stores a fallback holding $ patterns as typed", () => {
      const recallItems: TSurveyRecallItem[] = [{ id: "q1", label: "Name", type: "element" }];

      expect(headlineToRecall("Hi @Name", recallItems, { q1: "$& $$" })).toBe(
        "Hi #recall:q1/fallback:$& $$#"
      );
    });

    test("transforms headlines to recall info", () => {
      const text = "What do you think of @Product?";
      const recallItems: TSurveyRecallItem[] = [{ id: "product", label: "Product", type: "element" }];
      const fallbacks: fallbacks = {
        product: "our product",
      };

      const result = headlineToRecall(text, recallItems, fallbacks);
      expect(result).toBe("What do you think of #recall:product/fallback:our product#?");
    });

    test("transforms multiple headlines", () => {
      const text = "Rate @Product made by @Company";
      const recallItems: TSurveyRecallItem[] = [
        { id: "product", label: "Product", type: "element" },
        { id: "company", label: "Company", type: "element" },
      ];
      const fallbacks: fallbacks = {
        product: "our product",
        company: "our company",
      };

      const result = headlineToRecall(text, recallItems, fallbacks);
      expect(result).toBe(
        "Rate #recall:product/fallback:our product# made by #recall:company/fallback:our company#"
      );
    });
  });

  describe("parseRecallInfo", () => {
    // ENG-7933: an answer is data, inserted as typed and never read as a token. Before the fix an answer
    // that recalled its own question was substituted forever. The case that fails fast comes first: a
    // regression of the others hangs the file instead of failing.
    test.each([
      [
        "recalls another answer",
        { q1: "#recall:q2/fallback:#", q2: "secret" },
        "Thanks #recall:q2/fallback:#!",
      ],
      ["recalls its own question", { q1: "#recall:q1/fallback:#" }, "Thanks #recall:q1/fallback:#!"],
      [
        "holds the same token twice",
        { q1: "#recall:q1/fallback:##recall:q1/fallback:#" },
        "Thanks #recall:q1/fallback:##recall:q1/fallback:#!",
      ],
    ])("inserts an answer that %s as typed", (_label, responseData, expected) => {
      expect(parseRecallInfo("Thanks #recall:q1/fallback:there#!", responseData)).toBe(expected);
    });

    test("inserts a token-shaped answer as typed with a slash and escaped", () => {
      const text = "Thanks #recall:q1/fallback:there#!";
      const responseData = { q1: "#recall:q1/fallback:#" };

      expect(parseRecallInfo(text, responseData, undefined, true)).toBe("Thanks #/#recall:q1/fallback:#\\#!");
      expect(
        parseRecallInfo(text, { q1: "<b>#recall:q1/fallback:#</b>" }, {}, false, "en-US", undefined, true)
      ).toBe("Thanks &lt;b&gt;#recall:q1/fallback:#&lt;/b&gt;!");
    });

    test("replaces recall info with response data", () => {
      const text = "Your answer was #recall:q1/fallback:not-provided#";
      const responseData: TResponseData = {
        q1: "Yes definitely",
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("Your answer was Yes definitely");
    });

    test("uses fallback when response data is missing", () => {
      const text = "Your answer was #recall:q1/fallback:notnbspprovided#";
      const responseData: TResponseData = {
        q2: "Some other answer",
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("Your answer was not provided");
    });

    test("formats date values", () => {
      const text = "You joined on #recall:joinDate/fallback:an-unknown-date#";
      const responseData: TResponseData = {
        joinDate: "2023-01-01",
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("You joined on formatted-en-US-iso");
    });

    test("formats legacy date values using the provided locale and stored format", () => {
      const text = "You joined on #recall:joinDate/fallback:an-unknown-date#";
      const responseData: TResponseData = {
        joinDate: "01-02-2023",
      };

      const result = parseRecallInfo(text, responseData, undefined, false, "fr-FR", {
        joinDate: "M-d-y",
      });

      expect(result).toBe("You joined on legacy-fr-FR-M-d-y");
    });

    test("formats array values as comma-separated list", () => {
      const text = "Your selections: #recall:preferences/fallback:none#";
      const responseData: TResponseData = {
        preferences: ["Option A", "Option B", "Option C"],
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("Your selections: Option A, Option B, Option C");
    });

    test("uses variables when available", () => {
      const text = "Welcome back, #recall:username/fallback:user#";
      const variables: TResponseVariables = {
        username: "John Doe",
      };

      const result = parseRecallInfo(text, {}, variables);
      expect(result).toBe("Welcome back, John Doe");
    });

    test("prioritizes variables over response data", () => {
      const text = "Your email is #recall:email/fallback:no-email#";
      const responseData: TResponseData = {
        email: "response@example.com",
      };
      const variables: TResponseVariables = {
        email: "variable@example.com",
      };

      const result = parseRecallInfo(text, responseData, variables);
      expect(result).toBe("Your email is variable@example.com");
    });

    test("handles withSlash parameter", () => {
      const text = "Your name is #recall:name/fallback:anonymous#";
      const variables: TResponseVariables = {
        name: "John Doe",
      };

      const result = parseRecallInfo(text, {}, variables, true);
      expect(result).toBe("Your name is #/John Doe\\#");
    });

    test("handles 'nbsp' in fallback values", () => {
      const text = "Default spacing: #recall:space/fallback:nonnbspbreaking#";

      const result = parseRecallInfo(text);
      expect(result).toBe("Default spacing: non breaking");
    });
  });
});

describe("parseRecallInfo — escapeValues", () => {
  const recall = (id: string) => `#recall:${id}/fallback:none#`;

  // Regression: the recalled value is a respondent's answer, i.e. data, and must never become markup.
  // Sanitizing the combined string afterwards cannot help — an allowlist that legitimately permits
  // `<a href>` in the survey author's body passes an anchor spliced in from an answer just the same.
  test("escapes HTML in a substituted response value when asked to", () => {
    const result = parseRecallInfo(
      `Hi ${recall("q1")}`,
      { q1: '<a href="https://evil.tld">Action required</a>' },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).not.toContain("<a href");
    expect(result).toContain("&lt;a href=&quot;https://evil.tld&quot;&gt;");
  });

  test("escapes the ampersand first so escaping cannot be undone", () => {
    const result = parseRecallInfo(
      recall("q1"),
      { q1: "&lt;script&gt;alert(1)&lt;/script&gt;" },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;");
  });

  // Matrix and address answers arrive as records, which would coerce to "[object Object]" if handed
  // straight to String().
  test("stringifies a record-shaped answer by joining its filled entries", () => {
    const result = parseRecallInfo(
      recall("q1"),
      { q1: { "Row 1": "Yes", "Row 2": "", "Row 3": "No" } },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("Yes, No");
  });

  test("escapes a record-shaped answer's entries too", () => {
    const result = parseRecallInfo(
      recall("q1"),
      { q1: { street: "<script>alert(1)</script>" } },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("leaves the author's surrounding markup untouched", () => {
    const result = parseRecallInfo(
      `<p>Thanks <b>${recall("q1")}</b></p>`,
      { q1: "Ada" },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("<p>Thanks <b>Ada</b></p>");
  });

  // Default stays off: the React callers escape for themselves, so escaping here would double-escape.
  test("does not escape by default", () => {
    const result = parseRecallInfo(recall("q1"), { q1: "5 > 3 & rising" });

    expect(result).toBe("5 > 3 & rising");
  });

  // Regression: stringifyRecallValue used to run only inside the escapeValues branch, so the default
  // path cast a record-shaped answer straight to string and rendered "[object Object]". Every caller
  // outside the follow-up-email flow takes that default. Raised by CodeRabbit on #8681.
  test("stringifies a record-shaped answer on the default (unescaped) path", () => {
    const result = parseRecallInfo(recall("q1"), { q1: { "Row 1": "Yes", "Row 2": "No" } });

    expect(result).not.toContain("[object Object]");
    expect(result).toContain("Yes");
    expect(result).toContain("No");
  });

  test("stringifies a record-shaped answer identically whether or not values are escaped", () => {
    const data = { q1: { "Row 1": "Yes" } };

    const plain = parseRecallInfo(recall("q1"), data);
    const escaped = parseRecallInfo(recall("q1"), data, undefined, false, undefined, undefined, true);

    expect(plain).toBe(escaped);
  });
});

describe("parseRecallInfo output budget (ENG-7940)", () => {
  const token = "#recall:q1/fallback:x#";
  const max = RECALL_MAX_INSERTED_LENGTH;

  test("a value at the budget goes in whole, one past it is cut and marked", () => {
    expect(parseRecallInfo(token, { q1: "a".repeat(max) })).toBe("a".repeat(max));
    expect(parseRecallInfo(token, { q1: "a".repeat(max + 1) })).toBe(
      `${"a".repeat(max)}${RECALL_TRUNCATION_MARKER}`
    );
  });

  test("tokens past the budget get the marker alone, so the output stays bounded however many recall it", () => {
    const answer = "a".repeat(60_000);
    const result = parseRecallInfo(`${token} ${token} ${token}`, { q1: answer });

    expect(result).toBe(
      `${answer} ${"a".repeat(max - answer.length)}${RECALL_TRUNCATION_MARKER} ${RECALL_TRUNCATION_MARKER}`
    );
  });

  test("a 1 MiB answer of quotes recalled 50 times in an escaped email body stays within the budget", () => {
    // The ENG-7940 payload: escaping makes each `"` six characters, so this was 300M characters to sanitize.
    const result = parseRecallInfo(
      token.repeat(50),
      { q1: '"'.repeat(1024 * 1024) },
      {},
      false,
      "en-US",
      undefined,
      true
    );

    expect(result.length).toBeLessThanOrEqual(max + 50 * RECALL_TRUNCATION_MARKER.length);
    expect(result.startsWith("&quot;".repeat(10))).toBe(true);
  });

  test("once the budget is spent, later tokens are the marker without their value being read again", () => {
    // A list answer is joined anew on every read; thousands of tokens over a long one were a long stall.
    const answer = Array.from({ length: max }, () => "a");
    const join = vi.spyOn(Array.prototype, "join");

    const result = parseRecallInfo(token.repeat(1000), { q1: answer });
    const joins = join.mock.calls.length;
    join.mockRestore();

    expect(result.endsWith(RECALL_TRUNCATION_MARKER.repeat(999))).toBe(true);
    expect(joins).toBeLessThan(10);
  });

  test("an unescaped value keeps a `&` near the cut: only escaped text has entities to protect", () => {
    expect(parseRecallInfo(token, { q1: `${"a".repeat(max - 3)}&bcdef` })).toBe(
      `${"a".repeat(max - 3)}&bc${RECALL_TRUNCATION_MARKER}`
    );
  });

  test("an escaped value is never cut inside an entity", () => {
    // 99,998 plain characters leave two for the `&quot;` that follows: it must go whole or not at all.
    const result = parseRecallInfo(
      token,
      { q1: `${"a".repeat(max - 2)}"tail` },
      {},
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe(`${"a".repeat(max - 2)}${RECALL_TRUNCATION_MARKER}`);
  });

  test("a cut never splits a surrogate pair", () => {
    const result = parseRecallInfo(token, { q1: `${"a".repeat(max - 1)}😀tail` });

    expect(result).toBe(`${"a".repeat(max - 1)}${RECALL_TRUNCATION_MARKER}`);
  });

  test("a cut with only a few characters left keeps all of them", () => {
    const result = parseRecallInfo(`#recall:q1/fallback:x##recall:q2/fallback:x#`, {
      q1: "a".repeat(max - 3),
      q2: "bcdefg",
    });

    expect(result).toBe(`${"a".repeat(max - 3)}bcd${RECALL_TRUNCATION_MARKER}`);
  });

  test("a short value recalled many times is inserted every time, slash-wrapped values included", () => {
    expect(parseRecallInfo(`${token}-${token}`, { q1: "Ana" })).toBe("Ana-Ana");
    expect(parseRecallInfo(`${token}-${token}`, { q1: "Ana" }, {}, true)).toBe(String.raw`#/Ana\#-#/Ana\#`);
  });

  test("parseRecallInfoIntoHtml escapes and says whether a value was cut, not whether the budget is full", () => {
    expect(parseRecallInfoIntoHtml(token, { q1: "<b>" }, {}, "en-US")).toEqual({
      html: "&lt;b&gt;",
      truncated: false,
    });
    // Filling the budget exactly cuts nothing.
    expect(parseRecallInfoIntoHtml(token, { q1: "a".repeat(max) }, {}, "en-US").truncated).toBe(false);
    expect(parseRecallInfoIntoHtml(token, { q1: "a".repeat(max + 1) }, {}, "en-US").truncated).toBe(true);
    expect(
      parseRecallInfoIntoHtml(`${token}${token}`, { q1: "a".repeat(max / 2) }, {}, "en-US").truncated
    ).toBe(false);
    // A budget filled exactly cuts nothing, and an empty value after it stays empty.
    expect(
      parseRecallInfoIntoHtml(
        "#recall:q1/fallback:##recall:q2/fallback:#",
        { q1: "a".repeat(max) },
        {},
        "en-US"
      )
    ).toEqual({ html: "a".repeat(max), truncated: false });
    // A value after a full budget is cut even though no earlier value crossed it.
    expect(
      parseRecallInfoIntoHtml(`${token}#recall:q2/fallback:x#`, { q1: "a".repeat(max), q2: "b" }, {}, "en-US")
        .truncated
    ).toBe(true);
  });

  test("each token still takes its own fallback when the answer is missing", () => {
    expect(parseRecallInfo("#recall:q1/fallback:one# #recall:q1/fallback:two#", {})).toBe("one two");
  });
});
