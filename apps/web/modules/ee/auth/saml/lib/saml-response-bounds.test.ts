import {
  RESPONSE_HEAD,
  RESPONSE_TAIL,
  b64,
  depth,
  elementCounts,
  groups,
  verboseGroups,
  withinBudget,
} from "./__mocks__/saml-response-bounds-fixtures";
import { describe, expect, test } from "vitest";
import {
  SAML_RESPONSE_MARKUP_BUDGET,
  SAML_RESPONSE_MAX_DEPTH,
  SAML_RESPONSE_MAX_ELEMENTS,
  SAML_RESPONSE_MAX_LENGTH,
  checkSamlResponseBounds,
  measureSamlResponseMarkup,
} from "./saml-response-bounds";

const count = (xml: string) => measureSamlResponseMarkup(b64(xml)).markup;

/** Group values written as AD distinguished names: five `=` of text per group, and no attributes. */
const distinguishedNameGroups = (times: number) =>
  groups("memberOf", "<saml2:AttributeValue>CN=G1,OU=Grp,DC=corp,DC=ex,DC=com</saml2:AttributeValue>", times);

/** The densest honest shape: the shortest group names an IdP could send. */
const tinyGroups = (times: number) =>
  groups("groups", "<saml2:AttributeValue>g</saml2:AttributeValue>", times);

/** What a response has to fit in to reach the parser, as base64 characters. */
const BODY_LIMIT = SAML_RESPONSE_MAX_LENGTH;

