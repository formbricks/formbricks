import { describe, expect, test } from "vitest";
import {
  ZEndingCardButtonLink,
  ZEndingCardUrl,
  getZSafeUrl,
  isEmailAddressShape,
  isSafeLinkUrl,
} from "./common";

const isValid = (url: string): boolean => ZEndingCardUrl.safeParse(url).success;

// ENG-2585: the ending card's button URL and redirect URL only had to start with http(s)://, so
// "http://google" or "https://" saved and sent respondents nowhere. Hidden-field URLs (#7139) still
// have to pass: a host that is a recall value can only be checked once the survey runs.
describe("ZEndingCardUrl", () => {
  test.each([
    "https://example.com",
    "http://example.com/thanks?id=1#top",
    "https://sub.example.co.uk/path",
    " https://example.com ",
    "https://xn--bcher-kva.example",
    "https://bücher.example",
    "http://localhost:3000/done",
    "http://192.168.0.1/done",
    "http://[::1]:8080/",
  ])("accepts %s", (url) => {
    expect(isValid(url)).toBe(true);
  });

  test.each([
    ["http://google", "no top-level domain"],
    ["https://", "no host"],
    ["https://.com", "empty label"],
    ["https://example.", "empty top-level domain"],
    ["https://-example.com", "label starting with a hyphen"],
    ["https://exa mple.com", "space in the host"],
    ["https://example.c", "one-letter top-level domain"],
    ["https://example.123", "numeric top-level domain"],
    ["ftp://example.com", "wrong protocol"],
    ["example.com", "no protocol"],
    ["https://google#recall:", "incomplete recall token after an invalid host"],
    ["https://#recall:test123/fallback:example.com", "recall token without its closing #"],
    ["https://google#recall:id/fallback:#", "host completed by an empty fallback"],
    ["https://#recall:id/fallback:google#", "fallback that is not a web address"],
    ["https://#recall:a.b.c/fallback:example.com#", "recall id the survey does not resolve"],
  ])("rejects %s (%s)", (url) => {
    expect(isValid(url)).toBe(false);
  });

  test.each([
    "https://#recall:url123/fallback:example.com#",
    "https://#recall:org.site/fallback:example.com#",
    "https://example.com/?user=#recall:uid/fallback:anonymous#",
    "https://example.com/#recall:path/fallback:#",
    "https://foo#recall:id/fallback:.example.com#",
    "https://#recall:url123/fallback:#",
    "https://example.com/?name=#recall:name/fallback:JohnnbspDoe#",
  ])("accepts a hidden-field URL: %s", (url) => {
    expect(isValid(url)).toBe(true);
  });
});

describe("ZEndingCardButtonLink", () => {
  test("accepts http(s) links, including recall placeholders", () => {
    expect(ZEndingCardButtonLink.safeParse("https://formbricks.com").success).toBe(true);
    expect(ZEndingCardButtonLink.safeParse("http://example.com").success).toBe(true);
    expect(ZEndingCardButtonLink.safeParse("https://example.com/a b").success).toBe(true);
    expect(ZEndingCardButtonLink.safeParse("https://#recall:id/fallback:example.com#").success).toBe(true);
  });

  test("accepts mailto: links", () => {
    expect(ZEndingCardButtonLink.safeParse("mailto:hello@felofish.com").success).toBe(true);
    expect(ZEndingCardButtonLink.safeParse(" mailto:hello@felofish.com?subject=Hi ").success).toBe(true);
  });

  // ENG-2586: the ending schemas also parse stored surveys on read, so this rule keeps accepting what it
  // accepted before the CTA rule was tightened, and refuses nothing new a rollback would strand.
  test("keeps the rule stored endings were written under", () => {
    for (const url of [
      "https://example.com/\tpath",
      "mailto:#recall:email/fallback:johnnbspsmith@example.com#",
      "mailto:%23recall:email/fallback:hi@example.com%23",
    ]) {
      expect(ZEndingCardButtonLink.safeParse(url).success).toBe(true);
    }
    for (const url of ["HTTPS://example.com", "MAILTO:hello@felofish.com"]) {
      expect(ZEndingCardButtonLink.safeParse(url).success).toBe(false);
    }
  });

  test("accepts recipient lists and recipients filled in from a recall value", () => {
    expect(ZEndingCardButtonLink.safeParse("mailto:a@example.com,b@example.org").success).toBe(true);
    expect(ZEndingCardButtonLink.safeParse("mailto:#recall:email/fallback:hi@example.com#").success).toBe(
      true
    );
  });

  test("rejects a mailto: link without a valid recipient", () => {
    for (const url of [
      "mailto:",
      "mailto:?subject=Hello",
      "mailto:not-an-email",
      "mailto:@example.com",
      "mailto:hello@example",
      "mailto:hello@example.",
      "mailto:a@example.com,",
      "mailto:%E0@example.com",
      "mailto:a@example.c",
      "mailto:not-an-email#recall:",
      "mailto:#recall:#",
      "mailto:#recall:/fallback:x#",
      "mailto:#recall:email#",
      "mailto:#recall:em ail/fallback:x#",
      "mailto:#recall:email/fallback:not-an-email#",
      "mailto:#recall:email/fallback:#",
      "mailto:#recall:a.b.c/fallback:x@example.com#",
      "mailto:a@b@example.com",
    ]) {
      const result = ZEndingCardButtonLink.safeParse(url);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0].message).toBe("mailto: link must include a valid email address");
    }
  });

  test("applies the ending-card web address check to http(s) links", () => {
    const result = ZEndingCardButtonLink.safeParse("http://google");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("URL must be a valid web address, like https://example.com");
  });

  test("rejects other schemes", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "tel:+123", "example.com"]) {
      const result = ZEndingCardButtonLink.safeParse(url);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0].message).toBe("URL must start with http://, https:// or mailto:");
    }
  });

  test("leaves redirect URLs http(s)-only", () => {
    expect(ZEndingCardUrl.safeParse("mailto:hello@felofish.com").success).toBe(false);
  });
});

