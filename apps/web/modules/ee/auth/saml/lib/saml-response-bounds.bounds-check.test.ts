import {
  b64,
  depth,
  elementCounts,
  verboseGroups,
  withinBudget,
} from "./__mocks__/saml-response-bounds-fixtures";
import { describe, expect, test, vi } from "vitest";
import {
  SAML_RESPONSE_MARKUP_BUDGET,
  SAML_RESPONSE_MAX_DEPTH,
  SAML_RESPONSE_MAX_ELEMENTS,
  SAML_RESPONSE_MAX_LENGTH,
  checkDecryptedSamlResponseBounds,
  checkSamlResponseBounds,
} from "./saml-response-bounds";

/** A signed response and an encrypted assertion as ADFS writes them: the deepest shapes a real IdP sends. */
const SIGNATURE = `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:SignedInfo><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/><ds:Reference URI="#_abc"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"><ec:InclusiveNamespaces xmlns:ec="http://www.w3.org/2001/10/xml-exc-c14n#" PrefixList="xs"/></ds:Transform></ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><ds:DigestValue>abc=</ds:DigestValue></ds:Reference></ds:SignedInfo><ds:SignatureValue>
abc=</ds:SignatureValue><KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>MIIC</ds:X509Certificate></ds:X509Data></KeyInfo></ds:Signature>`;
const ENCRYPTED_ASSERTION = `<EncryptedAssertion><xenc:EncryptedData Type="http://www.w3.org/2001/04/xmlenc#Element" xmlns:xenc="http://www.w3.org/2001/04/xmlenc#"><xenc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc" /><KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><e:EncryptedKey xmlns:e="http://www.w3.org/2001/04/xmlenc#"><e:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p"><DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1" /></e:EncryptionMethod><KeyInfo><ds:X509Data xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509IssuerSerial><ds:X509IssuerName>CN=x</ds:X509IssuerName><ds:X509SerialNumber>1</ds:X509SerialNumber></ds:X509IssuerSerial></ds:X509Data></KeyInfo><e:CipherData><e:CipherValue>abc</e:CipherValue></e:CipherData></e:EncryptedKey></KeyInfo><xenc:CipherData><xenc:CipherValue>abc</xenc:CipherValue></xenc:CipherData></xenc:EncryptedData></EncryptedAssertion>`;
const SIGNED_ASSERTION = `<Assertion ID="_abc" IssueInstant="2026-01-01T00:00:00Z" Version="2.0" xmlns="urn:oasis:names:tc:SAML:2.0:assertion"><Issuer>http://adfs/</Issuer>${SIGNATURE}<Subject><NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">a@b</NameID><SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><SubjectConfirmationData InResponseTo="_x" NotOnOrAfter="2026" Recipient="https://x/api/auth/saml/callback" /></SubjectConfirmation></Subject><Conditions NotBefore="a" NotOnOrAfter="b"><AudienceRestriction><Audience>https://saml.formbricks.com</Audience></AudienceRestriction></Conditions><AttributeStatement><Attribute Name="email"><AttributeValue>a@b</AttributeValue></Attribute></AttributeStatement><AuthnStatement AuthnInstant="x" SessionIndex="_y"><AuthnContext><AuthnContextClassRef>urn:federation:authentication:windows</AuthnContextClassRef></AuthnContext></AuthnStatement></Assertion>`;
const SIGNED_RESPONSE_HEAD = `<?xml version="1.0" encoding="UTF-8"?><samlp:Response ID="_r" Version="2.0" IssueInstant="x" Destination="https://x" Consent="urn:oasis:names:tc:SAML:2.0:consent:unspecified" InResponseTo="_x" xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"><Issuer xmlns="urn:oasis:names:tc:SAML:2.0:assertion">http://adfs/</Issuer>${SIGNATURE}<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success" /></samlp:Status>`;

/**
 * `checkSamlResponseBounds` on `xml`, counting the bytes of the decoded response the measure reads: one per
 * index read, the span each `indexOf` scans, the source span of each `compare`, and the range of each
 * `toString`. `Buffer.from` hands the measure a Proxy around the real decoded buffer. Any other access
 * throws, so a rewrite that reads the buffer some other way fails here instead of reading uncounted.
 */
