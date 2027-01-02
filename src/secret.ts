// The start of a key in the PEM format, also in the quotes of some code.
const PRIVATE_KEY = /PRIVATE KEY-----(?:\\[nr]|[\s"'`+,\\])*[A-Za-z0-9+/]{16}/;

/** A key that signs updates stays on the computer that builds the app. The page of the dashboard looks for it too. */
export const hasPrivateKey = (bytes: Uint8Array) => PRIVATE_KEY.test(new TextDecoder("latin1").decode(bytes));
