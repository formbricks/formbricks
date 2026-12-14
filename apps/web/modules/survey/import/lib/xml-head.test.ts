import { describe, expect, test } from "vitest";
import { closeXmlElements, xmlBeforeElement } from "./xml-head";

describe("xmlBeforeElement", () => {
  const sheet =
    '<worksheet><sheetData><row r="1"/><row r="2"><c/></row><rowBreaks/><row r="3"/></sheetData></worksheet>';

  test("cuts before the element at the index, counting neither longer names nor end tags", () => {
    expect(xmlBeforeElement(sheet, "row", 2)).toEqual({
      head: '<worksheet><sheetData><row r="1"/><row r="2"><c/></row><rowBreaks/>',
      cut: true,
    });
  });

  test("returns the whole text when it holds no more elements than the index", () => {
    expect(xmlBeforeElement(sheet, "row", 3)).toEqual({ head: sheet, cut: false });
  });

  test("counts prefixed start tags", () => {
    expect(xmlBeforeElement("<x:sst><x:si/><x:si/></x:sst>", "si", 1)).toEqual({
      head: "<x:sst><x:si/>",
      cut: true,
    });
  });
});

describe("closeXmlElements", () => {
  test("closes the open elements innermost first, with their prefixes", () => {
    expect(closeXmlElements('<x:worksheet a="1"><x:sheetData><x:row/>', ["worksheet", "sheetData"])).toBe(
      '<x:worksheet a="1"><x:sheetData><x:row/></x:sheetData></x:worksheet>'
    );
  });

  test("skips an element the head never opened", () => {
    expect(closeXmlElements("<sst>", ["sst", "missing"])).toBe("<sst></sst>");
  });
});
