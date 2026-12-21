import { describe, expect, test } from "vitest";
import { responseTopicConditionsClash, ruleAddsResponseTopicClash } from "./response-topic-filters";

const TOPIC = "FeedbackRecords.responseTopic";
const SUBTOPIC = "FeedbackRecords.responseSubtopic";
const is = (...values: string[]) => ({ member: TOPIC, operator: "equals", values });
const negative = { member: "FeedbackRecords.sentiment", operator: "equals", values: ["negative"] };

describe("responseTopicConditionsClash", () => {
  test("lets one condition through, with any number of topics", () => {
    expect(responseTopicConditionsClash([])).toBe(false);
    expect(responseTopicConditionsClash(undefined)).toBe(false);
    expect(responseTopicConditionsClash([is("Billing", "Login")])).toBe(false);
  });

  test("refuses two ANDed conditions whose topic lists do not nest", () => {
    expect(responseTopicConditionsClash([is("Payments"), is("Login")])).toBe(true);
    // Overlapping is not enough: a response mentioning Billing and Shipping passes both, no single row does.
    expect(responseTopicConditionsClash([is("Billing", "Login"), is("Login", "Shipping")])).toBe(true);
    // An `and` group is ANDed like the top level.
    expect(responseTopicConditionsClash([{ and: [is("Payments"), negative, is("Login")] }])).toBe(true);
  });

  test("lets conditions through when one's topics are within every other's", () => {
    expect(responseTopicConditionsClash([is("Payments"), is("Payments")])).toBe(false);
    expect(responseTopicConditionsClash([is("Payments", "Login"), is("Payments")])).toBe(false);
    expect(
      responseTopicConditionsClash([is("Billing", "Login"), is("Billing", "Shipping"), is("Billing")])
    ).toBe(false);
  });

  test("compares topic lists as sets, a value listed twice counting once", () => {
    expect(responseTopicConditionsClash([is("Billing", "Login"), is("Billing", "Billing")])).toBe(false);
    expect(responseTopicConditionsClash([is("Login", "Login"), is("Billing", "Billing")])).toBe(true);
  });

  test("judges a nested `and` group together with the conditions around it", () => {
    const group = { and: [is("Billing", "Login"), is("Billing", "Shipping")] };
    // The same three conditions as above, the first two grouped: Billing is within all of them.
    expect(responseTopicConditionsClash([group, is("Billing")])).toBe(false);
    expect(responseTopicConditionsClash([group])).toBe(true);
    expect(responseTopicConditionsClash([{ and: [group, is("Billing")] }])).toBe(false);
  });

  test("lets a Response subtopic condition through beside a Response topic condition naming its topic", () => {
    const subtopic = (...values: string[]) => ({ member: SUBTOPIC, operator: "equals", values });
    expect(responseTopicConditionsClash([is("Billing"), subtopic("Billing › Refunds")])).toBe(false);
    expect(
      responseTopicConditionsClash([is("Billing", "Login"), subtopic("Billing › Refunds", "Login › 2FA")])
    ).toBe(false);
    // Under Billing only by prefix: "Billing plans › Tiers" is not a subtopic of Billing.
    expect(responseTopicConditionsClash([is("Billing"), subtopic("Billing plans › Tiers")])).toBe(true);
  });

  test("refuses a Response subtopic condition beside a Response topic condition missing its topic", () => {
    const subtopic = (...values: string[]) => ({ member: SUBTOPIC, operator: "equals", values });
    // One row is never under Login and in Billing › Refunds.
    expect(responseTopicConditionsClash([is("Login"), subtopic("Billing › Refunds")])).toBe(true);
    // A response mentioning Login › 2FA and Billing passes both for a reader; no single row does.
    expect(responseTopicConditionsClash([is("Billing"), subtopic("Billing › Refunds", "Login › 2FA")])).toBe(
      true
    );
    // Subtopic lists still have to nest among themselves.
    expect(
      responseTopicConditionsClash([
        is("Billing"),
        subtopic("Billing › Refunds"),
        subtopic("Billing › Invoices"),
      ])
    ).toBe(true);
  });

  test("reads an `or` of equals on one field, with or without its notSet, as one list", () => {
    const either = { or: [is("Payments"), is("Login")] };
    const orNoValue = { or: [is("Payments"), { member: TOPIC, operator: "notSet" }] };
    expect(responseTopicConditionsClash([either])).toBe(false);
    expect(responseTopicConditionsClash([either, is("Payments")])).toBe(false);
    // A pick of Payments and "Unclassified" on a chart saved for Payments keeps the Payments rows.
    expect(responseTopicConditionsClash([is("Payments"), orNoValue])).toBe(false);
    expect(responseTopicConditionsClash([is("Login"), orNoValue])).toBe(true);
    expect(responseTopicConditionsClash([either, is("Shipping")])).toBe(true);
  });

  test('reads a Response subtopic pick with "Unclassified" as its list beside the chart\'s topic', () => {
    const subtopicOrNoValue = (...values: string[]) => ({
      or: [
        { member: SUBTOPIC, operator: "equals", values },
        { member: SUBTOPIC, operator: "notSet" },
      ],
    });
    // Payments answers with Refunds or no subtopic: the whole pick applies.
    expect(responseTopicConditionsClash([is("Payments"), subtopicOrNoValue("Payments › Refunds")])).toBe(
      false
    );
    // No Payments answer is in Login › Two-factor, so only the "Unclassified" half could apply.
    expect(responseTopicConditionsClash([is("Payments"), subtopicOrNoValue("Login › Two-factor")])).toBe(
      true
    );
  });

  test("lets any other `or` group through alone, and refuses it ANDed with another condition", () => {
    const mixed = { or: [is("Payments"), { member: SUBTOPIC, operator: "equals", values: ["Login › 2FA"] }] };
    expect(responseTopicConditionsClash([mixed])).toBe(false);
    expect(responseTopicConditionsClash([mixed, is("Payments")])).toBe(true);
    expect(responseTopicConditionsClash([{ or: [is("Payments"), negative] }, is("Login")])).toBe(true);
    // An `or` group without a topic condition is no condition on the topics.
    expect(responseTopicConditionsClash([{ or: [negative, negative] }, is("Login")])).toBe(false);
    // A clash inside an `or` branch is a clash.
    expect(responseTopicConditionsClash([{ or: [{ and: [is("Payments"), is("Login")] }, negative] }])).toBe(
      true
    );
  });

  test("never counts set and notSet, or conditions on other fields", () => {
    const set = { member: TOPIC, operator: "set" };
    const notSet = { member: SUBTOPIC, operator: "notSet" };
    expect(responseTopicConditionsClash([is("Payments"), set, notSet, negative])).toBe(false);
    expect(
      responseTopicConditionsClash([
        { member: "FeedbackRecords.topic", operator: "equals", values: ["Payments"] },
        { member: "FeedbackRecords.topic", operator: "equals", values: ["Login"] },
      ])
    ).toBe(false);
  });

  test("reads a stored query defensively", () => {
    expect(responseTopicConditionsClash([null, "x", 3, { member: TOPIC, values: "Payments" }])).toBe(false);
  });
});

describe("ruleAddsResponseTopicClash", () => {
  test("is true only when the rule makes conditions clash that did not", () => {
    expect(ruleAddsResponseTopicClash([is("Payments")], is("Login"))).toBe(true);
    expect(ruleAddsResponseTopicClash([is("Payments")], is("Payments"))).toBe(false);
    expect(ruleAddsResponseTopicClash([], is("Login"))).toBe(false);
    // Conditions that clash already are not this rule's doing.
    expect(ruleAddsResponseTopicClash([is("Payments"), is("Login")], negative)).toBe(false);
  });
});
