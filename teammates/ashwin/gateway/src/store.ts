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
      flags TEXT NOT NULL DEFAULT '[]',   -- sticky per conversation: cleared only by the user ("Start fresh")
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passports (
      agent_id TEXT PRIMARY KEY REFERENCES agents(id),
      purpose TEXT NOT NULL DEFAULT '',
      apps TEXT NOT NULL,
      expires_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id TEXT NOT NULL,
      app TEXT NOT NULL,
      tool TEXT NOT NULL,
      args TEXT NOT NULL,
      kind TEXT NOT NULL,           -- view | change | send | guard | request
      decision TEXT NOT NULL,       -- allow | save | hold | deny | ask
      summary TEXT NOT NULL,        -- plain-language sentence for the feed
      reason TEXT NOT NULL,
      result TEXT,
      snapshot_id INTEGER,
      outbox_id INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT NOT NULL,
      undone_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      payload TEXT NOT NULL,
      summary TEXT NOT NULL,
      risky INTEGER NOT NULL,
      warnings TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,         -- waiting | sending | sent | cancelled | failed
      send_at INTEGER,
      result TEXT,
      decided_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id TEXT NOT NULL,
      need TEXT NOT NULL,           -- JSON Need
      label TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,         -- pending | allowed | denied
      created_at INTEGER NOT NULL
    );
    -- demo apps
    CREATE TABLE IF NOT EXISTS emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder TEXT NOT NULL,         -- inbox | sent
      from_name TEXT NOT NULL,
      from_addr TEXT NOT NULL,
      to_addr TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      private INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cal_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      private INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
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
