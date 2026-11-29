// Persistencia local (SQLite integrado en Node >= 22.13). Solo se guardan IDs de miembro de Cobot.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS devices (
      token_hash TEXT PRIMARY KEY,          -- sha256 del token de la cookie, nunca el token
      member_id  TEXT NOT NULL,             -- ID de membresía de Cobot. Ningún otro dato personal.
      created_at INTEGER NOT NULL,
      last_seen  INTEGER
    );
    CREATE TABLE IF NOT EXISTS visits (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id  TEXT NOT NULL,
      day        TEXT NOT NULL,             -- YYYY-MM-DD local
      check_in   INTEGER NOT NULL,          -- epoch ms
      check_out  INTEGER,
      auto_closed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS visits_member_day ON visits(member_id, day);
    CREATE TABLE IF NOT EXISTS day_charges (
      member_id  TEXT NOT NULL,
      day        TEXT NOT NULL,
      product_id TEXT NOT NULL,
      pass_id    TEXT,
      units      REAL NOT NULL,
      reason     TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (member_id, day)
    );
    CREATE TABLE IF NOT EXISTS passes (
      id          TEXT PRIMARY KEY,         -- id del time pass en Cobot
      member_id   TEXT NOT NULL,
      cobot_name  TEXT NOT NULL,            -- nombre del producto (no es dato personal)
      product_id  TEXT NOT NULL,
      units       REAL NOT NULL,
      valid_from  TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      first_seen  INTEGER NOT NULL,
      gone_at     TEXT                      -- día en que dejó de aparecer en Cobot
    );
    CREATE INDEX IF NOT EXISTS passes_member ON passes(member_id);
    -- Cola de escritura hacia Cobot: borrar los pases ya gastados. Se reintenta hasta confirmar.
    CREATE TABLE IF NOT EXISTS cobot_outbox (
      pass_id    TEXT PRIMARY KEY,
      member_id  TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'pending',   -- pending | done | failed
      attempts   INTEGER NOT NULL DEFAULT 0,
      next_try   INTEGER NOT NULL,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      done_at    INTEGER
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, member_id TEXT, event TEXT NOT NULL, detail TEXT
    );
  `);
  // Migración: bases creadas antes de existir la columna.
  try { db.exec('ALTER TABLE passes ADD COLUMN deleted_by_app INTEGER NOT NULL DEFAULT 0'); } catch { /* ya existe */ }
  return db;
}