// ENG-2586: CTA button URLs accept the same schemes as the render-time gate, each properly formatted.
describe("getZSafeUrl", () => {
  const accepts = (url: string): boolean => getZSafeUrl.safeParse(url).success;

  test.each([
    "https://example.com",
    "HTTPS://EXAMPLE.COM/path",
    " http://example.com ",
    "http://example.com/path?x=1#top",
    "http://localhost:3000/docs",
    "https://user:pass@example.com",
    "https://bücher.example",
    "mailto:hello@felofish.com",
    "MAILTO:hello@felofish.com",
    "mailto:a@example.com,b@example.org?subject=Hi",
    "tel:+123456789",
    "TEL:+123456789",
    "tel:+1-555-123-4567",
    "tel:+1(555)123-4567",
    "tel:911",
    "tel:+123;ext=456",
    "tel:+1-201-555-0123;ext=(456)",
    "tel:+1-201-555-0123;EXT=4-5.6",
    "tel:7042;phone-context=example.com",
  ])("accepts %s", (url) => {
    expect(accepts(url)).toBe(true);
  });

  test.each([
    ["javascript:alert(1)", "URL must start with http://, https://, mailto: or tel:"],
    ["data:text/html,x", "URL must start with http://, https://, mailto: or tel:"],
    ["vbscript:msgbox(1)", "URL must start with http://, https://, mailto: or tel:"],
    ["ftp://example.com", "URL must start with http://, https://, mailto: or tel:"],
    ["example.com", "URL must start with http://, https://, mailto: or tel:"],
    ["//example.com", "URL must start with http://, https://, mailto: or tel:"],
    ["#recall:url/fallback:https://example.com#", "URL must not contain a recall value"],
    ["https://example.com/?user=#recall:uid/fallback:anonymous#", "URL must not contain a recall value"],
    ["https://#recall:url123/fallback:example.com#", "URL must not contain a recall value"],
    ["mailto:#recall:email/fallback:hi@example.com#", "URL must not contain a recall value"],
    ["mailto:%23recall:email/fallback:hi@example.com%23", "URL must not contain a recall value"],
    ["tel:#recall:phone/fallback:+15551234567#", "URL must not contain a recall value"],
    ["https://exa mple.com", "URL must not contain spaces"],
    ["https://example.com/a b", "URL must not contain spaces"],
    ["http://google", "URL must be a valid web address, like https://example.com"],
    ["https://", "URL must be a valid web address, like https://example.com"],
    ["https://example.c", "URL must be a valid web address, like https://example.com"],
    ["mailto:", "mailto: link must include a valid email address"],
    ["mailto:?subject=Hi", "mailto: link must include a valid email address"],
    ["mailto:not-an-email", "mailto: link must include a valid email address"],
    ["mailto:@example.com", "mailto: link must include a valid email address"],
    ["mailto:a@b@example.com", "mailto: link must include a valid email address"],
    ["tel:", "tel: link must include a valid phone number"],
    ["tel:abc", "tel: link must include a valid phone number"],
    ["tel:+", "tel: link must include a valid phone number"],
    ["tel:+123;ext=", "tel: link must include a valid phone number"],
    ["tel:+1-201-555-0123;ext=abc", "tel: link must include a valid phone number"],
    ["tel:+1-201-555-0123;ext=4a", "tel: link must include a valid phone number"],
    ["tel:+1-201-555-0123;ext=()", "tel: link must include a valid phone number"],
    ["tel:+123#frag", "tel: link must include a valid phone number"],
    ["tel:+1 555", "URL must not contain spaces"],
  ])("rejects %s with %s", (url, message) => {
    const result = getZSafeUrl.safeParse(url);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe(message);
  });
});

describe("isSafeLinkUrl", () => {
  test.each(["https://example.com", "http://example.com", "mailto:a@example.com", "tel:+123"])(
    "accepts the render-safe scheme of %s",
    (url) => {
      expect(isSafeLinkUrl(url)).toBe(true);
    }
  );

  test.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "vbscript:msgbox(1)",
    "ftp://example.com",
    "example.com",
  ])("rejects %s", (url) => {
    expect(isSafeLinkUrl(url)).toBe(false);
  });
});

describe("isEmailAddressShape", () => {
  test("accepts a single address with a dotted domain", () => {
    expect(isEmailAddressShape("hello@example.com")).toBe(true);
    expect(isEmailAddressShape("first.last+tag@sub.example.org")).toBe(true);
  });

  test("rejects anything else", () => {
    for (const value of [
      "",
      "hello",
      "@example.com",
      "a@b@example.com",
      "a@example",
      "a@example.c",
      "a b@example.com",
    ]) {
      expect(isEmailAddressShape(value)).toBe(false);
    }
  });
});
