'use strict';
const { all, get, run, getSettings } = require('./db');
const T = require('./time');

class AppError extends Error {
  constructor(status, code, params = {}) { super(code); this.status = status; this.code = code; this.params = params; }
}
const fail = (status, code, params) => { throw new AppError(status, code, params); };

/* ---------- audit + notifications ---------- */
function audit(actorId, action, entity, entityId, before, after, note) {
  run('INSERT INTO audit_log (actor_id, action, entity, entity_id, before_json, after_json, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
    actorId ?? null, action, entity, entityId ?? null,
    before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, note ?? null, T.nowIso());
}
function notify(userIds, n) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))];
  for (const uid of ids) {
    run('INSERT INTO notifications (user_id, type, title_th, title_en, body_th, body_en, link, urgent, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      uid, n.type, n.th, n.en, n.body_th ?? null, n.body_en ?? null, n.link ?? null, n.urgent ? 1 : 0, T.nowIso());
  }
}

/* ---------- scope / permissions ---------- */
function managedBranchIds(user) {
  if (user.role === 'admin') return all('SELECT id FROM branches').map(b => b.id);
  if (user.role === 'manager') return all('SELECT branch_id FROM manager_branches WHERE user_id = ?', user.id).map(r => r.branch_id);
  return [];
}
function canManageBranch(user, branchId) {
  if (user.role === 'admin') return true;
  if (user.role !== 'manager') return false;
  return !!get('SELECT 1 FROM manager_branches WHERE user_id = ? AND branch_id = ?', user.id, branchId);
}
function canManageUser(user, target) {
  if (!target) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'manager' || target.id === user.id) return false;
  return canManageBranch(user, target.branch_id);
}
function approversForBranch(branchId) {
  return all(`SELECT DISTINCT u.id FROM users u LEFT JOIN manager_branches mb ON mb.user_id = u.id
    WHERE u.active = 1 AND (u.role = 'admin' OR (u.role = 'manager' AND mb.branch_id = ?))`, branchId).map(r => r.id);
}
function requireManager(user) { if (!['admin', 'manager'].includes(user.role)) fail(403, 'FORBIDDEN'); }
function requireAdmin(user) { if (user.role !== 'admin') fail(403, 'FORBIDDEN'); }

function branchTz(branchId) { return (get('SELECT timezone FROM branches WHERE id = ?', branchId) || {}).timezone || 'Asia/Bangkok'; }
function userById(id) { return get('SELECT * FROM users WHERE id = ?', id); }

/* ---------- conflicts ---------- */
/**
 * Check assigning `userId` to a time range.
 * returns { errors: [{code, params}], warnings: [...] }
 */
function checkAssignment({ userId, branchId, positionId, startUtc, endUtc, localDate, excludeShiftIds = [], strict = false }) {
  const errors = [], warnings = [];
  if (!userId) return { errors, warnings };
  const u = userById(userId);
  if (!u || !u.active) { errors.push({ code: 'USER_INACTIVE' }); return { errors, warnings }; }
  const ex = excludeShiftIds.filter(Boolean);
  const exSql = ex.length ? ` AND id NOT IN (${ex.map(() => '?').join(',')})` : '';
  const overlaps = all(`SELECT id, local_date, start_local, end_local FROM shifts WHERE user_id = ? AND start_utc < ? AND end_utc > ?${exSql}`,
    userId, endUtc, startUtc, ...ex);
  for (const o of overlaps) errors.push({ code: 'CONFLICT_OVERLAP', params: { name: u.name, date: o.local_date, time: `${o.start_local}-${o.end_local}` } });
  const leave = get(`SELECT id, start_date, end_date, unit FROM leave_requests WHERE user_id = ? AND status IN ('approved','cancel_requested') AND start_date <= ? AND end_date >= ?`,
    userId, localDate, localDate);
  if (leave) (leave.unit === 'full' ? errors : warnings).push({ code: 'CONFLICT_LEAVE', params: { name: u.name, date: localDate } });
  if (u.branch_id && branchId && u.branch_id !== branchId) (strict ? errors : warnings).push({ code: 'CONFLICT_BRANCH', params: { name: u.name } });
  if (positionId) {
    const q = get('SELECT 1 FROM user_positions WHERE user_id = ? AND position_id = ?', userId, positionId) || (u.position_id === positionId);
    if (!q) (strict ? errors : warnings).push({ code: 'CONFLICT_POSITION', params: { name: u.name } });
  }
  // availability (warning only)
  const wd = T.weekday(localDate);
  const av = all('SELECT * FROM availability WHERE user_id = ? AND weekday = ?', userId, wd);
  if (av.length) {
    const tz = branchTz(branchId);
    const s = T.utcToZoned(startUtc, tz).time, e = T.utcToZoned(endUtc, tz).time;
    const ok = av.some(a => a.available && (!a.start_time || (a.start_time <= s && (e <= s ? true : (!a.end_time || a.end_time >= e)))));
    if (!ok) warnings.push({ code: 'CONFLICT_AVAILABILITY', params: { name: u.name, date: localDate } });
  }
  return { errors, warnings };
}

