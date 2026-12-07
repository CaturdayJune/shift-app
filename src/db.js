'use strict';
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'shiftapp.db');

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok',
  address TEXT, lat REAL, lng REAL, radius_m INTEGER DEFAULT 200, active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER, created_at TEXT, updated_by INTEGER, updated_at TEXT);
CREATE TABLE IF NOT EXISTS positions (id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT DEFAULT '#4f6bed', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT,
  password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin','manager','employee')),
  branch_id INTEGER REFERENCES branches(id), position_id INTEGER REFERENCES positions(id),
  employee_code TEXT, lang TEXT NOT NULL DEFAULT 'th', active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER, created_at TEXT, updated_by INTEGER, updated_at TEXT);
CREATE TABLE IF NOT EXISTS user_positions (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, position_id INTEGER NOT NULL REFERENCES positions(id) ON DELETE CASCADE, PRIMARY KEY (user_id, position_id));
CREATE TABLE IF NOT EXISTS manager_branches (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE, PRIMARY KEY (user_id, branch_id));
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS availability (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL, start_time TEXT, end_time TEXT, available INTEGER NOT NULL DEFAULT 1, note TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES branches(id), position_id INTEGER REFERENCES positions(id),
  user_id INTEGER REFERENCES users(id), original_user_id INTEGER REFERENCES users(id),
  local_date TEXT NOT NULL, start_local TEXT NOT NULL, end_local TEXT NOT NULL,
  start_utc TEXT NOT NULL, end_utc TEXT NOT NULL, break_minutes INTEGER NOT NULL DEFAULT 0, break_paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')), dirty INTEGER NOT NULL DEFAULT 0,
  needs_cover INTEGER NOT NULL DEFAULT 0, cover_reason TEXT, leave_request_id INTEGER, note TEXT,
  reminder_sent INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER, created_at TEXT, updated_by INTEGER, updated_at TEXT, published_at TEXT);
CREATE INDEX IF NOT EXISTS idx_shifts_date ON shifts(local_date);
CREATE INDEX IF NOT EXISTS idx_shifts_user ON shifts(user_id, start_utc);
CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
  branch_id INTEGER REFERENCES branches(id),
  clock_in_utc TEXT NOT NULL, clock_out_utc TEXT,
  in_lat REAL, in_lng REAL, out_lat REAL, out_lng REAL, geo_flag TEXT,
  off_schedule INTEGER NOT NULL DEFAULT 0, off_schedule_reason TEXT,
  review_status TEXT NOT NULL DEFAULT 'none' CHECK (review_status IN ('none','pending','reviewed')),
  review_reasons TEXT, ot_approved_min INTEGER NOT NULL DEFAULT 0, reviewed_by INTEGER, reviewed_at TEXT, review_note TEXT,
  forgot_notified INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'clock',
  created_at TEXT, updated_by INTEGER, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_te_user ON time_entries(user_id, clock_in_utc);
CREATE TABLE IF NOT EXISTS breaks (id INTEGER PRIMARY KEY, time_entry_id INTEGER NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE, start_utc TEXT NOT NULL, end_utc TEXT, paid INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS time_corrections (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), time_entry_id INTEGER REFERENCES time_entries(id) ON DELETE SET NULL,
  shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL, work_date TEXT NOT NULL,
  new_in_utc TEXT, new_out_utc TEXT, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  approver_id INTEGER, decided_by INTEGER, decided_at TEXT, decision_note TEXT, old_values TEXT, new_values TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS leave_types (
  id INTEGER PRIMARY KEY, name_th TEXT NOT NULL, name_en TEXT NOT NULL, paid INTEGER NOT NULL DEFAULT 1,
  default_quota_days REAL, requires_doc INTEGER NOT NULL DEFAULT 0, color TEXT DEFAULT '#22a06b', active INTEGER NOT NULL DEFAULT 1, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS leave_quotas (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE, year INTEGER NOT NULL, quota_days REAL, PRIMARY KEY (user_id, leave_type_id, year));
CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), leave_type_id INTEGER NOT NULL REFERENCES leave_types(id),
  start_date TEXT NOT NULL, end_date TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'full' CHECK (unit IN ('full','half','hours')),
  half TEXT, hours REAL, start_time TEXT, days REAL NOT NULL DEFAULT 0, reason TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','info_requested','approved','rejected','cancelled','cancel_requested')),
  is_emergency INTEGER NOT NULL DEFAULT 0, expected_duration TEXT, approver_id INTEGER REFERENCES users(id),
  decided_by INTEGER, decided_at TEXT, decision_note TEXT, info_request TEXT, cancel_reason TEXT,
  submitted_at TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS leave_request_shifts (leave_request_id INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE, shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE, PRIMARY KEY (leave_request_id, shift_id));
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), leave_request_id INTEGER REFERENCES leave_requests(id) ON DELETE CASCADE,
  filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, stored_name TEXT NOT NULL, uploaded_at TEXT);
CREATE TABLE IF NOT EXISTS swap_requests (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('swap','cover')),
  requester_id INTEGER NOT NULL REFERENCES users(id), requester_shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  target_user_id INTEGER NOT NULL REFERENCES users(id), target_shift_id INTEGER REFERENCES shifts(id) ON DELETE CASCADE,
  reason TEXT, status TEXT NOT NULL DEFAULT 'pending_peer' CHECK (status IN ('pending_peer','peer_declined','pending_manager','approved','rejected','cancelled','expired')),
  peer_note TEXT, peer_responded_at TEXT, decided_by INTEGER, decided_at TEXT, decision_note TEXT, expires_at TEXT NOT NULL, created_at TEXT);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, type TEXT NOT NULL,
  title_th TEXT NOT NULL, title_en TEXT NOT NULL, body_th TEXT, body_en TEXT, link TEXT, urgent INTEGER NOT NULL DEFAULT 0, read_at TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read_at);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY, actor_id INTEGER, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER, before_json TEXT, after_json TEXT, note TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
`;
db.exec(SCHEMA);
// migrations for databases created by older versions
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'signup_status'").get()) {
  db.exec("ALTER TABLE users ADD COLUMN signup_status TEXT"); // NULL = normal account, 'pending' / 'rejected' = self sign-up
}

const all = (sql, ...p) => db.prepare(sql).all(...p).map(r => ({ ...r }));
const get = (sql, ...p) => { const r = db.prepare(sql).get(...p); return r ? { ...r } : null; };
const run = (sql, ...p) => db.prepare(sql).run(...p);
let txDepth = 0;
function tx(fn) {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
  finally { txDepth--; }
}

const DEFAULT_SETTINGS = {
  company_name: 'Demo Company Co., Ltd.',
  leave_enabled: true,
  late_grace_min: 5,
  early_grace_min: 5,
  over_grace_min: 10,
  clock_in_early_min: 60,
  geo_mode: 'off',            // off | flag | require
  hours_per_day: 8,
  emergency_doc_days: 3,
  forgot_clockout_min: 30,
  shift_reminder_min: 60,
  unassign_on_leave: true,
  default_break_minutes: 60,
  default_break_paid: false,
  allow_off_schedule_clock: true,
  allow_signup: true,         // let people create an account themselves (needs approval)
};
function getSettings() {
  const r = get('SELECT data FROM settings WHERE id = 1');
  return { ...DEFAULT_SETTINGS, ...(r ? JSON.parse(r.data) : {}) };
}
function saveSettings(s) {
  run('INSERT INTO settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', JSON.stringify(s));
}

module.exports = { db, all, get, run, tx, getSettings, saveSettings, DATA_DIR, DEFAULT_SETTINGS };
