/** What can stand between the letters of a key, also in the quotes of some code. A "+" between two quotes joins them, and any other one is a letter. */
const BETWEEN = /["'`]\s*\+\s*["'`]|\\[nr]|[\s"'`,\\]/g;

const START = /PRIVATE KEY-----(?:\\[nr]|[\s"'`+,\\])*[A-Za-z0-9+/]{16}/;

/** The lines of a key can be shorter than in `START`. The shortest key has 64 letters. */
const WHOLE = /PRIVATE KEY-----([^-]+)-----END/g;

const LETTERS = /^[A-Za-z0-9+/]{40,}=*$/;

/** A key that signs updates stays on the computer that builds the app. The page of the dashboard looks for it too. */
export const hasPrivateKey = (bytes: Uint8Array) => {
  const text = new TextDecoder("latin1").decode(bytes);

  return (
    START.test(text) || [...text.matchAll(WHOLE)].some(([, body = ""]) => LETTERS.test(body.replaceAll(BETWEEN, "")))
  );
};
