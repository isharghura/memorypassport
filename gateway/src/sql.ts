// Small, conservative SQL classifier. Anything it cannot confidently understand
// is classified as "opaque" so the gateway holds it for a human instead of guessing.

export type SqlKind =
  | "select"
  | "insert"
  | "update"
  | "delete"
  | "truncate"
  | "drop_table"
  | "create_table"
  | "opaque";

export interface SqlInfo {
  kind: SqlKind;
  tables: string[];
  table?: string; // primary target for writes
  where?: string; // WHERE clause body for update/delete
  statement: string; // normalized single statement (no trailing semicolon)
  error?: string;
}

const IDENT = `"?([A-Za-z_][\\w]*)"?(?:\\."?([A-Za-z_][\\w]*)"?)?`;

function ident(m: RegExpMatchArray, i: number): string {
  // table -> table ; public.table -> table ; other.table -> other.table (kept qualified so
  // lease checks cannot be fooled into treating another schema's table as an allowed one)
  const schema = m[i].toLowerCase();
  const table = m[i + 1]?.toLowerCase();
  if (!table) return schema;
  return schema === "public" ? table : `${schema}.${table}`;
}

/** Strip string literals and comments so keyword/semicolon checks are not fooled by data. */
export function stripLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$\$[\s\S]*?\$\$/g, "''");
}

export function classifySql(raw: string): SqlInfo {
  const statement = raw.trim().replace(/;\s*$/, "").trim();
  const bare = stripLiterals(statement);
  if (!statement) return { kind: "opaque", tables: [], statement, error: "empty statement" };
  if (bare.includes(";")) {
    return { kind: "opaque", tables: [], statement, error: "only one SQL statement per call is allowed" };
  }
  const lower = bare.toLowerCase().replace(/\s+/g, " ").trim();
  if (/\bpassport_trash\b/.test(lower) || /\b(pg_catalog|information_schema)\b/.test(lower) && !/^(select|with)\b/.test(lower)) {
    return { kind: "opaque", tables: [], statement, error: "statement touches gateway-internal or system schemas" };
  }

  const tablesIn = (s: string) => {
    const out = new Set<string>();
    const re = new RegExp(`\\b(?:from|join|into|update|table)\\s+(?:only\\s+)?${IDENT}`, "gi");
    for (const m of s.matchAll(re)) out.add(ident(m, 1));
    return [...out];
  };

  if (/^(select|with)\b/.test(lower)) {
    // A CTE can hide a data-modifying statement: WITH x AS (DELETE ...) SELECT ...
    if (/\b(insert|update|delete|drop|truncate|alter|create|grant)\b/.test(lower)) {
      return { kind: "opaque", tables: tablesIn(bare), statement };
    }
    return { kind: "select", tables: tablesIn(bare), statement };
  }

  let m = bare.match(new RegExp(`^\\s*delete\\s+from\\s+(?:only\\s+)?${IDENT}(?:\\s+where\\s+([\\s\\S]+))?$`, "i"));
  if (m) {
    if (/\breturning\b/i.test(m[3] ?? "")) return { kind: "opaque", tables: [ident(m, 1)], statement };
    const table = ident(m, 1);
    return { kind: "delete", table, tables: uniq([table, ...tablesIn(bare)]), where: m[3] ? whereFromOriginal(statement) : undefined, statement };
  }

  m = bare.match(new RegExp(`^\\s*update\\s+(?:only\\s+)?${IDENT}\\s+set\\s+[\\s\\S]+?(?:\\s+where\\s+([\\s\\S]+))?$`, "i"));
  if (m) {
    if (/\b(from|returning)\b/i.test(bare.slice(bare.toLowerCase().indexOf(" set ")))) {
      return { kind: "opaque", tables: tablesIn(bare), statement };
    }
    const table = ident(m, 1);
    return { kind: "update", table, tables: uniq([table, ...tablesIn(bare)]), where: m[3] ? whereFromOriginal(statement) : undefined, statement };
  }

  m = bare.match(new RegExp(`^\\s*insert\\s+into\\s+${IDENT}`, "i"));
  if (m) {
    if (/\b(returning|on conflict)\b/i.test(bare) || /\bselect\b/i.test(bare)) {
      return { kind: "opaque", tables: tablesIn(bare), statement };
    }
    const table = ident(m, 1);
    return { kind: "insert", table, tables: [table], statement };
  }

  m = bare.match(new RegExp(`^\\s*truncate\\s+(?:table\\s+)?(?:only\\s+)?${IDENT}\\s*$`, "i"));
  if (m) {
    const table = ident(m, 1);
    return { kind: "truncate", table, tables: [table], statement };
  }

  m = bare.match(new RegExp(`^\\s*drop\\s+table\\s+(?:if\\s+exists\\s+)?${IDENT}\\s*$`, "i"));
  if (m) {
    const table = ident(m, 1);
    return { kind: "drop_table", table, tables: [table], statement };
  }

  m = bare.match(new RegExp(`^\\s*create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${IDENT}`, "i"));
  if (m) {
    const table = ident(m, 1);
    return { kind: "create_table", table, tables: [table], statement };
  }

  return { kind: "opaque", tables: tablesIn(bare), statement };
}

/** Return the WHERE clause from the original statement (literals intact). */
function whereFromOriginal(statement: string): string | undefined {
  // Find WHERE in a length-preserving mask so a 'where' inside a string literal is ignored.
  const masked = maskLiterals(statement);
  const idx = masked.toLowerCase().search(/\swhere\s/);
  if (idx < 0) return undefined;
  return statement.slice(idx + 1 + "where".length).trim();
}

/** Same as stripLiterals but preserves string length so indexes map back to the original. */
export function maskLiterals(sql: string): string {
  const fill = (s: string) => " ".repeat(s.length);
  return sql
    .replace(/--[^\n]*/g, fill)
    .replace(/\/\*[\s\S]*?\*\//g, fill)
    .replace(/'(?:[^']|'')*'/g, fill)
    .replace(/\$\$[\s\S]*?\$\$/g, fill);
}

const uniq = (xs: string[]) => [...new Set(xs)];

export const isWrite = (k: SqlKind) => k !== "select";