const checkCountingBytesRead = (xml: string) => {
  const base64 = b64(xml);
  const decoded = Buffer.from(base64, "base64");
  let bytesRead = 0;
  const counted = new Proxy(decoded, {
    get: (target, key) => {
      if (typeof key === "string" && /^\d+$/.test(key)) {
        bytesRead += 1;
        return target[Number(key)];
      }
      switch (key) {
        case "length":
          return target.length;
        case "indexOf":
          return (value: string | number, byteOffset = 0) => {
            const at = target.indexOf(value, byteOffset);
            const width = typeof value === "number" ? 1 : Buffer.byteLength(value);
            bytesRead += (at === -1 ? target.length : at + width) - byteOffset;
            return at;
          };
        case "compare":
          return (other: Uint8Array, targetStart: number, targetEnd: number, start: number, end: number) => {
            bytesRead += end - start;
            return target.compare(other, targetStart, targetEnd, start, end);
          };
        case "toString":
          return (encoding: BufferEncoding, start: number, end: number) => {
            bytesRead += Math.min(end, target.length) - start;
            return target.toString(encoding, start, end);
          };
        default:
          throw new Error(`the measure read the response through ${String(key)}, which this count misses`);
      }
    },
  });
  const from = vi.spyOn(Buffer, "from").mockImplementationOnce(() => counted);
  try {
    const refusal = checkSamlResponseBounds(base64);
    expect(from).toHaveBeenCalledWith(base64, "base64");
    return { refusal, bytesRead, decodedLength: decoded.length };
  } finally {
    from.mockRestore();
  }
};

/**
 * Most bytes the measure may read per byte of the response. Measured at 7.8 for the `CanonicalizationMethodx` flood
 * below and 6.5 for the colon-free one: each tag is read by the next-`<` search, its name, the colon search, the
 * capped-name compares, the attribute count and the self-closing check, each within the tag. A colon search that ran
 * on into the document reads it once per tag instead: ~10^9 bytes for these floods, against ~2x10^5 here.
 */
const BYTES_READ_PER_BYTE = 10;

