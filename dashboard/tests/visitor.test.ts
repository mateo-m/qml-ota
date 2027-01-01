import { describe, expect, test } from "bun:test";

import { readProxies } from "../server/config.ts";
import { getAddress } from "../server/visitor.ts";

const VISITOR = "203.0.113.7";

const read = (peer: string | null, forwarded?: string, proxies = "172.17.0.1, 10.0.0.0/8") =>
  getAddress(
    new Request("http://localhost/", { headers: forwarded ? { "x-forwarded-for": forwarded } : {} }),
    { requestIP: () => (peer === null ? null : { address: peer }) },
    readProxies(proxies),
  );

describe("the address of a visitor", () => {
  test.each(["172.17.0.1", "::ffff:172.17.0.1", "10.1.2.3"])("is the last one that the proxy at %s names", (proxy) => {
    expect(read(proxy, `198.51.100.1, ${VISITOR}`)).toBe(VISITOR);
  });

  test("comes before the proxies that are behind each other", () => {
    expect(read("172.17.0.1", `198.51.100.1, ${VISITOR}, 10.0.0.4`)).toBe(VISITOR);
  });

  test("is the first one when a proxy sends the request itself", () => {
    expect(read("172.17.0.1", "10.0.0.9, 10.0.0.4")).toBe("10.0.0.9");
  });

  test.each(["198.51.100.4", "192.168.1.9", "127.0.0.1", "172.17.0.2", "2001:db8::1"])(
    "cannot be invented by a visitor at %s",
    (peer) => {
      expect(read(peer, VISITOR)).toBe(peer);
    },
  );

  test("is the one of the connection without a known proxy", () => {
    expect(read("172.17.0.1", VISITOR, "")).toBe("172.17.0.1");
    expect(read("::ffff:198.51.100.4", VISITOR)).toBe("198.51.100.4");
    expect(read("172.17.0.1")).toBe("172.17.0.1");
    expect(read(null, VISITOR)).toBe("");
  });
});
