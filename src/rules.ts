import { runInThisContext } from "node:vm";

import source from "../qml/release.js" with { type: "text" };
import type { Release } from "./current.js";

type Rules = {
  readonly MARK: string;
  readonly MOST_FAILURES: number;
  readonly addFirst: <Item extends Release>(first: readonly Item[], releases: readonly Item[]) => readonly Item[];
  readonly areKeys: (keys: readonly string[]) => boolean;
  readonly countFailures: (record: string, revision: string) => number;
  readonly getGroup: (code: string, revision: string) => number;
  readonly isChannel: (address: string) => boolean;
  readonly isMissing: (status: number) => boolean;
  readonly isNewer: (release: Release, version: string, revision: string) => boolean;
  readonly isVersion: (version: string) => boolean;
  readonly parse: (text: string, id: string, code: string) => readonly Release[] | null;
  readonly parseDevice: (text: string, id: string, code: string) => Release | { readonly channel: string } | null;
  readonly removeMark: (record: string) => string;
};

const NAMES = [
  ...["MARK", "MOST_FAILURES", "addFirst", "areKeys", "countFailures", "getGroup", "isChannel", "isMissing", "isNewer"],
  ...["isVersion", "parse", "parseDevice", "removeMark"],
];

/** The rules of the launcher itself. A QML script has no exports, so this runs its text. */
export const rules = runInThisContext(
  `(() => { ${source.replace(".pragma library", "")} return { ${NAMES.join(", ")} }; })()`,
) as Rules;
