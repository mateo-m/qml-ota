const DRIVERS = new Set(["bun:sqlite", "node:sqlite", "better-sqlite3"]);

const COLUMN = String.raw`[\w."()*]+(\s+as\s+\w+)?`;

// "Select a file from the list" is a sentence, and "select id, name from user" is a query.
const STATEMENTS = [
  /^\s*(SELECT|WITH)\s/,
  new RegExp(String.raw`^\s*select\s+(distinct\s+)?${COLUMN}(\s*,\s*${COLUMN})*\s+from\s`, "i"),
  /^\s*(insert\s+(or\s+\w+\s+)?into|replace\s+into|update\s+\S+\s+set|delete\s+from)\s/i,
  /^\s*(create|drop|alter)\s+(unique\s+|virtual\s+|temp\s+)?(table|index|view|trigger)\s/i,
  /^\s*pragma\s+\w/i,
  /^\s*with\s+(recursive\s+)?\w+\s+as\s*\(/i,
];

const isDrizzle = (source) => source === "drizzle-orm" || source.startsWith("drizzle-orm/");

const getName = (node) => node.name ?? node.value;

const noRawSql = {
  meta: {
    type: "problem",
    docs: { description: "Write queries with the helpers of Drizzle" },
    messages: {
      raw: "Use the helpers of Drizzle. If raw SQL is faster here, disable this rule for the line and give the reason after --.",
      driver: "Open the database with Drizzle. The driver itself only takes raw SQL.",
    },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;
    const report = (node, messageId = "raw") => context.report({ node, messageId });

    const checkText = (node, text) => {
      if (STATEMENTS.some((statement) => statement.test(text))) report(node);
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        if (DRIVERS.has(node.source.value)) report(node, "driver");
        if (!isDrizzle(node.source.value)) return;

        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier" || getName(specifier.imported) !== "sql") continue;

          const [variable] = sourceCode.getDeclaredVariables(specifier);

          for (const { identifier } of variable?.references ?? []) report(identifier);
        }
      },
      ExportNamedDeclaration(node) {
        if (!node.source || !isDrizzle(node.source.value)) return;
        for (const specifier of node.specifiers) if (getName(specifier.local) === "sql") report(specifier);
      },
      MemberExpression(node) {
        const name = getName(node.property);

        if (name === "$client") report(node);
        if (name === "sql" && node.parent.type === "TaggedTemplateExpression") report(node);
      },
      Literal(node) {
        if (typeof node.value === "string") checkText(node, node.value);
      },
      TemplateLiteral(node) {
        // A value in the middle of a template stands for one word.
        if (node.parent.type !== "TaggedTemplateExpression") {
          checkText(node, node.quasis.map(({ value }) => value.cooked ?? value.raw).join("x"));
        }
      },
    };
  },
};

const explainDisable = {
  meta: {
    type: "problem",
    docs: { description: "Give the reason for each disabled rule" },
    messages: { reason: "Name the rule, and write the reason after --." },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const text = comment.value.trim();

          if (/^(eslint|oxlint)-disable/.test(text) && !/^\S+\s+[^\s-].*\s--\s+\S/s.test(text)) {
            // A block comment also disables this rule from its own place on.
            context.report({ loc: { line: 1, column: 0 }, messageId: "reason" });
          }
        }
      },
    };
  },
};

export default {
  meta: { name: "local" },
  rules: { "no-raw-sql": noRawSql, "explain-disable": explainDisable },
};