describe("checkSamlResponseBounds", () => {
  test.each([
    [
      "a signed response with a signed assertion",
      SIGNED_RESPONSE_HEAD + SIGNED_ASSERTION + "</samlp:Response>",
      { Issuer: 2, Signature: 2, SignedInfo: 2, Reference: 2, KeyInfo: 2, X509Certificate: 2 },
    ],
    [
      "a signed response with an encrypted assertion",
      SIGNED_RESPONSE_HEAD + ENCRYPTED_ASSERTION + "</samlp:Response>",
      { Issuer: 1, Signature: 1, SignedInfo: 1, Reference: 1, KeyInfo: 3, X509Certificate: 1 },
    ],
  ])("lets through %s, nested well under the depth cap", (_name, xml, expectedElements) => {
    expect(depth(xml)).toBeLessThanOrEqual(10);
    expect(elementCounts(xml)).toMatchObject(expectedElements);
    expect(checkSamlResponseBounds(b64(xml))).toBeNull();
  });

  test("refuses a response longer than the cap before reading it, whatever it holds", () => {
    const text = "a".repeat(SAML_RESPONSE_MAX_LENGTH);
    expect(checkSamlResponseBounds(text)).toBeNull();
    expect(checkSamlResponseBounds(text + "a")).toEqual({
      reason: "length",
      length: SAML_RESPONSE_MAX_LENGTH + 1,
    });
  });

  test("allows the depth cap and refuses one level more", () => {
    const nested = (levels: number) => "<a>".repeat(levels) + "</a>".repeat(levels);

    expect(withinBudget(nested(SAML_RESPONSE_MAX_DEPTH))).toBe(true);
    expect(checkSamlResponseBounds(b64(nested(SAML_RESPONSE_MAX_DEPTH + 1)))).toMatchObject({
      reason: "depth",
    });
  });

  // xmldom chains every element that declares a namespace onto its parent's map, so these cost the square of their
  // depth: each fits the markup budget in under 150 KiB and blocked the event loop for 0.5-0.8 s before the cap.
  test.each([
    ["5,995 nested namespace declarations, never closed", 5995, false],
    ["3,996 nested namespace declarations, closed", 3996, true],
  ])("refuses %s", (_name, levels, close) => {
    const opening = Array.from({ length: levels }, (_, i) => `<a xmlns:p${i}="u">`).join("");
    const xml = opening + (close ? "</a>".repeat(levels) : "");

    expect(b64(xml).length).toBeLessThan(SAML_RESPONSE_MAX_LENGTH);
    // Each level is one tag and one attribute, plus its closing tag when closed: within the markup budget, so only
    // the depth cap refuses it (the measure stops at the cap, so its count cannot show this).
    expect(levels * (close ? 3 : 2)).toBeLessThanOrEqual(SAML_RESPONSE_MARKUP_BUDGET);
    expect(checkSamlResponseBounds(b64(xml))).toMatchObject({ reason: "depth" });
  });

  // Shapes xmldom nests that a looser reading of the markup took as flat. Each opened 3,000-6,000 namespace scopes
  // within the budget and cost 100-230 ms to parse before the depth cap read them as xmldom does.
  const scopes = (levels: number) => '<a xmlns:p="x">'.repeat(levels);
  test.each([
    ["an unquoted value ended by a quote, so the /> sits in a value", '<a xmlns:p=x">"/>'.repeat(5999)],
    ["closing tags inside comments", (scopes(60) + "<!--" + "</a>".repeat(60) + "-->").repeat(66)],
    // xmldom's comment runs from after the whole `<!--`, so `<!-->` and `<!--->` open a comment rather than end one.
    [
      "closing tags inside comments opened as <!-->",
      (scopes(60) + "<!-->" + "</a>".repeat(60) + "-->").repeat(66),
    ],
    [
      "closing tags inside comments opened as <!--->",
      (scopes(60) + "<!--->" + "</a>".repeat(60) + "-->").repeat(66),
    ],
    ["closing tags inside CDATA sections", (scopes(60) + "<![CDATA[" + "</a>".repeat(60) + "]]>").repeat(66)],
    [
      "closing tags inside processing instructions",
      (scopes(60) + "<?pi " + "</a>".repeat(60) + "?>").repeat(66),
    ],
  ])("refuses nesting hidden behind %s", (_name, xml) => {
    expect(b64(xml).length).toBeLessThan(SAML_RESPONSE_MAX_LENGTH);
    expect(checkSamlResponseBounds(b64(xml))).toMatchObject({ reason: "depth" });
  });

  // xmldom skips markup inside a DOCTYPE's quoted literals and internal subset, which a byte scan cannot follow:
  // a `<!--` there would hide the depth of everything after it.
  test.each([
    ["a DOCTYPE whose literal opens a comment", '<!DOCTYPE r SYSTEM "<!--">'],
    ["a DOCTYPE with an entity whose value opens a comment", '<!DOCTYPE r [<!ENTITY e "<!--">]>'],
    ["a DOCTYPE whose literal opens a processing instruction", '<!DOCTYPE r SYSTEM "<?">'],
  ])("refuses %s, whatever follows", (_name, doctype) => {
    const xml = doctype + Array.from({ length: 5995 }, (_, i) => `<a xmlns:p${i}="u">`).join("");

    expect(checkSamlResponseBounds(b64(xml))).toEqual({ reason: "declaration", length: b64(xml).length });
  });

  test("names only sizes in a refusal, never content", () => {
    const refusal = checkSamlResponseBounds(b64("<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET + 1)));
    expect(refusal).toEqual({
      reason: "markup",
      length: expect.any(Number),
      markup: expect.any(Number),
      depth: 0,
    });
  });
});

describe("per-local-name element caps (ENG-6648)", () => {
  const element = (localName: string, times: number) => `<r>${`<${localName}/>`.repeat(times)}</r>`;

  test.each(Object.entries(SAML_RESPONSE_MAX_ELEMENTS))(
    "%s is capped at %i elements, and one more is refused",
    (localName, limit) => {
      expect(checkSamlResponseBounds(b64(element(localName, limit)))).toBeNull();

      const over = b64(element(localName, limit + 1));
      expect(checkSamlResponseBounds(over)).toEqual({
        reason: "elements",
        localName,
        count: limit + 1,
        length: over.length,
      });
    }
  );

  // saml20's parseIssuer selects every Issuer child of the root through xpath's quadratic node-set add: 4,000 of
  // them (72 KiB) cost its select ~1.9 s on the main thread, inside the markup budget and the length cap.
  test("refuses a flood of Issuer elements, which saml20's parseIssuer selects one by one", () => {
    const xml = `<samlp:Response>${"<Issuer>x</Issuer>".repeat(4_000)}</samlp:Response>`;
    expect(b64(xml).length).toBeLessThan(SAML_RESPONSE_MAX_LENGTH);
    // 8,002 counted tags: inside the markup budget, so only the Issuer cap refuses this shape.
    expect(8_002).toBeLessThanOrEqual(SAML_RESPONSE_MARKUP_BUDGET);

    const { refusal, bytesRead } = checkCountingBytesRead(xml);

    // The scan stops at the fifth Issuer: it reads the bytes up to that tag, and not the other 3,995.
    const issuer = "<Issuer>x</Issuer>";
    const atFifthIssuer = "<samlp:Response>".length + SAML_RESPONSE_MAX_ELEMENTS.Issuer * issuer.length;
    // ~400 bytes read; one that read past the cap reads all 72,000 several times over.
    expect(bytesRead).toBeGreaterThanOrEqual(atFifthIssuer);
    expect(bytesRead).toBeLessThanOrEqual(BYTES_READ_PER_BYTE * (atFifthIssuer + issuer.length));
    expect(refusal).toMatchObject({
      reason: "elements",
      localName: "Issuer",
      count: SAML_RESPONSE_MAX_ELEMENTS.Issuer + 1,
    });
  });

  // Each tag's name is read on its own, and the local name is the bytes after its last colon: a search that ran on
  // into the document before it would rescan the whole response once per tag.
  test("measures a flood of long, unmatched names at the length cap in linear time", () => {
    const xml = "x".repeat(40_000) + "<CanonicalizationMethodx/>".repeat(5_000);
    expect(b64(xml).length).toBeLessThan(SAML_RESPONSE_MAX_LENGTH);
    expect(elementCounts(xml)).toEqual({});

    const { refusal, bytesRead, decodedLength } = checkCountingBytesRead(xml);

    expect(decodedLength).toBe(xml.length);
    expect(bytesRead).toBeGreaterThanOrEqual(xml.length);
    expect(bytesRead).toBeLessThanOrEqual(BYTES_READ_PER_BYTE * xml.length);
    expect(refusal).toBeNull();
  });

  // The same guard for a colon-free flood: names as long as a capped one, after text with no `<` at all, so a colon
  // search that ran on into the document before it would rescan the whole response once per tag.
  test("measures a colon-free flood of Signature-length names at the length cap in linear time", () => {
    const xml = "x".repeat(40_000) + "<aaaaaaaaa/>".repeat(11_990);
    expect(b64(xml).length).toBeLessThan(SAML_RESPONSE_MAX_LENGTH);
    expect(elementCounts(xml)).toEqual({});

    const { refusal, bytesRead, decodedLength } = checkCountingBytesRead(xml);

    expect(decodedLength).toBe(xml.length);
    expect(bytesRead).toBeGreaterThanOrEqual(xml.length);
    expect(bytesRead).toBeLessThanOrEqual(BYTES_READ_PER_BYTE * xml.length);
    expect(refusal).toBeNull();
  });
});

describe("checkDecryptedSamlResponseBounds", () => {
  test("lets a real decrypted response through", () => {
    expect(checkDecryptedSamlResponseBounds(`<r>${verboseGroups(150)}</r>`)).toBeNull();
  });

  test("refuses one past the budget, the depth cap, an element cap or with a DOCTYPE, by size only, in bytes", () => {
    // Multibyte text, so a character count would come out short.
    const flood = `<r t="ü">${"<a/>".repeat(SAML_RESPONSE_MARKUP_BUDGET)}</r>`;

    expect(checkDecryptedSamlResponseBounds(flood)).toEqual({
      reason: "markup",
      markup: expect.any(Number),
      depth: expect.any(Number),
      decryptedBytes: Buffer.byteLength(flood),
    });
    expect(checkDecryptedSamlResponseBounds("<a>".repeat(SAML_RESPONSE_MAX_DEPTH + 1))).toMatchObject({
      reason: "depth",
    });
    const doctype = '<!DOCTYPE r SYSTEM "x"><r/>';
    expect(checkDecryptedSamlResponseBounds(doctype)).toEqual({
      reason: "declaration",
      decryptedBytes: Buffer.byteLength(doctype),
    });
    const signatures = `<r>${"<ds:Signature/>".repeat(SAML_RESPONSE_MAX_ELEMENTS.Signature + 1)}</r>`;
    expect(checkDecryptedSamlResponseBounds(signatures)).toEqual({
      reason: "elements",
      localName: "Signature",
      count: SAML_RESPONSE_MAX_ELEMENTS.Signature + 1,
      decryptedBytes: Buffer.byteLength(signatures),
    });
  });
});
