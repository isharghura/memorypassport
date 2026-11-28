import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

export type Db = DatabaseSync;

export function openStore(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      taint TEXT NOT NULL DEFAULT '[]',  -- sticky: survives lease changes, cleared only by the user
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leases (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      task TEXT NOT NULL,
      grants TEXT NOT NULL,
      rationale TEXT,
      status TEXT NOT NULL,          -- proposed | active | expired | revoked
      duration_minutes INTEGER NOT NULL,
      expires_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lease_id TEXT,
      agent_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      args TEXT NOT NULL,
      action TEXT NOT NULL,          -- read | write | outbound | meta
      decision TEXT NOT NULL,        -- allow | snapshot | hold | deny
      reason TEXT NOT NULL,
      result TEXT,
      snapshot_id INTEGER,
      outbox_id INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,            -- db | file
      data TEXT NOT NULL,
      undone_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lease_id TEXT,
      agent_id TEXT NOT NULL,
      kind TEXT NOT NULL,            -- email | sql
      payload TEXT NOT NULL,
      risk TEXT NOT NULL,            -- normal | high
      risk_reasons TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,          -- held | released | rejected
      release_at INTEGER,
      result TEXT,
      decided_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS access_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lease_id TEXT,
      agent_id TEXT NOT NULL,
      need TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,          -- pending | approved | denied
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS issues (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mailbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      "to" TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      sent_at INTEGER NOT NULL
    );
  `);
  return db;
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
export const newToken = () => `mp_${randomBytes(18).toString("base64url")}`;
export const now = () => Date.now();

/** Run fn inside a transaction (node:sqlite has no transaction helper). */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
