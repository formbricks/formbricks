import { describe, expect, test } from "vitest";
import { type BulkCsvRow, parseMemberCsv } from "./parse-member-csv";

/** The cells under the file's own headers: what the preview, the plan and the invite rows read. */
const cellsUnderHeaders = (text: string) => {
  const parsed = parseMemberCsv(text);
  if (!parsed.ok) return parsed;
  const rows = parsed.rows.map((row: BulkCsvRow) =>
    Object.fromEntries(
      parsed.headers.filter((header) => row[header] !== undefined).map((header) => [header, row[header]])
    )
  );
  return { ok: true, headers: parsed.headers, rows };
};

const NAME = "Full Name";
const EMAIL = "Email Address";

describe("parseMemberCsv", () => {
  test.each([
    {
      name: "a plain comma-separated file",
      text: `${NAME},${EMAIL}\nAnna,anna@example.com\n`,
      headers: [NAME, EMAIL],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "CRLF line endings, no line break at the end",
      text: `${NAME},${EMAIL}\r\nAnna,anna@example.com\r\nBen,ben@example.com`,
      headers: [NAME, EMAIL],
      rows: [
        { [NAME]: "Anna", [EMAIL]: "anna@example.com" },
        { [NAME]: "Ben", [EMAIL]: "ben@example.com" },
      ],
    },
    {
      name: "CR line endings",
      text: `${NAME},${EMAIL}\rAnna,anna@example.com\rBen,ben@example.com`,
      headers: [NAME, EMAIL],
      rows: [
        { [NAME]: "Anna", [EMAIL]: "anna@example.com" },
        { [NAME]: "Ben", [EMAIL]: "ben@example.com" },
      ],
    },
    {
      name: "a quoted cell with a comma, doubled quotes and a line break",
      text: `${NAME},${EMAIL},Teams\n"Smith, Anna ""AJ""\nsecond",anna@example.com,"Sales|Ops"\n`,
      headers: [NAME, EMAIL, "Teams"],
      rows: [{ [NAME]: 'Smith, Anna "AJ"\nsecond', [EMAIL]: "anna@example.com", Teams: "Sales|Ops" }],
    },
    {
      name: "a quote inside an unquoted cell is kept as text",
      text: `${NAME},${EMAIL}\nAn"na,anna@example.com\n`,
      headers: [NAME, EMAIL],
      rows: [{ [NAME]: 'An"na', [EMAIL]: "anna@example.com" }],
    },
    {
      name: "empty lines anywhere are skipped",
      text: `${NAME},${EMAIL}\n\nAnna,anna@example.com\n\n\nBen,ben@example.com\n\n`,
      headers: [NAME, EMAIL],
      rows: [
        { [NAME]: "Anna", [EMAIL]: "anna@example.com" },
        { [NAME]: "Ben", [EMAIL]: "ben@example.com" },
      ],
    },
    {
      name: "a line of bare delimiters is a row of empty cells",
      text: `${NAME},${EMAIL}\n,\nAnna,anna@example.com\n`,
      headers: [NAME, EMAIL],
      rows: [
        { [NAME]: "", [EMAIL]: "" },
        { [NAME]: "Anna", [EMAIL]: "anna@example.com" },
      ],
    },
    {
      name: "a trailing delimiter adds an empty-named column",
      text: `${NAME},${EMAIL},\nAnna,anna@example.com,\n`,
      headers: [NAME, EMAIL, ""],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com", "": "" }],
    },
    {
      name: "an empty header cell in the middle",
      text: `${NAME},,${EMAIL}\nAnna,x,anna@example.com\n`,
      headers: [NAME, "", EMAIL],
      rows: [{ [NAME]: "Anna", "": "x", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "semicolons, as a German or French Excel saves it, with commas inside cells",
      text: `${NAME};${EMAIL};Teams\nAnna;anna@example.com;Sales,Ops\n"Doe, Ben";ben@example.com;\n`,
      headers: [NAME, EMAIL, "Teams"],
      rows: [
        { [NAME]: "Anna", [EMAIL]: "anna@example.com", Teams: "Sales,Ops" },
        { [NAME]: "Doe, Ben", [EMAIL]: "ben@example.com", Teams: "" },
      ],
    },
    {
      name: "tabs",
      text: `${NAME}\t${EMAIL}\nAnna\tanna@example.com\n`,
      headers: [NAME, EMAIL],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "pipes",
      text: `${NAME}|${EMAIL}\nAnna|anna@example.com\n`,
      headers: [NAME, EMAIL],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "a byte order mark is not part of the first header",
      text: `\uFEFF${NAME},${EMAIL}\nAnna,anna@example.com\n`,
      headers: [NAME, EMAIL],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "spaces around headers and cells are kept",
      text: ` ${NAME} , ${EMAIL} \n Anna , anna@example.com \n`,
      headers: [` ${NAME} `, ` ${EMAIL} `],
      rows: [{ [` ${NAME} `]: " Anna ", [` ${EMAIL} `]: " anna@example.com " }],
    },
    {
      name: "a row with too few cells leaves the missing ones out",
      text: `${NAME},${EMAIL},Teams\nAnna,anna@example.com\n`,
      headers: [NAME, EMAIL, "Teams"],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "a row with too many cells keeps the ones under a header",
      text: `${NAME},${EMAIL}\nAnna,anna@example.com,extra,more\n`,
      headers: [NAME, EMAIL],
      rows: [{ [NAME]: "Anna", [EMAIL]: "anna@example.com" }],
    },
    {
      name: "a repeated header is renamed, so neither column is lost",
      text: `email,email,email_1,${NAME}\na@x.com,b@x.com,c@x.com,Anna\n`,
      headers: ["email", "email_2", "email_1", NAME],
      rows: [{ email: "a@x.com", email_2: "b@x.com", email_1: "c@x.com", [NAME]: "Anna" }],
    },
    {
      name: "a header with no rows",
      text: `${NAME},${EMAIL}\n`,
      headers: [NAME, EMAIL],
      rows: [],
    },
  ])("reads $name", ({ text, headers, rows }) => {
    expect(cellsUnderHeaders(text)).toEqual({ ok: true, headers, rows });
  });

  test.each([
    { name: "a quote that is never closed", text: `${NAME},${EMAIL}\n"Anna,anna@example.com\n` },
    { name: "an empty file", text: "" },
    { name: "a file with one column, whose delimiter cannot be told", text: `${EMAIL}\na@x.com\nb@x.com\n` },
    {
      name: "a line of only spaces that breaks the column count",
      text: `${NAME},${EMAIL}\n   \nAnna,anna@example.com\n`,
    },
  ])("refuses $name", ({ text }) => {
    expect(parseMemberCsv(text)).toEqual({ ok: false });
  });
});
