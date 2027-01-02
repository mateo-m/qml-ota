export const KEYS_PAGE = "https://github.com/mateo-m/quilm/wiki/Signing-keys";

/** An app that opens only the updates that one of its keys signed. */
export type Trust = {
  /** Where the keys are, for the messages. For example `main.qml, line 24`. */
  readonly place: string;
  /** Without an entry, the app opens each update. With `null`, only the running app knows its keys. */
  readonly keys: readonly string[] | null;
};

/** Stops an update that all these apps refuse. It warns about each app that refuses it, and about each one that trusts only one key. */
export const checkTrust = (apps: readonly Trust[], signers: readonly string[]): string[] => {
  const reason =
    signers.length === 0
      ? "this app opens only signed updates, and this one has no signature. Publish it with --key, on the computer that has the private key"
      : `this app does not trust the key of this update, and would refuse it. The update has a signature of ${signers.join(" and ")}. Sign it also with a key that is in publicKeys`;

  const refusals = apps
    .filter(({ keys }) => keys && keys.length > 0 && !keys.some((key) => signers.includes(key)))
    .map(({ place }) => `${place}: ${reason}`);

  if (refusals.length > 0 && refusals.length === apps.length) throw new Error(refusals.join("\n"));

  return [
    ...refusals,
    ...apps
      .filter(({ keys }) => keys && new Set(keys).size === 1)
      .map(
        ({ place }) =>
          `${place}: this app trusts only one key. If you lose that key, you can no longer update the installed apps. Add a backup key before people install the next package: ${KEYS_PAGE}`,
      ),
  ];
};
