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

  test("a translation wins over another option's default text standing in for a blank one", () => {
    const blankInGerman = { id: "a", label: { default: "Old", de: "" } };
    const oldInGerman = { id: "b", label: { default: "B", de: "Old" } };
    expect(findByLocalizedLabel([blankInGerman, oldInGerman], "Old", "de")?.id).toBe("b");
    expect(findByLocalizedLabel([blankInGerman, oldInGerman], "Old", "default")?.id).toBe("a");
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
      { id: "c6", label: { default: "Old", de: "" } },
      { id: "c7", label: { default: "B", de: "Old" } },
    ];
    const values = [
      ...["Good", "Gut", "Sehr gut", "Bad", "Schlecht", "Okay", "Rot", "Red", "Drehung", "Nope"],
      ...["Old", "B"],
    ];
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
    expect(matrixRowKeysOf(rows, { B: "No" }, "default")).toEqual(new Map([[rows[1], "B"]]));
    expect(matrixRowKeysOf(rows, { B: "No" }, "de")).toEqual(new Map([[rows[0], "B"]]));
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
    expect(matrixRowKeysOf(rows, { Service: "Good" }, "de")).toEqual(new Map([[rows[1], "Service"]]));
    expect(matrixRowKeysOf(rows, { Service: "Good" }, "default")).toEqual(new Map([[rows[0], "Service"]]));
  });

  test("rows that share an id keep a cell each", () => {
    const rows = [
      { id: "x", label: { default: "A" } },
      { id: "x", label: { default: "B" } },
    ];
    expect(matrixRowKeysOf(rows, { A: "Yes", B: "No" }, "default")).toEqual(
      new Map([
        [rows[0], "A"],
        [rows[1], "B"],
      ])
    );
  });

  test("a row answered before it was renamed keeps its answer", () => {
    const rows = [
      { id: "price", label: { default: "Cost", de: "Kosten" }, earlierLabels: { de: ["Preis"] } },
    ];
    expect(matrixRowKeysOf(rows, { Preis: "Gut" }, "de")).toEqual(new Map([[rows[0], "Preis"]]));
  });
});
