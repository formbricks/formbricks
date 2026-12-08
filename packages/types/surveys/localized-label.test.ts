import { describe, expect, test } from "vitest";
import {
  findByLocalizedLabel,
  findMatrixRowKey,
  localizedLabelIndex,
  matrixRowKeysOf,
} from "./localized-label";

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

describe("localizedLabelIndex", () => {
  test("finds what findByLocalizedLabel finds, in every language", () => {
    const items = [
      good,
      bad,
      { id: "c3", label: { default: "Okay", de: "Gut" } },
      { id: "c4", label: { default: "Rot", de: "Drehung" }, earlierLabels: { default: ["Good"] } },
      { id: "c5", label: { default: "Red", de: "Rot" }, earlierLabels: { de: ["Schlecht"] } },
    ];
    const values = ["Good", "Gut", "Sehr gut", "Bad", "Schlecht", "Okay", "Rot", "Red", "Drehung", "Nope"];
    for (const language of ["default", "de", "fr"]) {
      const find = localizedLabelIndex(items, language);
      for (const value of values) {
        expect(find(value)?.id, `${value} in ${language}`).toBe(
          findByLocalizedLabel(items, value, language)?.id
        );
      }
    }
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

describe("matrixRowKeysOf", () => {
  test("a key belongs to the row it names in the response language, not to every row that has it", () => {
    const rows = [
      { id: "a", label: { default: "A", de: "B" } },
      { id: "b", label: { default: "B", de: "A" } },
    ];
    expect(matrixRowKeysOf(rows, { B: "No" }, "default")).toEqual(new Map([["b", "B"]]));
    expect(matrixRowKeysOf(rows, { B: "No" }, "de")).toEqual(new Map([["a", "B"]]));
  });

  test("one row's earlier text does not read another row's answer", () => {
    const rows = [
      {
        id: "support",
        label: { default: "Support", de: "Unterstützung" },
        earlierLabels: { default: ["Service"] },
      },
      { id: "help", label: { default: "Help", de: "Service" } },
    ];
    expect(matrixRowKeysOf(rows, { Service: "Good" }, "de")).toEqual(new Map([["help", "Service"]]));
    expect(matrixRowKeysOf(rows, { Service: "Good" }, "default")).toEqual(new Map([["support", "Service"]]));
  });

  test("a row answered before it was renamed keeps its answer", () => {
    const rows = [
      { id: "price", label: { default: "Cost", de: "Kosten" }, earlierLabels: { de: ["Preis"] } },
    ];
    expect(matrixRowKeysOf(rows, { Preis: "Gut" }, "de")).toEqual(new Map([["price", "Preis"]]));
  });
});