/* ---------- time calc ---------- */
function entryStats(entry, shift) {
  const s = getSettings();
  const now = T.nowIso();
  const out = entry.clock_out_utc || now;
  const brks = all('SELECT * FROM breaks WHERE time_entry_id = ?', entry.id);
  let unpaidBreak = 0, paidBreak = 0;
  for (const b of brks) { const m = Math.max(0, T.minutes(b.start_utc, b.end_utc || now)); if (b.paid) paidBreak += m; else unpaidBreak += m; }
  const gross = Math.max(0, T.minutes(entry.clock_in_utc, out));
  const worked = Math.max(0, gross - unpaidBreak);
  let late = 0, early = 0, over = 0, scheduled = 0;
  if (shift) {
    scheduled = T.minutes(shift.start_utc, shift.end_utc) - (shift.break_paid ? 0 : shift.break_minutes);
    late = Math.max(0, T.minutes(shift.start_utc, entry.clock_in_utc));
    if (entry.clock_out_utc) {
      early = Math.max(0, T.minutes(entry.clock_out_utc, shift.end_utc));
      over = Math.max(0, T.minutes(shift.end_utc, entry.clock_out_utc));
    }
  }
  return {
    gross_min: gross, worked_min: worked, unpaid_break_min: unpaidBreak, paid_break_min: paidBreak, scheduled_min: scheduled,
    late_min: late > s.late_grace_min ? late : 0, early_min: early > s.early_grace_min ? early : 0,
    over_min: over > s.over_grace_min ? over : 0, open_break: brks.some(b => !b.end_utc),
  };
}

