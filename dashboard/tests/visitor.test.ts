import { describe, expect, test } from "bun:test";

import { getAddress } from "../server/visitor.ts";

const VISITOR = "203.0.113.7";

const read = (peer: string | null, forwarded?: string) =>
  getAddress(new Request("http://localhost/", { headers: forwarded ? { "x-forwarded-for": forwarded } : {} }), {
    requestIP: () => (peer === null ? null : { address: peer }),
  });

describe("the address of a visitor", () => {
  test.each([
    "127.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "10.1.2.3",
    "172.17.0.1",
    "192.168.1.9",
    "100.100.1.1",
    "fd12::5",
    "fe80::1",
  ])("is the last one that a proxy at %s names", (proxy) => {
    expect(read(proxy, `198.51.100.1, ${VISITOR}`)).toBe(VISITOR);
  });

  test.each(["198.51.100.4", "172.32.0.1", "100.128.0.1", "2001:db8::1"])(
    "cannot be invented by a visitor from the internet (%s)",
    (peer) => {
      expect(read(peer, VISITOR)).toBe(peer);
    },
  );

  test("is the one of the connection without a proxy", () => {
    expect(read("::ffff:198.51.100.4", VISITOR)).toBe("198.51.100.4");
    expect(read("192.168.1.9")).toBe("192.168.1.9");
    expect(read(null, VISITOR)).toBe("");
  });
});
