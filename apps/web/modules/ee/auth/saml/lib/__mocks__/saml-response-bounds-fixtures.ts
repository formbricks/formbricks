import { checkSamlResponseBounds, measureSamlResponseMarkup } from "../saml-response-bounds";

export const b64 = (xml: string) => Buffer.from(xml).toString("base64");
export const depth = (xml: string) => measureSamlResponseMarkup(b64(xml)).depth;
export const elementCounts = (xml: string) => measureSamlResponseMarkup(b64(xml)).elements;
export const withinBudget = (xml: string) => checkSamlResponseBounds(b64(xml)) === null;

export const RESPONSE_HEAD =
  '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml2="urn:oasis:names:tc:SAML:2.0:assertion">';
export const RESPONSE_TAIL = "<saml2:Issuer>https://idp.example.com</saml2:Issuer></samlp:Response>";

export const groups = (name: string, value: string, times: number) =>
  RESPONSE_HEAD +
  `<saml2:Assertion><saml2:AttributeStatement><saml2:Attribute Name="${name}">` +
  value.repeat(times) +
  "</saml2:Attribute></saml2:AttributeStatement></saml2:Assertion>" +
  RESPONSE_TAIL;

/** Group values written the way Okta writes them: two namespace declarations and a type on every value. */
export const verboseGroups = (times: number) =>
  groups(
    "groups",
    '<saml2:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">Engineering-Team-Group-01</saml2:AttributeValue>',
    times
  );
