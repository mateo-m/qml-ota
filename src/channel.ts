// The launcher uses the same pattern in `qml/release.js`, and a test compares the two.
const CHANNEL =
  /^(https:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])|http:\/\/(127\.0\.0\.1|localhost|\[::1\]))(:\d{1,5})?\/([a-z0-9_~-][a-z0-9_.~-]*\/)+$/i;

/** Whether the launcher accepts this `channel` address. It looks for no updates when it does not. */
export const isChannel = (address: string) => CHANNEL.test(address);
