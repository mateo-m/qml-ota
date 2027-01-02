import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const root = join(import.meta.dir, "..");

const DISABLE = "// eslint-disable-next-line";

const withDatabase = (code: string) => `import type { Database } from "../../server/database.ts";

export const read = (database: Database, name: string) => ${code};

export const use = (name: string) => name;
`;

const wrong = {
  "a statement for run": withDatabase('database.run("DELETE FROM user")'),
  "a statement in a template": withDatabase("database.all(`select * from user where name = ${name}`)"),
  "a statement over several lines": withDatabase("database.all(`\n  SELECT id\n  FROM user\n`)"),
  "a statement in a variable": 'export const query = "INSERT INTO user VALUES (1)";\n',
  "the sql tag": 'import { sql } from "drizzle-orm";\n\nexport const one = sql`1`;\n',
  "the sql tag with another name":
    'import { sql as raw } from "drizzle-orm/sql";\n\nexport const one = raw.raw("1");\n',
  "the sql tag from everything": 'import * as drizzle from "drizzle-orm";\n\nexport const one = drizzle.sql`1`;\n',
  "the sql tag for other files": 'export { sql } from "drizzle-orm";\n',
  "the driver behind Drizzle": withDatabase("database.$client.query(name)"),
  "the driver itself": 'import { Database } from "bun:sqlite";\n\nexport const file = new Database("a");\n',
};

const DELETE = 'export const query = "DELETE FROM user";\n';

const allowed = {
  "the helpers, and words that look like SQL": `import { eq } from "drizzle-orm";

import type { Database } from "../../server/database.ts";
import { user } from "../../server/schema.ts";

export const find = (database: Database, name: string) =>
  database.select().from(user).where(eq(user.name, name)).all();

export const LABELS = ["Update the app", "Select a file from the list", "Delete", "With care"];
`,
  "raw SQL with a reason": `${DISABLE} local/no-raw-sql -- It is twice as fast for 1 million rows.\n${DELETE}`,
};

const unexplained = {
  "no reason": `${DISABLE} local/no-raw-sql\n${DELETE}`,
  "no rule": `${DISABLE} -- It is faster.\n${DELETE}`,
};

type Result = { readonly filePath: string; readonly messages: readonly { readonly ruleId: string }[] };

/** Runs the real linter once with the real settings, and returns the rules that it reports for each code. */
const lint = (codes: readonly string[]) => {
  const folder = mkdtempSync(join(root, "tests", "lint-"));

  try {
    for (const [index, code] of codes.entries()) writeFileSync(join(folder, `query-${index}.ts`), code);

    // Bun selects another format for a person, an agent and GitHub Actions.
    const { stdout } = Bun.spawnSync(["bun", "run", "lint", "--format=json", folder], { cwd: root });
    const files = JSON.parse(stdout.toString()) as readonly Result[];

    return new Map(
      codes.map((code, index) => [
        code,
        [
          ...new Set(
            files
              .filter(({ filePath }) => basename(filePath) === `query-${index}.ts`)
              .flatMap(({ messages }) => messages.map(({ ruleId }) => ruleId))
              .filter((rule) => rule.startsWith("local/")),
          ),
        ].sort(),
      ]),
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const reports = lint([wrong, allowed, unexplained].flatMap((codes) => Object.values<string>(codes)));

test.each(Object.entries(wrong))("the linter refuses %s", (_, code) => {
  expect(reports.get(code)).toEqual(["local/no-raw-sql"]);
});

test.each(Object.entries(allowed))("the linter accepts %s", (_, code) => {
  expect(reports.get(code)).toEqual([]);
});

test.each(Object.entries(unexplained))("the linter refuses a disable comment with %s", (_, code) => {
  expect(reports.get(code)).toEqual(["local/explain-disable"]);
});