describe("measureSamlResponseMarkup", () => {
  test("counts every tag and every attribute", () => {
    // 3 tags (<r, <a, </r) and 2 attributes.
    expect(count('<r><a x="1" y="2"/></r>')).toBe(5);
  });

  test("never counts text, however many = it holds", () => {
    expect(count("<v>CN=G1,OU=Grp,DC=corp,DC=ex,DC=com</v>")).toBe(2);
    expect(count("just text")).toBe(0);
    expect(measureSamlResponseMarkup("").markup).toBe(0);
  });

  test("counts attributes with no value and attributes with no space between them", () => {
    // xmldom builds a node for each, warning rather than refusing.
    expect(count("<a b c d/>")).toBe(4);
    expect(count('<a b=""c=""d=""/>')).toBe(4);
  });

  test("separates attributes on any control byte, as xmldom does", () => {
    // Form feed, vertical tab and NUL separate attributes for xmldom; each becomes an attribute node.
    expect(count("<a\fb\vc\u0000d/>")).toBe(4);
    // U+0080 (C2 80) too: xmldom reads it as a space, so each name after it is another attribute.
    expect(count("<a\u0080b\u0080c/>")).toBe(3);
  });

  test("weighs a < that cannot start an element far above an element", () => {
    // xmldom raises and recovers from an error for each of these, which costs far more than an element.
    expect(count("<r>< </r>")).toBe(18);
    expect(count("<r><0</r>")).toBe(18);
    // A leading `:` and a non-ASCII start are not cheap either. `×` decodes to a character that cannot start a
    // name, so xmldom raises and recovers for each one; a rule that let valid UTF-8 through would miss it.
    expect(count("<r><:a/></r>")).toBe(18);
    expect(count("<r><\u00d7/></r>")).toBe(18);
    expect(
      measureSamlResponseMarkup(
        Buffer.from([0x3c, 0x72, 0x3e, 0x3c, 0xff, 0x30, 0x3c, 0x2f, 0x72, 0x3e]).toString("base64")
      ).markup
    ).toBe(18);
    // A closing tag, comment or processing instruction is still one.
    expect(count("<r></r><!---->")).toBe(3);
  });

  test("reads a quoted value whole, so a > or = inside it is not markup", () => {
    expect(count('<a href="x?y=1&gt;2" title=">">t</a>')).toBe(4);
  });

  test("keeps counting attributes after a quote that never closes", () => {
    expect(count("<a ' b c d/>")).toBe(4);
    expect(count('<a e="1 b c d/>')).toBe(5);
    // A matching quote in a later tag does not end the value early: the scan stops at the next <.
    expect(count("<b ' a1 a2 a3><c '/>")).toBe(5);
  });

  test("tracks how deep elements nest, as xmldom closes them", () => {
    expect(depth("<r><a><b/></a><c></c></r>")).toBe(2);
    // Only `/>` closes a tag, with or without attributes or a quoted value before it.
    expect(depth('<r><a x="1"/><b y="/"/></r>')).toBe(1);
    expect(depth("<r/><r/>")).toBe(0);
    // Prologue, comments and processing instructions open nothing.
    expect(depth('<?xml version="1.0"?><!-- c --><r/>')).toBe(0);
  });

  test("takes a tag it cannot read to its end as open, never as closed", () => {
    // xmldom stops at a quote that never closes, so this only ever over-counts the depth.
    expect(depth("<r><a '/><b '/>")).toBe(3);
    // A tag with no > before the next < is open too.
    expect(depth("<r><a<b/>")).toBe(2);
    // Only a strictly written self-closing tag closes: unquoted values, a space before />, or a stray quote do not.
    expect(depth('<r><a b=c/><a b /><a b="c"/ ></r>')).toBe(4);
  });

  test("ends a comment only after its whole opener, as xmldom does", () => {
    expect(depth("<r><a><!--></a>--></r>")).toBe(2);
    expect(depth("<r><a><!---></a>--></r>")).toBe(2);
    expect(depth("<r><a><![CDATA[]]></a>]]></r>")).toBe(2);
  });

  test("stops at a DOCTYPE or any other declaration and reports it", () => {
    for (const declaration of ['<!DOCTYPE r SYSTEM "x">', '<!ENTITY e "x">', "<![IGNORE[", "<!x>"]) {
      expect(measureSamlResponseMarkup(b64(declaration + "<r/>")).declaration).toBe(true);
    }
    expect(
      measureSamlResponseMarkup(b64('<?xml version="1.0"?><!-- c --><r><![CDATA[x]]></r>')).declaration
    ).toBe(false);
  });

  test("moves the depth for nothing inside comments, CDATA sections or processing instructions", () => {
    expect(depth("<r><!-- <a><b><c> --></r>")).toBe(1);
    expect(depth("<r><![CDATA[<a><b>]]></r>")).toBe(1);
    expect(depth("<?pi <a><b>?><r/>")).toBe(0);
    // Every < inside them still counts toward the markup.
    expect(count("<r><!-- <a><b> --></r>")).toBe(5);
  });

  test("does not let a stray or unmatched </ take the depth below zero", () => {
    expect(depth("</x></x><r><a></a></r>")).toBe(2);
  });

  test("counts each locally capped element by local name, in any namespace or none", () => {
    const xml =
      '<r><Issuer/><ds:Issuer/><x:Signature y="1"></x:Signature><SignedInfo/><ds:SignedInfo/>' +
      "<SignatureMethod/><CanonicalizationMethod/><SignatureValue/><Reference/><KeyInfo/>" +
      "<X509Certificate/><ds:X509Certificate>c</ds:X509Certificate></r>";

    expect(elementCounts(xml)).toEqual({
      Issuer: 2,
      Signature: 1,
      SignedInfo: 2,
      SignatureMethod: 1,
      CanonicalizationMethod: 1,
      SignatureValue: 1,
      Reference: 1,
      KeyInfo: 1,
      X509Certificate: 2,
    });
    // Neighbouring names, other cases, closing tags and text are not these elements: local-name() is exact.
    expect(elementCounts("<r><SignatureValues/><Signatures/><issuer/><SignatureMethodX/></r>")).toEqual({});
    // A prefix that starts with a non-ASCII letter is still a prefix to xmldom and xpath.
    expect(elementCounts('<r xmlns:\u00e9="u"><\u00e9:Issuer/></r>')).toEqual({ Issuer: 1 });
    // xmldom ends a name at U+0080, so the name here is `KeyInfo`.
    expect(elementCounts("<r><KeyInfo\u0080/></r>")).toEqual({ KeyInfo: 1 });
    // xmldom refuses a name with two colons, so counting one costs nothing.
    expect(elementCounts("<a:b:Issuer/>")).toEqual({ Issuer: 1 });
  });

  // A 0x80 byte ends a name only as part of U+0080: in any other character it is a continuation byte xmldom keeps,
  // so the local name after a prefix holding one is what saml20's selects match.
  test("counts an Issuer behind a prefix whose character holds a 0x80 byte, as saml20 reads it", () => {
    expect(elementCounts("<r><a\u0400:Issuer>x</a\u0400:Issuer></r>")).toEqual({ Issuer: 1 });

    const flood = `<r>${"<a\u0400:Issuer/>".repeat(SAML_RESPONSE_MAX_ELEMENTS.Issuer + 1)}</r>`;
    expect(checkSamlResponseBounds(b64(flood))).toMatchObject({
      reason: "elements",
      localName: "Issuer",
      count: SAML_RESPONSE_MAX_ELEMENTS.Issuer + 1,
    });
  });

  test("ends a name at U+0080 inside a prefix, as xmldom does, so no capped local name is read past it", () => {
    expect(elementCounts("<r><a\u0080:Issuer/></r>")).toEqual({});
  });

  test("counts a Signature behind a non-ASCII prefix or ending at U+0080, as xmldom reads the name", () => {
    // A prefix that starts with a non-ASCII letter is still a prefix to xmldom and xpath.
    expect(
      elementCounts('<r xmlns:\u00e9="http://www.w3.org/2000/09/xmldsig#"><\u00e9:Signature/></r>')
    ).toEqual({ Signature: 1 });
    // xmldom ends a name at U+0080, so the name here is `Signature`.
    expect(elementCounts("<r><Signature\u0080/></r>")).toEqual({ Signature: 1 });
    // xmldom refuses a name with two colons, so counting one costs nothing.
    expect(elementCounts("<a:b:Signature/>")).toEqual({ Signature: 1 });
  });

  test("counts only the exact local name, case-sensitively", () => {
    expect(
      elementCounts("<r><ds:SigNature/><ds:SIGNATURE/><ds:Signature/><xSignature/><Signatures/></r>")
    ).toEqual({ Signature: 1 });
  });

  test("counts a Signature inside a comment or CDATA section too, on the safe side, like every other <", () => {
    expect(elementCounts("<r><!--<Signature/>--><![CDATA[<ds:Signature/>]]></r>")).toEqual({ Signature: 2 });
  });

  test("stops reading once a bound is passed", () => {
    const flood = "<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET * 10);
    expect(count(flood)).toBe(SAML_RESPONSE_MARKUP_BUDGET + 1);
    expect(depth("<a>".repeat(SAML_RESPONSE_MAX_DEPTH * 10))).toBe(SAML_RESPONSE_MAX_DEPTH + 1);
    expect(elementCounts("<Issuer/>".repeat(1_000))).toEqual({
      Issuer: SAML_RESPONSE_MAX_ELEMENTS.Issuer + 1,
    });
  });

  test("counts every < inside a comment, CDATA section or processing instruction", () => {
    // Over-counting these rarities is the safe direction; skipping them is how markup gets hidden.
    expect(count("<!-- <x/><y/> --><r/>")).toBe(4);
    expect(count("<r><![CDATA[<d/>]]></r>")).toBe(4);
    expect(count('<?xml version="1.0"?><r/>')).toBe(2);
  });

  test("does not throw on input that is not base64", () => {
    // Buffer's decoder skips what it cannot read, exactly as jackson's does; jackson then rejects it as before.
    expect(() => measureSamlResponseMarkup("%%% not base64 %%%")).not.toThrow();
  });
});

