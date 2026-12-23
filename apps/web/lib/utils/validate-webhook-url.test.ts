import { setupDnsResolution } from "./__mocks__/validate-webhook-url-setup";
import { describe, expect, test } from "vitest";
import { validateWebhookUrl } from "./validate-webhook-url";

describe("validateWebhookUrl", () => {
  describe("valid public URLs", () => {
    test("accepts HTTPS URL resolving to a public IPv4 address", async () => {
      setupDnsResolution(["93.184.216.34"]);
      await expect(validateWebhookUrl("https://example.com/webhook")).resolves.toBeUndefined();
    });

    test("accepts HTTP URL resolving to a public IPv4 address", async () => {
      setupDnsResolution(["93.184.216.34"]);
      await expect(validateWebhookUrl("http://example.com/webhook")).resolves.toBeUndefined();
    });

    test("accepts URL with port and path segments", async () => {
      setupDnsResolution(["93.184.216.34"]);
      await expect(validateWebhookUrl("https://example.com:8443/api/v1/webhook")).resolves.toBeUndefined();
    });

    test("accepts URL resolving to a public IPv6 address", async () => {
      setupDnsResolution(null, ["2606:2800:220:1:248:1893:25c8:1946"]);
      await expect(validateWebhookUrl("https://example.com/webhook")).resolves.toBeUndefined();
    });

    test("accepts a public IPv4 address as hostname", async () => {
      await expect(validateWebhookUrl("https://93.184.216.34/webhook")).resolves.toBeUndefined();
    });
  });

  describe("URL format validation", () => {
    test("rejects a completely malformed string", async () => {
      await expect(validateWebhookUrl("not-a-url")).rejects.toThrow("Invalid webhook URL format");
    });

    test("rejects an empty string", async () => {
      await expect(validateWebhookUrl("")).rejects.toThrow("Invalid webhook URL format");
    });
  });

  describe("protocol validation", () => {
    test("rejects FTP protocol", async () => {
      await expect(validateWebhookUrl("ftp://example.com/file")).rejects.toThrow(
        "Webhook URL must use HTTPS or HTTP protocol"
      );
    });

    test("rejects file:// protocol", async () => {
      await expect(validateWebhookUrl("file:///etc/passwd")).rejects.toThrow(
        "Webhook URL must use HTTPS or HTTP protocol"
      );
    });

    test("rejects javascript: protocol", async () => {
      await expect(validateWebhookUrl("javascript:alert(1)")).rejects.toThrow(
        "Webhook URL must use HTTPS or HTTP protocol"
      );
    });
  });

  describe("blocked hostname validation", () => {
    test("rejects localhost", async () => {
      await expect(validateWebhookUrl("http://localhost/admin")).rejects.toThrow(
        "Webhook URL must not point to localhost or internal services"
      );
    });

    test("rejects localhost.localdomain", async () => {
      await expect(validateWebhookUrl("https://localhost.localdomain/path")).rejects.toThrow(
        "Webhook URL must not point to localhost or internal services"
      );
    });

    test("rejects metadata.google.internal", async () => {
      await expect(validateWebhookUrl("http://metadata.google.internal/computeMetadata/v1/")).rejects.toThrow(
        "Webhook URL must not point to localhost or internal services"
      );
    });
  });

  describe("private IPv4 literal blocking", () => {
    test("rejects 127.0.0.1 (loopback)", async () => {
      await expect(validateWebhookUrl("http://127.0.0.1/metadata")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 127.0.0.53 (loopback range)", async () => {
      await expect(validateWebhookUrl("http://127.0.0.53/")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 10.0.0.1 (Class A private)", async () => {
      await expect(validateWebhookUrl("http://10.0.0.1/internal")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 172.16.0.1 (Class B private)", async () => {
      await expect(validateWebhookUrl("http://172.16.0.1/internal")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 172.31.255.255 (Class B private upper bound)", async () => {
      await expect(validateWebhookUrl("http://172.31.255.255/internal")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 192.168.1.1 (Class C private)", async () => {
      await expect(validateWebhookUrl("http://192.168.1.1/internal")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 169.254.169.254 (AWS/GCP/Azure metadata endpoint)", async () => {
      await expect(validateWebhookUrl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 0.0.0.0 ('this' network)", async () => {
      await expect(validateWebhookUrl("http://0.0.0.0/")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects 100.64.0.1 (CGNAT / shared address space)", async () => {
      await expect(validateWebhookUrl("http://100.64.0.1/")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });
  });

  // ENG-2554. Ranges the previous regex/string-prefix classifier let through, each as an IP
  // literal so the classifier is exercised without DNS.
  describe("reserved ranges the regex classifier missed", () => {
    const rejected: [label: string, url: string][] = [
      // Reported in ENG-1326 and never fixed.
      ["Azure WireServer (IMDS sibling, outside 169.254/16)", "http://168.63.129.16/machine"],
      ["6to4 encoding of 127.0.0.1", "http://[2002:7f00:1::1]/"],
      ["NAT64 encoding of 169.254.169.254", "http://[64:ff9b::a9fe:a9fe]/latest/meta-data/"],
      ["NAT64 encoding of 127.0.0.1", "http://[64:ff9b::7f00:1]/"],
      ["NAT64 local-use (RFC 8215)", "http://[64:ff9b:1::1]/"],
      ["IPv6 multicast, all-nodes", "http://[ff02::1]/"],
      ["IPv6 site-local (deprecated)", "http://[fec0::1]/"],
      // fe80::/10 spans fe80:: through febf::. The old "fe80:" string prefix covered only
      // fe80::/16, so these two link-local addresses passed.
      ["link-local, middle of fe80::/10", "http://[fe9f::1]/"],
      ["link-local, top of fe80::/10", "http://[febf::1]/"],
      // /^224\./ and /^240\./ matched a /8 each while their comments claimed a /4.
      ["multicast above 224/8", "http://225.0.0.1/"],
      ["SSDP multicast", "http://239.255.255.250/"],
      ["reserved above 240/8", "http://241.0.0.1/"],
      // Multicast scopes no IPv6 prefix covered.
      ["IPv6 multicast, site scope", "http://[ff05::1]/"],
      ["IPv6 multicast, global scope", "http://[ff0e::1]/"],
      // IPv4-compatible IPv6 (::/96): the same wrapper trick as NAT64/6to4, and not covered by
      // the IPv4-mapped handling, which only applies to ::ffff:0:0/96.
      ["IPv4-compatible ::127.0.0.1", "http://[::7f00:1]/"],
      ["IPv4-compatible, dotted form", "http://[::127.0.0.1]/"],
      ["IPv4-compatible ::169.254.169.254 (IMDS)", "http://[::a9fe:a9fe]/"],
      ["IPv4-compatible ::10.0.0.1", "http://[::a00:1]/"],
      // IPv4-translated (::ffff:0:0:0/96, RFC 2765/SIIT) — the one IPv4 wrapper BlockList does
      // NOT fold onto the IPv4 rules, since only ::ffff:0:0/96 gets that treatment.
      ["IPv4-translated ::127.0.0.1", "http://[::ffff:0:7f00:1]/"],
      ["IPv4-translated ::169.254.169.254 (IMDS)", "http://[::ffff:0:a9fe:a9fe]/"],
      ["IPv4-translated ::10.0.0.1", "http://[::ffff:0:a00:1]/"],
      ["Teredo — tunnels IPv4 like 6to4", "http://[2001:0:1234::1]/"],
      ["IPv6 documentation range", "http://[2001:db8::1]/"],
      ["IPv6 discard-only prefix", "http://[100::1]/"],
      ["IPv6 unspecified", "http://[::]/"],
      ["IPv6 loopback", "http://[::1]/"],
      // Already blocked before this change; kept so the CIDR rewrite is pinned to the old
      // classifier's full coverage and cannot silently drop a range.
      ["0.0.0.0/8 beyond 0.0.0.0 itself", "http://0.1.2.3/"],
      ["broadcast", "http://255.255.255.255/"],
    ];

    test.each(rejected)("rejects %s", async (_label, url) => {
      await expect(validateWebhookUrl(url)).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    // The CGNAT alternation /^100\.(6[4-9]|[7-9]\d|1[0-2]\d)\./ matched second octets 100-129,
    // but CGNAT is 100.64.0.0/10 (64-127) — so these public addresses were wrongly rejected.
    // Fails if anyone re-derives the old regex.
    test.each([["100.128.0.1"], ["100.129.0.1"], ["100.130.0.1"]])(
      "accepts %s (public, just above CGNAT)",
      async (ip) => {
        await expect(validateWebhookUrl(`https://${ip}/webhook`)).resolves.toBeUndefined();
      }
    );

    // Boundary controls: one address either side of a range we block, so a prefix written one bit
    // too wide fails here rather than silently blocking customer endpoints.
    test.each([
      ["100.63.255.255", "just below CGNAT"],
      ["172.32.0.1", "just above RFC1918 172.16/12"],
      ["192.0.3.1", "just above TEST-NET-1"],
      ["198.20.0.1", "just above benchmarking"],
      ["11.0.0.1", "just above RFC1918 10/8"],
      ["223.255.255.255", "just below multicast"],
    ])("accepts %s (%s)", async (ip) => {
      await expect(validateWebhookUrl(`https://${ip}/webhook`)).resolves.toBeUndefined();
    });

    test.each([
      ["2003::1", "just above 6to4"],
      ["64:ff9c::1", "just above NAT64 well-known"],
      ["fe7f::1", "just below link-local"],
      ["2606:2800:220:1:248:1893:25c8:1946", "public (example.com)"],
      // 2001::/32 is Teredo; the rest of 2001::/16 is ordinary global unicast.
      ["2001:4860:4860::8888", "public in 2001::/16 but outside Teredo"],
      ["2001:db9::1", "just above the documentation range"],
      ["101::1", "just above the discard prefix"],
    ])("accepts [%s] (%s)", async (ip) => {
      await expect(validateWebhookUrl(`https://[${ip}]/webhook`)).resolves.toBeUndefined();
    });
  });

  // BlockList.check() reports IPv4-mapped forms against the IPv4 rules, which is the misclassification
  // class tracked in ENG-2218 — covered here so a future refactor cannot quietly drop it.
  describe("IPv4-mapped IPv6 forms", () => {
    test.each([
      ["::ffff:127.0.0.1", "dotted mapped loopback"],
      ["::ffff:7f00:1", "hex mapped loopback"],
      ["::FFFF:7F00:1", "uppercase hex mapped loopback"],
      ["::ffff:169.254.169.254", "mapped IMDS"],
      ["::ffff:10.0.0.1", "mapped RFC1918"],
      ["::ffff:100.64.0.1", "mapped CGNAT"],
    ])("rejects [%s] (%s)", async (ip) => {
      await expect(validateWebhookUrl(`http://[${ip}]/`)).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    // Pins that neither ::/96 (IPv4-compatible) nor ::ffff:0:0:0/96 (IPv4-translated) swallows
    // ::ffff:0:0/96 (IPv4-mapped) — BlockList checks a mapped address against the IPv6 rules as
    // well as the IPv4 ones, so an overlapping prefix here would silently block public endpoints.
    test("accepts a mapped public address", async () => {
      await expect(validateWebhookUrl("https://[::ffff:93.184.216.34]/webhook")).resolves.toBeUndefined();
    });
  });

  // The classifier derives the family from the address itself, not from which resolver returned it.
  // A v4 address arriving on the v6 path would otherwise be checked against the IPv6 rules only,
  // match nothing, and be treated as public.
  describe("family mismatch between resolver and address", () => {
    test("rejects a private IPv4 address returned by the IPv6 resolver", async () => {
      setupDnsResolution(null, ["10.0.0.1"]);
      await expect(validateWebhookUrl("https://sneaky.example/hook")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });

    test("rejects an unresolvable-looking garbage address rather than allowing it", async () => {
      setupDnsResolution(["not-an-ip"]);
      await expect(validateWebhookUrl("https://garbage.example/hook")).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });
  });

  // The URL parser normalizes the alternative IPv4 notations before the classifier sees them.
  // Asserted here because it is load-bearing: validateIpLiteral relies on it rather than
  // re-implementing octal/hex/short-form parsing.
  describe("alternative IPv4 notations", () => {
    test.each([
      ["http://0x7f000001/", "hex"],
      ["http://2130706433/", "decimal"],
      ["http://0177.0.0.1/", "octal"],
      ["http://127.1/", "short form"],
    ])("rejects %s (%s form of 127.0.0.1)", async (url) => {
      await expect(validateWebhookUrl(url)).rejects.toThrow(
        "Webhook URL must not point to private or internal IP addresses"
      );
    });
  });
});
