import { describe, expect, test } from "vitest";
import { findByLocalizedLabel, findMatrixRowKey } from "./localized-label";

// "Good" was "Gut" in German before an editor changed it on the live survey (ADR 0069).
const good = { id: "c1", label: { default: "Good", de: "Sehr gut" }, earlierLabels: { de: ["Gut"] } };
const bad = { id: "c2", label: { default: "Bad", de: "Schlecht" } };

describe("findByLocalizedLabel", () => {
  test("an answer given with an earlier text still finds its option", () => {
    expect(findByLocalizedLabel([good, bad], "Gut", "de")?.id).toBe("c1");
  });

  test("an earlier text from another language is found after every current text", () => {
    expect(findByLocalizedLabel([good, bad], "Gut", "fr")?.id).toBe("c1");
  });

  test("a current text wins over an earlier text of another option", () => {
    const renamedToGut = { id: "c3", label: { default: "Okay", de: "Gut" } };
    expect(findByLocalizedLabel([good, renamedToGut], "Gut", "de")?.id).toBe("c3");
  });

  test("an answer matching no current or earlier text finds nothing", () => {
    expect(findByLocalizedLabel([good, bad], "Okay", "de")).toBeUndefined();
  });
});

describe("findMatrixRowKey", () => {
  test("a matrix answer stored under the row's earlier text is still read for that row", () => {
    expect(
      findMatrixRowKey({ default: "Cost", de: "Kosten" }, { Preis: "Gut" }, "de", { de: ["Preis"] })
    ).toBe("Preis");
  });

  test("the current text wins when the answer has both keys", () => {
    expect(
      findMatrixRowKey({ default: "Cost" }, { Price: "Bad", Cost: "Good" }, "default", { default: ["Price"] })
    ).toBe("Cost");
  });
});
