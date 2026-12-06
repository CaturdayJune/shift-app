'use strict';
const { all, get } = require('./db');
const { fail } = require('./core');

const h = fn => (req, res, next) => { try { const r = fn(req, res); if (r !== undefined && !res.headersSent) res.json(r); } catch (e) { next(e); } };
const int = v => (v === undefined || v === null || v === '' ? null : Number.isFinite(+v) ? Math.trunc(+v) : null);
const str = (v, max = 2000) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
const reqd = (v, field) => { if (v === null || v === undefined || v === '') fail(400, 'FIELD_REQUIRED', { field }); return v; };

const SHIFT_SELECT = `SELECT s.*, u.name AS user_name, ou.name AS original_user_name, p.name AS position_name, p.color AS position_color,
  b.name AS branch_name, b.timezone AS timezone
  FROM shifts s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users ou ON ou.id = s.original_user_id
  LEFT JOIN positions p ON p.id = s.position_id JOIN branches b ON b.id = s.branch_id`;
const shiftById = id => get(`${SHIFT_SELECT} WHERE s.id = ?`, id);
const shiftsWhere = (where, ...p) => all(`${SHIFT_SELECT} WHERE ${where} ORDER BY s.start_utc`, ...p);
/** Pending swap info for a set of shifts, so the "current owner" stays visible while a swap waits. */
function attachPendingSwaps(shifts) {
  if (!shifts.length) return shifts;
  const ids = shifts.map(s => s.id);
  const q = ids.map(() => '?').join(',');
  const rows = all(`SELECT id, requester_shift_id, target_shift_id, status, kind FROM swap_requests WHERE status IN ('pending_peer','pending_manager') AND (requester_shift_id IN (${q}) OR target_shift_id IN (${q}))`, ...ids, ...ids);
  for (const s of shifts) s.pending_swap = rows.find(r => r.requester_shift_id === s.id || r.target_shift_id === s.id) || null;
  return shifts;
}
const publicShift = s => ({ id: s.id, branch_id: s.branch_id, branch_name: s.branch_name, timezone: s.timezone, position_id: s.position_id,
  position_name: s.position_name, position_color: s.position_color, user_id: s.user_id, user_name: s.user_name, local_date: s.local_date,
  start_local: s.start_local, end_local: s.end_local, start_utc: s.start_utc, end_utc: s.end_utc, status: s.status });

module.exports = { h, int, str, reqd, SHIFT_SELECT, shiftById, shiftsWhere, attachPendingSwaps, publicShift };
