import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * Keeps en-US labels in sentence case (docs/agents/ui-components.md, Rules: Wording). A short label, two to
 * six words that don't end a sentence, may capitalize a word after its first only when the word is listed
 * below: a brand or product, a plan or role name, a GLOSSARY.md term that is capitalized as a name
 * ("Embedded Data", "Knowledge Graph"), a named UI item quoted in a label ("Back", "Set value"), or a score
 * name. Acronyms (NPS, API) always pass. Survey template content (`templates.*`) and respondent-facing text
 * (`s.*`) are the survey's own words, not app labels, so they are left out.
 *
 * A new label that fails here is Title Case: write it in sentence case. When the capital is right (a new
 * brand or glossary name), add the word to ALLOWED_CAPITALIZED_WORDS.
 */

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EN_US = path.join(WEB_ROOT, "locales/en-US.json");

const ALLOWED_CAPITALIZED_WORDS = new Set([
  // Brands, products, places and people's titles
  "Airtable",
  "Android",
  "Apple",
  "AzureAD",
  "Discord",
  "European",
  "Excel",
  "Formbricks",
  "Frankfurt",
  "Germany",
  "GitHub",
  "Google",
  "Internet",
  "Microsoft",
  "Northwind",
  "Notion",
  "OAuth",
  "OpenID",
  "Sheet",
  "Sheets",
  "Slack",
  "Western",
  "YouTube",
  "Zapier",
  "Make",
  "Web",
  // Plans, roles, editions and legal documents
  "Free",
  "Lite",
  "Manager",
  "Policy",
  "Pro",
  "Service",
  "Suite",
  "Power",
  // GLOSSARY.md terms capitalized as names
  "Creatives",
  "Dashboard",
  "Data",
  "Dataset",
  "Datasets",
  "Embedded",
  "Feedback",
  "Graph",
  "Graphs",
  "Knowledge",
  "Pop-up",
  "Pop-ups",
  "Records",
  "Recall",
  "Secret",
  "Subtopic",
  "Subtopics",
  "Topic",
  "Topics",
  "Variable",
  "Variables",
  "Viewer",
  "Viewer's",
  "Viewers",
  "Webhook",
  "Workflows",
  // Named UI items quoted in a label: buttons, steps, statuses, tabs, options
  "Back",
  "Closed",
  "Continue",
  "Default",
  "Draft",
  "Else",
  "Ending",
  "Enter",
  "Flow",
  "If",
  "Low",
  "Open",
  "Other",
  "Restricted",
  "Set",
  "Switch",
  "Then",
  "Welcome",
  "Enrollment",
  "Install",
  "Learn",
  "Give",
  "Tag",
  "Survey",
  "Surveys",
  "Organization",
  "None",
  "No",
  "Extra",
  "External",
  "Unavailable",
  "Clicked",
  "Date",
  "Dec",
  "Light",
  "Native",
  "Fully",
  "Single-select",
  "Multi-select",
  "SDKs",
  "URLs",
  // Score and sentiment names
  "Anger",
  "Average",
  "Detractors",
  "Disgust",
  "Dissatisfied",
  "Fear",
  "Joy",
  "Mixed",
  "Negative",
  "Net",
  "Net-Promoter-Score",
  "Neutral",
  "Passives",
  "Positive",
  "Promoter",
  "Promoters",
  "Sadness",
  "Satisfied",
  "Score",
  "Surprise",
  "Very",
]);

const flatten = (value: unknown, prefix = ""): [string, string][] =>
  typeof value === "string"
    ? [[prefix, value]]
    : Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
        flatten(child, prefix ? `${prefix}.${key}` : key)
      );

/** The words after the first that start with a capital, ignoring placeholders and acronyms. */
const innerCapitals = (label: string): string[] => {
  const words = label.replaceAll(/\{\{.*?\}\}|\{.*?\}/g, "").match(/[A-Za-z][\w'’-]*/g) ?? [];
  if (words.length < 2 || words.length > 6 || /[.?!:]\s*$/.test(label)) return [];
  return words
    .slice(1)
    .filter((word) => /^[A-Z]/.test(word) && word !== word.toUpperCase() && !/\d/.test(word));
};

describe("en-US labels", () => {
  const labels = flatten(JSON.parse(readFileSync(EN_US, "utf8")) as unknown).filter(
    ([key]) => !key.startsWith("templates.") && !key.startsWith("s.")
  );

  test("are sentence case, apart from listed names", () => {
    const titleCase = labels
      .map(([key, label]) => ({ key, label, words: innerCapitals(label) }))
      .filter(({ words }) => words.some((word) => !ALLOWED_CAPITALIZED_WORDS.has(word)))
      .map(({ key, label }) => `${key}: "${label}"`);
    expect(titleCase).toEqual([]);
  });

  test("the allowed words are still in use", () => {
    const used = new Set(labels.flatMap(([, label]) => innerCapitals(label)));
    expect([...ALLOWED_CAPITALIZED_WORDS].filter((word) => !used.has(word))).toEqual([]);
  });
});