/* ---------- leave ---------- */
function leaveDays(req) {
  const s = getSettings();
  if (req.unit === 'half') return 0.5;
  if (req.unit === 'hours') return Math.round((Number(req.hours || 0) / (s.hours_per_day || 8)) * 100) / 100;
  return T.daysBetween(req.start_date, req.end_date);
}
function leaveBalances(userId, year) {
  const types = all('SELECT * FROM leave_types WHERE active = 1 ORDER BY sort, id');
  return types.map(t => {
    const q = get('SELECT quota_days FROM leave_quotas WHERE user_id = ? AND leave_type_id = ? AND year = ?', userId, t.id, year);
    const quota = q && q.quota_days != null ? q.quota_days : t.default_quota_days;
    const used = get(`SELECT COALESCE(SUM(days),0) AS d FROM leave_requests WHERE user_id = ? AND leave_type_id = ? AND status IN ('approved','cancel_requested') AND substr(start_date,1,4) = ?`, userId, t.id, String(year)).d;
    const pending = get(`SELECT COALESCE(SUM(days),0) AS d FROM leave_requests WHERE user_id = ? AND leave_type_id = ? AND status IN ('pending','info_requested') AND substr(start_date,1,4) = ?`, userId, t.id, String(year)).d;
    return { leave_type_id: t.id, name_th: t.name_th, name_en: t.name_en, color: t.color, quota, used, pending, remaining: quota == null ? null : Math.round((quota - used) * 100) / 100 };
  });
}
function leaveAffectedShifts(req) {
  const linked = all('SELECT shift_id FROM leave_request_shifts WHERE leave_request_id = ?', req.id).map(r => r.shift_id);
  let rows = [];
  if (req.unit === 'full') {
    rows = all(`SELECT * FROM shifts WHERE (user_id = ? OR (original_user_id = ? AND leave_request_id = ?)) AND local_date BETWEEN ? AND ?`,
      req.user_id, req.user_id, req.id, req.start_date, req.end_date);
  }
  for (const id of linked) if (!rows.find(r => r.id === id)) { const s = get('SELECT * FROM shifts WHERE id = ?', id); if (s) rows.push(s); }
  return rows.sort((a, b) => a.start_utc.localeCompare(b.start_utc));
}

/* ---------- swaps ---------- */
function validateSwap(sw) {
  const errors = [];
  const now = T.nowIso();
  const a = get('SELECT * FROM shifts WHERE id = ?', sw.requester_shift_id);
  if (!a) return [{ code: 'SHIFT_NOT_FOUND' }];
  if (a.user_id !== sw.requester_id) errors.push({ code: 'SWAP_NOT_OWNER' });
  if (a.status !== 'published') errors.push({ code: 'SWAP_NOT_PUBLISHED' });
  if (a.start_utc <= now) errors.push({ code: 'SWAP_STARTED' });
  const target = userById(sw.target_user_id);
  if (!target || !target.active) errors.push({ code: 'USER_INACTIVE' });
  if (target && target.id === sw.requester_id) errors.push({ code: 'SWAP_SELF' });
  let b = null;
  if (sw.kind === 'swap') {
    b = get('SELECT * FROM shifts WHERE id = ?', sw.target_shift_id);
    if (!b) errors.push({ code: 'SHIFT_NOT_FOUND' });
    else {
      if (b.user_id !== sw.target_user_id) errors.push({ code: 'SWAP_TARGET_CHANGED' });
      if (b.status !== 'published') errors.push({ code: 'SWAP_NOT_PUBLISHED' });
      if (b.start_utc <= now) errors.push({ code: 'SWAP_STARTED' });
    }
  }
  if (errors.length || !target) return errors;
  const ex = [a.id, b && b.id];
  const r1 = checkAssignment({ userId: target.id, branchId: a.branch_id, positionId: a.position_id, startUtc: a.start_utc, endUtc: a.end_utc, localDate: a.local_date, excludeShiftIds: ex, strict: true });
  errors.push(...r1.errors);
  if (b) {
    const r2 = checkAssignment({ userId: sw.requester_id, branchId: b.branch_id, positionId: b.position_id, startUtc: b.start_utc, endUtc: b.end_utc, localDate: b.local_date, excludeShiftIds: ex, strict: true });
    errors.push(...r2.errors);
  }
  return errors;
}

/* ---------- formatting for bilingual notifications ---------- */
function shiftLabel(shift) {
  if (!shift) return '';
  const br = get('SELECT name FROM branches WHERE id = ?', shift.branch_id);
  return `${shift.local_date} ${shift.start_local}-${shift.end_local}${br ? ' · ' + br.name : ''}`;
}

module.exports = {
  AppError, fail, audit, notify, managedBranchIds, canManageBranch, canManageUser, approversForBranch,
  requireManager, requireAdmin, branchTz, userById, checkAssignment, entryStats, leaveDays, leaveBalances,
  leaveAffectedShifts, validateSwap, shiftLabel,
};
