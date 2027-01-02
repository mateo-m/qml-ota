import type { CauseCode } from "../src/explain.js";

export const CODE = "ACDE3467";

type Explained = {
  readonly channel: string;
  /** The names of the keys of the app in `server.js`. */
  readonly keys?: readonly ("key" | "otherKey")[];
  readonly failures?: string;
  /** Both time limits of the launcher, for a host that never answers. */
  readonly limit?: number;
  /** What decides. */
  readonly code: CauseCode;
  readonly isUpdate: boolean;
};

const NEWER = "0123456789abcdef";

const installed = (code: CauseCode, channel: string, more: Partial<Explained> = {}): Explained => ({
  channel,
  code,
  isUpdate: false,
  ...more,
});

const updated = (code: CauseCode, channel: string, more: Partial<Explained> = {}): Explained => ({
  ...installed(code, channel, more),
  isUpdate: true,
});

const key = { keys: ["key"] } as const;

/** `explain.test.ts` asks for the reason, and `tst_explained.qml` opens the same channels with the launcher. So the two cannot disagree. */
export const EXPLAINED: readonly Explained[] = [
  updated("live", "newer"),
  updated("live", "two-digits"),
  updated("live", "signed", key),
  updated("live", "signed-by-both-keys", key),
  updated("live", "newer", { failures: `${NEWER} 2` }),
  updated("live", "newer", { failures: "checking " }),
  updated("in-rollout", "inside-rollout"),
  updated("test-device-version", "test-device"),
  installed("outside-rollout", "outside-rollout"),
  installed("not-newer", "older"),
  installed("not-newer", "same"),
  installed("failed-on-device", "newer", { failures: `${NEWER} 3` }),
  installed("stopped-during-check", "signed", { ...key, failures: "checking " }),
  installed("no-current", "gone"),
  installed("host-slow", "silent", { limit: 300 }),
  installed("host-slow", "stopped", { limit: 300 }),
  // The live version works, but the launcher does not try it after the limit.
  installed("host-slow", "newest-silent", { ...key, limit: 300 }),
  ...["empty", "page", "nothing", "wrong-version", "wrong-revision", "short-revision", "long-revision", "too-long"].map(
    (channel) => installed("current-damaged", channel),
  ),
  installed("other-id", "wrong-id"),
  installed("other-api", "wrong-api"),
  installed("not-signed", "newer", key),
  installed("not-signed", "signed-gone", key),
  installed("other-key", "signed-by-another-key", key),
  installed("other-key", "signed", { keys: ["otherKey"] }),
  installed("other-key", "signature-of-another-key", key),
  installed("file-wrong", "signed"),
  ...["signed-page", "signed-null", "no-signatures", "wrong-signature", "changed-file"].map((channel) =>
    installed("file-wrong", channel, key),
  ),
  ...["missing-file", "extra-file", "other-order", "other-app", "other-version", "other-entry"].map((channel) =>
    installed("file-wrong", channel, key),
  ),
];
