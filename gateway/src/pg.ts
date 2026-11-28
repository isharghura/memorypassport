import { PGlite } from "@electric-sql/pglite";
import { classifySql, maskLiterals, type SqlInfo } from "./sql.js";

export const MAX_SNAPSHOT_ROWS = 5000;
const TRASH = "passport_trash";

export type DbSnapshot =
  | { op: "delete" | "truncate"; table: string; rows: Record<string, unknown>[]; children?: { table: string; rows: Record<string, unknown>[] }[] }
  | { op: "update"; table: string; pk: string[]; rows: Record<string, unknown>[] }
  | { op: "insert"; table: string; pk: string[]; keys: Record<string, unknown>[] }
  | { op: "drop_table"; table: string; trashName: string }
  | { op: "create_table"; table: string };

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Wraps PGlite. Every operation is serialized so transactions never interleave. */
export class Pg {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(readonly pg: PGlite) {}

  static async open(dir?: string) {
    const pg = new PGlite(dir);
    await pg.waitReady;
    return new Pg(pg);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async tables(): Promise<string[]> {
    const r = await this.serial(() =>
      this.pg.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`,
      ),
    );
    return r.rows.map((x) => x.table_name);
  }

  /** Raw access for the dashboard's data viewer and seeding (never exposed to agents). */
  admin<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
    return this.serial(() => this.pg.query<T>(sql, params));
  }

  /** Reads run inside a READ ONLY transaction: Postgres itself rejects any hidden write. */
  async read(statement: string, limit = 200) {
    return this.serial(async () => {
      await this.pg.exec("BEGIN TRANSACTION READ ONLY");
      try {
        await this.pg.exec("SET LOCAL statement_timeout = '5s'");
        const r = await this.pg.query<Record<string, unknown>>(statement);
        return { rows: r.rows.slice(0, limit), total: r.rows.length, fields: r.fields.map((f) => f.name) };
      } finally {
        await this.pg.exec("ROLLBACK");
      }
    });
  }

  private async pkOf(table: string): Promise<string[]> {
    const r = await this.pg.query<{ attname: string }>(
      `SELECT a.attname FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = to_regclass($1) AND i.indisprimary ORDER BY a.attnum`,
      [`public.${q(table)}`],
    );
    return r.rows.map((x) => x.attname);
  }

  /** Foreign keys in other tables that point at this one. */
  private async referencing(table: string) {
    const r = await this.pg.query<{ child: string; deltype: string; child_cols: string[]; parent_cols: string[] }>(
      `SELECT c.conrelid::regclass::text AS child, c.confdeltype AS deltype,
              ARRAY(SELECT attname FROM pg_attribute WHERE attrelid = c.conrelid AND attnum = ANY(c.conkey) ORDER BY array_position(c.conkey, attnum)) AS child_cols,
              ARRAY(SELECT attname FROM pg_attribute WHERE attrelid = c.confrelid AND attnum = ANY(c.confkey) ORDER BY array_position(c.confkey, attnum)) AS parent_cols
         FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = to_regclass($1)`,
      [`public.${q(table)}`],
    );
    return r.rows.map((x) => ({ ...x, child: x.child.replace(/^public\./, "").replace(/"/g, "") }));
  }

  private async hasUserTriggers(table: string) {
    const r = await this.pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = to_regclass($1) AND NOT tgisinternal`,
      [`public.${q(table)}`],
    );
    return (r.rows[0]?.n ?? 0) > 0;
  }

  private async exists(table: string) {
    const r = await this.pg.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${q(table)}`]);
    return r.rows[0]?.ok ?? false;
  }

  /** Decide, without changing anything, whether this write can be snapshotted and undone. */
  async reversibility(info: SqlInfo): Promise<{ reversible: boolean; why?: string }> {
    if (info.kind === "opaque") return { reversible: false, why: info.error ?? "statement type not understood by the gateway" };
    if (!info.table || info.table.includes(".")) return { reversible: false, why: "only tables in the public schema can be snapshotted" };
    const table = info.table;
    return this.serial(async () => {
      if (info.kind === "create_table") return (await this.exists(table)) ? { reversible: false, why: "table already exists" } : { reversible: true };
      if (!(await this.exists(table))) return { reversible: false, why: `table ${table} does not exist` };
      // Side effects the gateway cannot see in the statement itself make a write irreversible.
      if (await this.hasUserTriggers(table)) return { reversible: false, why: `table ${table} has triggers with unknown side effects` };
      const refs = await this.referencing(table);
      if (info.kind === "drop_table") {
        return refs.length ? { reversible: false, why: `other tables depend on ${table} (${refs.map((r) => r.child).join(", ")})` } : { reversible: true };
      }
      if (info.kind === "delete") {
        for (const r of refs) {
          if (r.deltype === "n" || r.deltype === "d") return { reversible: false, why: `deleting changes rows in ${r.child} (ON DELETE SET NULL/DEFAULT)` };
          if (r.deltype === "c") {
            if (await this.hasUserTriggers(r.child)) return { reversible: false, why: `cascade target ${r.child} has triggers` };
            const nested = (await this.referencing(r.child)).filter((x) => x.deltype !== "a" && x.deltype !== "r");
            if (nested.length) return { reversible: false, why: `delete cascades more than one level (${r.child} → ${nested[0].child})` };
          }
        }
      }
      const pk = await this.pkOf(table);
      if ((info.kind === "update" || info.kind === "insert") && pk.length === 0) {
        return { reversible: false, why: `table ${table} has no primary key` };
      }
      if (info.kind === "update") {
        const set = maskLiterals(info.statement).toLowerCase();
        const setPart = set.slice(set.indexOf(" set "), set.search(/\swhere\s/) > 0 ? set.search(/\swhere\s/) : undefined);
        const touched = pk.find((c) => new RegExp(`(^|[\\s,"])${c.toLowerCase()}"?\\s*=`).test(setPart));
        if (touched) return { reversible: false, why: `statement changes primary key column ${touched}` };
      }
      if (info.kind === "delete" || info.kind === "update" || info.kind === "truncate") {
        // The WHERE clause is agent-supplied, so evaluate it inside a READ ONLY transaction.
        await this.pg.exec("BEGIN TRANSACTION READ ONLY");
        try {
          const n = await this.pg.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${q(table)}${info.where ? ` WHERE ${info.where}` : ""}`,
          );
          if ((n.rows[0]?.n ?? 0) > MAX_SNAPSHOT_ROWS) return { reversible: false, why: `affects more than ${MAX_SNAPSHOT_ROWS} rows` };
        } catch (e) {
          return { reversible: false, why: `could not evaluate WHERE clause: ${(e as Error).message}` };
        } finally {
          await this.pg.exec("ROLLBACK");
        }
      }
      return { reversible: true };
    });
  }

  /** Execute a write and capture what is needed to undo it, atomically. */
  async writeWithSnapshot(info: SqlInfo): Promise<{ snapshot: DbSnapshot; affected: number; rows?: unknown[] }> {
    const table = info.table!;
    return this.serial(async () => {
      await this.pg.exec("BEGIN");
      try {
        await this.pg.exec("SET LOCAL statement_timeout = '10s'");
        let snapshot: DbSnapshot;
        let affected = 0;
        let rows: unknown[] | undefined;
        const where = info.where ? ` WHERE ${info.where}` : "";
        switch (info.kind) {
          case "delete":
          case "truncate": {
            const before = await this.pg.query<Record<string, unknown>>(`SELECT * FROM ${q(table)}${where}`);
            if (before.rows.length > MAX_SNAPSHOT_ROWS) throw new Error("too many rows to snapshot");
            // Capture rows that ON DELETE CASCADE will remove from child tables (one level; deeper is held).
            const children: { table: string; rows: Record<string, unknown>[] }[] = [];
            if (info.kind === "delete") {
              for (const ref of (await this.referencing(table)).filter((r) => r.deltype === "c")) {
                const rows = await this.pg.query<Record<string, unknown>>(
                  `SELECT * FROM ${q(ref.child)} WHERE (${ref.child_cols.map(q).join(", ")}) IN (SELECT ${ref.parent_cols.map(q).join(", ")} FROM ${q(table)}${where})`,
                );
                if (rows.rows.length > MAX_SNAPSHOT_ROWS) throw new Error("too many cascaded rows to snapshot");
                if (rows.rows.length) children.push({ table: ref.child, rows: rows.rows });
              }
            }
            const r = await this.pg.query(info.statement);
            affected = info.kind === "truncate" ? before.rows.length : (r.affectedRows ?? 0);
            snapshot = { op: info.kind, table, rows: before.rows, children };
            break;
          }
          case "update": {
            const pk = await this.pkOf(table);
            const before = await this.pg.query<Record<string, unknown>>(`SELECT * FROM ${q(table)}${where}`);
            if (before.rows.length > MAX_SNAPSHOT_ROWS) throw new Error("too many rows to snapshot");
            const r = await this.pg.query(info.statement);
            affected = r.affectedRows ?? 0;
            snapshot = { op: "update", table, pk, rows: before.rows };
            break;
          }
          case "insert": {
            const pk = await this.pkOf(table);
            const r = await this.pg.query<Record<string, unknown>>(`${info.statement} RETURNING ${pk.map(q).join(", ")}`);
            affected = r.rows.length;
            snapshot = { op: "insert", table, pk, keys: r.rows };
            break;
          }
          case "drop_table": {
            const trashName = `${table}__${Date.now()}`;
            await this.pg.exec(`CREATE SCHEMA IF NOT EXISTS ${TRASH}`);
            await this.pg.exec(`ALTER TABLE ${q(table)} RENAME TO ${q(trashName)}`);
            await this.pg.exec(`ALTER TABLE ${q(trashName)} SET SCHEMA ${TRASH}`);
            snapshot = { op: "drop_table", table, trashName };
            break;
          }
          case "create_table": {
            await this.pg.query(info.statement);
            snapshot = { op: "create_table", table };
            break;
          }
          default:
            throw new Error(`cannot snapshot ${info.kind}`);
        }
        await this.pg.exec("COMMIT");
        return { snapshot, affected, rows };
      } catch (e) {
        await this.pg.exec("ROLLBACK");
        throw e;
      }
    });
  }

  /** Run a statement a human released from the outbox. No snapshot: it was held because none was possible. */
  async executeReleased(statement: string) {
    const info = classifySql(statement);
    if (info.error && /one SQL statement|internal/.test(info.error)) throw new Error(info.error);
    return this.serial(async () => {
      await this.pg.exec("BEGIN");
      try {
        await this.pg.exec("SET LOCAL statement_timeout = '30s'");
        const r = await this.pg.query(info.statement);
        await this.pg.exec("COMMIT");
        return { affected: r.affectedRows ?? r.rows.length };
      } catch (e) {
        await this.pg.exec("ROLLBACK");
        throw e;
      }
    });
  }

  async undo(s: DbSnapshot): Promise<string> {
    return this.serial(async () => {
      await this.pg.exec("BEGIN");
      try {
        let msg = "";
        const insertRows = async (table: string, rows: Record<string, unknown>[]) => {
          for (const row of rows) {
            const cols = Object.keys(row);
            await this.pg.query(
              `INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
              cols.map((c) => row[c]),
            );
          }
        };
        const pkWhere = (pk: string[], offset = 0) => pk.map((c, i) => `${q(c)} = $${i + 1 + offset}`).join(" AND ");
        switch (s.op) {
          case "delete":
          case "truncate":
            await insertRows(s.table, s.rows);
            for (const c of s.children ?? []) await insertRows(c.table, c.rows);
            msg = `restored ${s.rows.length} row(s) to ${s.table}` + (s.children ?? []).map((c) => ` and ${c.rows.length} cascaded row(s) to ${c.table}`).join("");
            break;
          case "update":
            for (const row of s.rows) {
              const cols = Object.keys(row).filter((c) => !s.pk.includes(c));
              await this.pg.query(
                `UPDATE ${q(s.table)} SET ${cols.map((c, i) => `${q(c)} = $${i + 1}`).join(", ")} WHERE ${pkWhere(s.pk, cols.length)}`,
                [...cols.map((c) => row[c]), ...s.pk.map((c) => row[c])],
              );
            }
            msg = `reverted ${s.rows.length} row(s) in ${s.table}`;
            break;
          case "insert":
            for (const key of s.keys) {
              await this.pg.query(`DELETE FROM ${q(s.table)} WHERE ${pkWhere(s.pk)}`, s.pk.map((c) => key[c]));
            }
            msg = `removed ${s.keys.length} inserted row(s) from ${s.table}`;
            break;
          case "drop_table":
            if (await this.exists(s.table)) throw new Error(`a new table named ${s.table} exists; rename it first`);
            await this.pg.exec(`ALTER TABLE ${TRASH}.${q(s.trashName)} SET SCHEMA public`);
            await this.pg.exec(`ALTER TABLE ${q(s.trashName)} RENAME TO ${q(s.table)}`);
            msg = `restored table ${s.table}`;
            break;
          case "create_table":
            await this.pg.exec(`DROP TABLE ${q(s.table)}`);
            msg = `dropped table ${s.table} created by the agent`;
            break;
        }
        await this.pg.exec("COMMIT");
        return msg;
      } catch (e) {
        await this.pg.exec("ROLLBACK");
        throw e;
      }
    });
  }
}