describe("the budget", () => {
  test.each([
    ["1,000 verbose Okta-style groups", verboseGroups(1000)],
    ["2,300 AD distinguished-name groups", distinguishedNameGroups(2300)],
    ["the most minimal group names that fit", tinyGroups(Math.floor((BODY_LIMIT * 0.75) / 49))],
  ])("lets through %s, which fill the body limit", (_name, xml) => {
    expect(b64(xml).length).toBeGreaterThan(200 * 1024);
    // Leave room for the multipart boundary, field names and RelayState that share the body limit.
    expect(b64(xml).length).toBeLessThanOrEqual(BODY_LIMIT - 1024);
    expect(withinBudget(xml)).toBe(true);
  });

  test("allows exactly the budget and refuses one node more", () => {
    const fixed = count(RESPONSE_HEAD + RESPONSE_TAIL);
    const atBudget = RESPONSE_HEAD + "<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET - fixed) + RESPONSE_TAIL;
    const overBudget = RESPONSE_HEAD + "<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET - fixed + 1) + RESPONSE_TAIL;

    expect(count(atBudget)).toBe(SAML_RESPONSE_MARKUP_BUDGET);
    expect(withinBudget(atBudget)).toBe(true);
    expect(withinBudget(overBudget)).toBe(false);
  });

  test("refuses attributes separated by form feeds", () => {
    const attributes = Array.from({ length: SAML_RESPONSE_MARKUP_BUDGET }, (_, i) => `a${i}`).join("\f");

    expect(withinBudget(`<r\f${attributes}></r>`)).toBe(false);
  });

  test("refuses attributes hidden behind a quote that never closes", () => {
    const attributes = Array.from({ length: SAML_RESPONSE_MARKUP_BUDGET }, (_, i) => `a${i}`).join(" ");

    expect(withinBudget(`<r><b ' ${attributes}/></r>`)).toBe(false);
  });

  test("refuses a flood of attributes on a single element", () => {
    const attributes = Array.from({ length: SAML_RESPONSE_MARKUP_BUDGET }, (_, i) => `a${i}=""`).join(" ");

    expect(withinBudget(`<r><a ${attributes}/></r>`)).toBe(false);
  });

  // Malformed XML that xmldom still parses into every element it contains, recovering from each error. A count
  // that followed XML structure saw almost none of these; each one reached the parser at under 10 counted nodes.
  test.each([
    ["a quoted value that never closes", '<r><b a="' + "<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET)],
    [
      "a stray quote after a valueless attribute",
      '<r><b a "' + "<a b c/>".repeat(SAML_RESPONSE_MARKUP_BUDGET / 2) + '"/></r>',
    ],
    [
      "a tag that never closes, then a flood of <0",
      "<r>" + "<0".repeat(SAML_RESPONSE_MARKUP_BUDGET) + "</r>",
    ],
  ])("refuses %s", (_name, xml) => {
    expect(withinBudget(xml)).toBe(false);
  });
  test("refuses attributes separated by U+0080", () => {
    const attributes = Array.from({ length: SAML_RESPONSE_MARKUP_BUDGET }, (_, i) => `a${i}`).join("\u0080");

    expect(withinBudget(`<r\u0080${attributes}></r>`)).toBe(false);
  });
});
