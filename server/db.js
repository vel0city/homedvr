import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// HOMEDVR_DB overrides the location (tests use ':memory:')
const DB_PATH = process.env.HOMEDVR_DB || path.join(__dirname, '..', 'homedvr.db');

let db;

export function getDb() {
  if (!db) {
    db = new DatabaseSync(DB_PATH);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db);
  }
  return db;
}

/** Run a function inside a BEGIN/COMMIT transaction. Rolls back on error. */
export function transaction(fn) {
  const db = getDb();
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function addColumnIfMissing(db, table, column, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guide_number TEXT NOT NULL UNIQUE,
      guide_name TEXT NOT NULL,
      stream_url TEXT NOT NULL,
      hd INTEGER DEFAULT 0,
      favorite INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0,
      updated_at INTEGER DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS programs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_guide_number TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT,
      description TEXT,
      start_time INTEGER NOT NULL,
      end_time INTEGER NOT NULL,
      category TEXT,
      season INTEGER,
      episode INTEGER,
      original_air_date TEXT,
      is_new INTEGER DEFAULT 0,
      series_id TEXT,
      program_id TEXT,
      UNIQUE(channel_guide_number, start_time)
    );
    CREATE INDEX IF NOT EXISTS idx_programs_channel_time
      ON programs(channel_guide_number, start_time, end_time);

    CREATE TABLE IF NOT EXISTS series_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      channel_guide_number TEXT,
      keep_count INTEGER DEFAULT 10,
      record_new_only INTEGER DEFAULT 1,
      created_at INTEGER DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS recordings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subtitle TEXT,
      description TEXT,
      channel_guide_number TEXT,
      channel_name TEXT,
      start_time INTEGER NOT NULL,
      end_time INTEGER NOT NULL,
      duration INTEGER,
      filename TEXT,
      filepath TEXT,
      filesize INTEGER,
      status TEXT DEFAULT 'scheduled',
      series_rule_id INTEGER REFERENCES series_rules(id) ON DELETE SET NULL,
      device_recording_id TEXT,
      season INTEGER,
      episode INTEGER,
      created_at INTEGER DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_recordings_status ON recordings(status);
    CREATE INDEX IF NOT EXISTS idx_recordings_start ON recordings(start_time);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS artwork_cache (
      title TEXT PRIMARY KEY,
      url   TEXT,
      fetched_at INTEGER DEFAULT (unixepoch())
    );
  `);

  // Additive migrations for series_rules
  addColumnIfMissing(db, 'series_rules', 'padding_before', 'INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'series_rules', 'padding_after',  'INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'series_rules', 'skip_duplicates','INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'series_rules', 'priority',       'INTEGER DEFAULT 5');

  // record_new_only was a duplicate of skip_duplicates (and was always stored as 1
  // due to a bug). Fold it into skip_duplicates, which is what the UI shows/toggles.
  // Idempotent: new rules are inserted with record_new_only = 0.
  db.exec(`UPDATE series_rules SET skip_duplicates = 1, record_new_only = 0 WHERE record_new_only = 1`);

  // SiliconDust DVR linkage. A series rule with hdhr_rule_id is recorded by the
  // device itself; recordings rows with hdhr_rule_id + status 'scheduled' are a
  // mirror of the device's upcoming list and must never be started by FFmpeg.
  addColumnIfMissing(db, 'series_rules', 'hdhr_series_id', 'TEXT');
  addColumnIfMissing(db, 'series_rules', 'hdhr_rule_id',   'TEXT');
  addColumnIfMissing(db, 'recordings',   'hdhr_rule_id',   'TEXT');
  addColumnIfMissing(db, 'recordings',   'hdhr_series_id', 'TEXT');

  // H.264 transcode queue (see recordings/transcode-queue.js).
  //  - Local FFmpeg recordings: the converted MKV replaces filepath.
  //  - Device recordings: the converted local copy goes in local_filepath; the
  //    device original (filepath = PlayURL) is kept.
  // transcode_status: NULL | queued | running | done | failed
  addColumnIfMissing(db, 'recordings',   'transcode_status', 'TEXT');
  addColumnIfMissing(db, 'recordings',   'transcode_error',  'TEXT');
  addColumnIfMissing(db, 'recordings',   'local_filepath',   'TEXT');
  addColumnIfMissing(db, 'recordings',   'local_filesize',   'INTEGER');
  // Per-series: copy this show's device recordings to local storage (as H.264)
  addColumnIfMissing(db, 'series_rules', 'sync_local',       'INTEGER DEFAULT 0');
}

export function getSetting(key, defaultValue = null) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : defaultValue;
}

export function setSetting(key, value) {
  getDb()
    .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
    .run(key, String(value));
}
