import { lookup, resolveTxt } from "node:dns/promises";
import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";

import { classifyHost, isLoopbackHost, isPublicRoutableHost } from "@better-auth/core/utils/host";

import { Problem } from "../../src/problem.js";

const TIME_MS = 10_000;

type Address = { readonly address: string; readonly family: number };

/** The DNS of the system, or another one in a test. */
export type Names = {
  readonly findAddresses: (host: string) => Promise<readonly Address[]>;
  readonly findTexts: (host: string) => Promise<readonly (readonly string[])[]>;
};

const SYSTEM: Names = { findAddresses: (host) => lookup(host, { all: true }), findTexts: resolveTxt };

type Message = {
  readonly method: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** How much of the answer to read. Without it only the status counts. */
  readonly mostBytes?: number;
};

/** Azure answers its own servers at 168.63.129.16, which looks public. IPv6 has two more ways to write an IPv4 address. */
const AZURE = /^(168\.63\.129\.16|2002:a83f:8110:.*|0064:ff9b:.*:a83f:8110)$/;

const isPublic = (host: string) => isPublicRoutableHost(host) && !AZURE.test(classifyHost(host).canonical);

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && ["ENOTFOUND", "ENODATA"].includes(String(error.code));

/**
 * Sends requests to addresses that other people chose. They must not reach the server itself, its network or the
 * metadata of its cloud. Only a dashboard on localhost reaches localhost, so that a person can try things out.
 */
export const createOutside = (url: string, { findAddresses, findTexts }: Names = SYSTEM) => {
  const isLocal = isLoopbackHost(new URL(url).hostname);
  const isOwn = (host: string) => isLocal && isLoopbackHost(host);

  const checkAddress = (text: string) => {
    const address = URL.parse(text);

    if (!address || (address.protocol !== "https:" && !(address.protocol === "http:" && isOwn(address.hostname)))) {
      throw new Problem(422, "Use an address that starts with https://.");
    }
    if (address.username || address.password) {
      throw new Problem(422, "Use an address without a user name and a password in it.");
    }
    if (!isOwn(address.hostname) && !isPublic(address.hostname)) {
      throw new Problem(422, `${address.hostname} is not on the public internet.`);
    }

    return address;
  };

  const findSafeAddresses = async (host: string) => {
    const found = await findAddresses(host).catch(() => []);
    const isSafe = isOwn(host) ? isLoopbackHost : isPublic;

    if (found.length === 0) throw new Problem(502, `${host} was not found.`);
    if (!found.every(({ address }) => isSafe(address))) {
      throw new Problem(422, `${host} is not on the public internet.`);
    }

    return found;
  };

  const send = async (target: string, { method, headers, body, mostBytes = 0 }: Message) => {
    const address = checkAddress(target);
    const signal = AbortSignal.timeout(TIME_MS);
    const answer = Promise.withResolvers<{ status: number; text: string }>();
    const request = (address.protocol === "https:" ? requestHttps : requestHttp)(
      address,
      {
        method,
        headers: { ...headers, ...(body !== undefined && { "Content-Length": Buffer.byteLength(body) }) },
        signal,
        agent: false,
        // The connection goes to the address that was checked. A second lookup could give another one.
        lookup: (host, { all }, done) => {
          findSafeAddresses(host).then(
            ([first, ...others]) => {
              if (all) done(null, first ? [first, ...others] : []);
              else done(null, first?.address ?? "", first?.family);
            },
            (error: Error) => done(error, ""),
          );
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let bytes = 0;

        response.on("error", answer.reject);
        if (mostBytes === 0) {
          answer.resolve({ status, text: "" });
          request.destroy();

          return;
        }
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > mostBytes) {
            answer.reject(new Problem(502, `The answer of ${address.hostname} is too large.`));
            request.destroy();
          } else chunks.push(chunk);
        });
        response.on("end", () => answer.resolve({ status, text: Buffer.concat(chunks).toString("utf8") }));
      },
    );

    request.on("error", answer.reject);
    request.end(body);

    return answer.promise.catch((error: unknown) => {
      if (error instanceof Problem) throw error;
      if (signal.aborted) throw new Problem(502, `${address.hostname} did not answer in ${TIME_MS / 1000} seconds.`);

      throw new Problem(502, `${address.hostname} could not be reached.`);
    });
  };

  return {
    /** Throws for an address that `send` would refuse without a look at the DNS. */
    checkAddress,

    /** Follows no redirect, because it could lead to another place than the address that was checked. */
    send,

    readTexts: async (host: string) => {
      try {
        return (await findTexts(host)).map((parts) => parts.join(""));
      } catch (error) {
        if (isMissing(error)) return [];

        throw new Problem(502, "The DNS did not answer. Try again in a minute.");
      }
    },
  };
};

export type Outside = ReturnType<typeof createOutside>;
