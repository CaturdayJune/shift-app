'use strict';
const express = require('express');
const { all, get, run, tx, getSettings } = require('./db');
const C = require('./core');
const T = require('./time');
const { h, int, str, reqd, shiftById, shiftsWhere, attachPendingSwaps, publicShift } = require('./helpers');

const r = express.Router();
const { fail } = C;

/* ---------------- shifts ---------------- */
r.get('/shifts', h(req => {
  const u = req.user;
  const from = T.isDate(req.query.from) ? req.query.from : T.todayIn(C.branchTz(u.branch_id));
  const to = T.isDate(req.query.to) ? req.query.to : T.addDays(from, 6);
  if (T.daysBetween(from, to) > 62) fail(400, 'RANGE_TOO_LARGE');
  if (req.query.colleagues) {
    const shifts = shiftsWhere(`s.branch_id = ? AND s.status = 'published' AND s.local_date BETWEEN ? AND ?`, u.branch_id, from, to).map(publicShift);
    return { shifts };
  }
  if (req.query.mine || !['admin', 'manager'].includes(u.role)) {
    const shifts = attachPendingSwaps(shiftsWhere(`s.status = 'published' AND s.local_date BETWEEN ? AND ? AND (s.user_id = ? OR (s.original_user_id = ? AND s.needs_cover = 1))`, from, to, u.id, u.id));
    const leaves = all(`SELECT l.id, l.start_date, l.end_date, l.unit, l.status, l.is_emergency, lt.name_th, lt.name_en, lt.color FROM leave_requests l JOIN leave_types lt ON lt.id = l.leave_type_id
      WHERE l.user_id = ? AND l.status IN ('pending','info_requested','approved','cancel_requested') AND l.start_date <= ? AND l.end_date >= ?`, u.id, to, from);
    return { shifts, leaves };
  }
  const managed = C.managedBranchIds(u);
  let branchIds = managed;
  if (req.query.branch_id) { const b = int(req.query.branch_id); if (!managed.includes(b)) fail(403, 'FORBIDDEN'); branchIds = [b]; }
  if (!branchIds.length) return { shifts: [], leaves: [] };
  const q = branchIds.map(() => '?').join(',');
  const shifts = attachPendingSwaps(shiftsWhere(`s.branch_id IN (${q}) AND s.local_date BETWEEN ? AND ?`, ...branchIds, from, to));
  for (const s of shifts) {
    if (s.user_id) {
      const c = C.checkAssignment({ userId: s.user_id, branchId: s.branch_id, positionId: s.position_id, startUtc: s.start_utc, endUtc: s.end_utc, localDate: s.local_date, excludeShiftIds: [s.id] });
      s.conflicts = c;
    }
  }
  const leaves = all(`SELECT l.id, l.user_id, l.start_date, l.end_date, l.unit, l.status, l.is_emergency, lt.name_th, lt.name_en, lt.color FROM leave_requests l
    JOIN leave_types lt ON lt.id = l.leave_type_id JOIN users u ON u.id = l.user_id
    WHERE u.branch_id IN (${q}) AND l.status IN ('pending','info_requested','approved','cancel_requested') AND l.start_date <= ? AND l.end_date >= ?`, ...branchIds, to, from);
  const availability = all(`SELECT a.* FROM availability a JOIN users u ON u.id = a.user_id WHERE u.branch_id IN (${q})`, ...branchIds);
  return { shifts, leaves, availability };
}));

function parseShiftBody(b, existing) {
  const branch_id = int(b.branch_id ?? existing?.branch_id);
  reqd(branch_id, 'branch_id');
  const branch = get('SELECT * FROM branches WHERE id = ?', branch_id); if (!branch) fail(400, 'BAD_BRANCH');
  const date = b.date ?? existing?.local_date; if (!T.isDate(date)) fail(400, 'FIELD_REQUIRED', { field: 'date' });
  const start = b.start ?? existing?.start_local, end = b.end ?? existing?.end_local;
  if (!T.isTime(start) || !T.isTime(end)) fail(400, 'BAD_TIME');
  if (start === end) fail(400, 'BAD_TIME');
  const range = T.shiftRange(date, start, end, branch.timezone);
  const s = getSettings();
  const break_minutes = Math.max(0, int(b.break_minutes ?? existing?.break_minutes ?? s.default_break_minutes) || 0);
  if (break_minutes >= T.minutes(range.start_utc, range.end_utc)) fail(400, 'BREAK_TOO_LONG');
  return {
    branch_id, position_id: int(b.position_id !== undefined ? b.position_id : existing?.position_id),
    user_id: b.user_id !== undefined ? int(b.user_id) : (existing ? existing.user_id : null),
    local_date: date, start_local: start, end_local: end, ...range, break_minutes,
    break_paid: (b.break_paid ?? existing?.break_paid ?? s.default_break_paid) ? 1 : 0,
    note: b.note !== undefined ? str(b.note, 500) : existing?.note ?? null,
  };
}
function assertAssignable(u, data, excludeIds, force) {
  if (!C.canManageBranch(u, data.branch_id)) fail(403, 'FORBIDDEN');
  if (data.user_id) {
    const target = C.userById(data.user_id);
    if (!target) fail(400, 'USER_INACTIVE');
    if (u.role === 'manager' && target.role === 'admin') fail(403, 'FORBIDDEN');
    const c = C.checkAssignment({ userId: data.user_id, branchId: data.branch_id, positionId: data.position_id, startUtc: data.start_utc, endUtc: data.end_utc, localDate: data.local_date, excludeShiftIds: excludeIds });
    if (c.errors.length || (c.warnings.length && !force)) fail(409, 'SHIFT_CONFLICT', c);
    return c;
  }
  return { errors: [], warnings: [] };
}
function insertShift(u, d, status) {
  const now = T.nowIso();
  const info = run(`INSERT INTO shifts (branch_id, position_id, user_id, local_date, start_local, end_local, start_utc, end_utc, break_minutes, break_paid, status, needs_cover, note, created_by, created_at, updated_by, updated_at, published_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, d.branch_id, d.position_id, d.user_id, d.local_date, d.start_local, d.end_local, d.start_utc, d.end_utc,
    d.break_minutes, d.break_paid, status, d.user_id ? 0 : 1, d.note, u.id, now, u.id, now, status === 'published' ? now : null);
  const id = Number(info.lastInsertRowid);
  C.audit(u.id, 'create', 'shift', id, null, { ...d, status });
  return id;
}

r.post('/shifts/check', h(req => {
  C.requireManager(req.user);
  const d = parseShiftBody(req.body, req.body.id ? get('SELECT * FROM shifts WHERE id = ?', int(req.body.id)) : null);
  if (!d.user_id) return { errors: [], warnings: [] };
  return C.checkAssignment({ userId: d.user_id, branchId: d.branch_id, positionId: d.position_id, startUtc: d.start_utc, endUtc: d.end_utc, localDate: d.local_date, excludeShiftIds: [int(req.body.id)] });
}));

r.post('/shifts', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const d = parseShiftBody(req.body);
  assertAssignable(u, d, [], !!req.body.force);
  const status = req.body.publish ? 'published' : 'draft';
  const id = insertShift(u, d, status);
  if (status === 'published' && d.user_id) C.notify(d.user_id, { type: 'schedule', th: `มีกะใหม่: ${C.shiftLabel(d)}`, en: `New shift: ${C.shiftLabel(d)}`, link: '#/schedule' });
  return { ok: true, shift: shiftById(id) };
})));

r.put('/shifts/:id', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const old = get('SELECT * FROM shifts WHERE id = ?', int(req.params.id));
  if (!old) fail(404, 'NOT_FOUND');
  if (!C.canManageBranch(u, old.branch_id)) fail(403, 'FORBIDDEN');
  const d = parseShiftBody(req.body, old);
  assertAssignable(u, d, [old.id], !!req.body.force);
  const now = T.nowIso();
  const needsCover = d.user_id ? 0 : 1;
  run(`UPDATE shifts SET branch_id=?, position_id=?, user_id=?, local_date=?, start_local=?, end_local=?, start_utc=?, end_utc=?, break_minutes=?, break_paid=?, note=?,
      needs_cover=?, cover_reason = CASE WHEN ? = 0 THEN NULL ELSE cover_reason END, reminder_sent = 0, updated_by=?, updated_at=? WHERE id = ?`,
    d.branch_id, d.position_id, d.user_id, d.local_date, d.start_local, d.end_local, d.start_utc, d.end_utc, d.break_minutes, d.break_paid, d.note,
    needsCover, needsCover, u.id, now, old.id);
  C.audit(u.id, 'update', 'shift', old.id, old, d);
  // pending swaps on a changed shift are no longer valid
  const changed = old.user_id !== d.user_id || old.start_utc !== d.start_utc || old.end_utc !== d.end_utc || old.branch_id !== d.branch_id;
  if (changed) {
    for (const sw of all(`SELECT * FROM swap_requests WHERE status IN ('pending_peer','pending_manager') AND (requester_shift_id = ? OR target_shift_id = ?)`, old.id, old.id)) {
      run(`UPDATE swap_requests SET status = 'cancelled', decision_note = 'shift changed by manager', decided_at = ?, decided_by = ? WHERE id = ?`, now, u.id, sw.id);
      C.notify([sw.requester_id, sw.target_user_id], { type: 'swap', th: 'คำขอแลกกะถูกยกเลิก เพราะกะมีการเปลี่ยนแปลง', en: 'Swap request cancelled because the shift was changed', link: '#/requests?tab=swap' });
    }
  }
  if (old.status === 'published' && changed) {
    const label = C.shiftLabel(d);
    if (old.user_id && old.user_id !== d.user_id) C.notify(old.user_id, { type: 'schedule', th: `กะของคุณถูกเปลี่ยน/ย้าย: ${C.shiftLabel(old)}`, en: `Your shift was changed/reassigned: ${C.shiftLabel(old)}`, link: '#/schedule' });
    if (d.user_id) C.notify(d.user_id, { type: 'schedule', th: `ตารางเปลี่ยนแปลง: ${label}`, en: `Schedule changed: ${label}`, link: '#/schedule' });
  }
  return { ok: true, shift: shiftById(old.id) };
})));

r.delete('/shifts/:id', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const s = get('SELECT * FROM shifts WHERE id = ?', int(req.params.id));
  if (!s) fail(404, 'NOT_FOUND');
  if (!C.canManageBranch(u, s.branch_id)) fail(403, 'FORBIDDEN');
  if (get('SELECT 1 FROM time_entries WHERE shift_id = ?', s.id)) fail(409, 'SHIFT_HAS_TIME');
  for (const sw of all(`SELECT * FROM swap_requests WHERE status IN ('pending_peer','pending_manager') AND (requester_shift_id = ? OR target_shift_id = ?)`, s.id, s.id))
    C.notify([sw.requester_id, sw.target_user_id], { type: 'swap', th: 'คำขอแลกกะถูกยกเลิก เพราะกะถูกลบ', en: 'Swap request cancelled because the shift was deleted', link: '#/requests?tab=swap' });
  run('DELETE FROM shifts WHERE id = ?', s.id);
  C.audit(u.id, 'delete', 'shift', s.id, s, null);
  if (s.status === 'published' && s.user_id) C.notify(s.user_id, { type: 'schedule', th: `กะถูกยกเลิก: ${C.shiftLabel(s)}`, en: `Shift cancelled: ${C.shiftLabel(s)}`, link: '#/schedule' });
  return { ok: true };
})));

r.post('/shifts/:id/copy', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const s = get('SELECT * FROM shifts WHERE id = ?', int(req.params.id));
  if (!s) fail(404, 'NOT_FOUND');
  const dates = (Array.isArray(req.body.dates) ? req.body.dates : []).filter(T.isDate).slice(0, 31);
  if (!dates.length) fail(400, 'FIELD_REQUIRED', { field: 'dates' });
  const created = [], skipped = [];
  for (const date of dates) {
    const d = parseShiftBody({ date, user_id: req.body.user_id !== undefined ? req.body.user_id : s.user_id }, s);
    if (!C.canManageBranch(u, d.branch_id)) fail(403, 'FORBIDDEN');
    if (d.user_id) {
      const c = C.checkAssignment({ userId: d.user_id, branchId: d.branch_id, positionId: d.position_id, startUtc: d.start_utc, endUtc: d.end_utc, localDate: d.local_date });
      if (c.errors.length) { skipped.push({ date, conflicts: c.errors }); d.user_id = null; }
    }
    created.push(insertShift(u, d, 'draft'));
  }
  return { ok: true, created: created.length, skipped };
})));

r.post('/shifts/copy-week', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const branchId = int(req.body.branch_id); if (!C.canManageBranch(u, branchId)) fail(403, 'FORBIDDEN');
  const fromWeek = T.isDate(req.body.from_week) ? T.startOfWeek(req.body.from_week) : null;
  const toWeek = T.isDate(req.body.to_week) ? T.startOfWeek(req.body.to_week) : null;
  if (!fromWeek || !toWeek || fromWeek === toWeek) fail(400, 'FIELD_REQUIRED', { field: 'week' });
  const src = all('SELECT * FROM shifts WHERE branch_id = ? AND local_date BETWEEN ? AND ? ORDER BY start_utc', branchId, fromWeek, T.addDays(fromWeek, 6));
  const offset = T.daysBetween(fromWeek, toWeek) - 1;
  let created = 0; const unassigned = [];
  for (const s of src) {
    const date = T.addDays(s.local_date, offset);
    const userId = s.original_user_id && s.needs_cover ? s.original_user_id : s.user_id;
    const d = parseShiftBody({ date, user_id: userId }, s);
    if (d.user_id) {
      const c = C.checkAssignment({ userId: d.user_id, branchId: d.branch_id, positionId: d.position_id, startUtc: d.start_utc, endUtc: d.end_utc, localDate: d.local_date });
      if (c.errors.length) { unassigned.push({ date, user_id: d.user_id, conflicts: c.errors }); d.user_id = null; }
    }
    insertShift(u, d, 'draft'); created++;
  }
  C.audit(u.id, 'copy_week', 'branch', branchId, { from: fromWeek }, { to: toWeek, created });
  return { ok: true, created, unassigned };
})));

r.post('/shifts/publish', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const branchId = int(req.body.branch_id); if (!C.canManageBranch(u, branchId)) fail(403, 'FORBIDDEN');
  if (!T.isDate(req.body.from) || !T.isDate(req.body.to)) fail(400, 'FIELD_REQUIRED', { field: 'from' });
  const drafts = all(`SELECT * FROM shifts WHERE branch_id = ? AND status = 'draft' AND local_date BETWEEN ? AND ?`, branchId, req.body.from, req.body.to);
  const now = T.nowIso();
  const byUser = new Map();
  for (const s of drafts) {
    run(`UPDATE shifts SET status = 'published', published_at = ?, updated_by = ?, updated_at = ? WHERE id = ?`, now, u.id, now, s.id);
    if (s.user_id) byUser.set(s.user_id, (byUser.get(s.user_id) || 0) + 1);
  }
  for (const [uid, n] of byUser) C.notify(uid, { type: 'schedule', th: `เผยแพร่ตารางใหม่ ${req.body.from} ถึง ${req.body.to} (${n} กะ)`, en: `New schedule published ${req.body.from} to ${req.body.to} (${n} shifts)`, link: '#/schedule' });
  C.audit(u.id, 'publish', 'branch', branchId, null, { from: req.body.from, to: req.body.to, count: drafts.length });
  return { ok: true, published: drafts.length, notified: byUser.size };
})));

/* ---------------- swaps ---------------- */
const SWAP_SELECT = `SELECT sw.*, ru.name AS requester_name, tu.name AS target_name, d.name AS decided_by_name, ru.branch_id AS requester_branch_id
  FROM swap_requests sw JOIN users ru ON ru.id = sw.requester_id JOIN users tu ON tu.id = sw.target_user_id LEFT JOIN users d ON d.id = sw.decided_by`;
function decorateSwap(sw) {
  sw.requester_shift = shiftById(sw.requester_shift_id);
  sw.target_shift = sw.target_shift_id ? shiftById(sw.target_shift_id) : null;
  if (['pending_peer', 'pending_manager'].includes(sw.status)) sw.validation = C.validateSwap(sw);
  return sw;
}
r.get('/swaps', h(req => {
  const u = req.user;
  if (req.query.scope === 'team') {
    C.requireManager(u);
    const ids = C.managedBranchIds(u); if (!ids.length) return [];
    return all(`${SWAP_SELECT} JOIN shifts s ON s.id = sw.requester_shift_id WHERE s.branch_id IN (${ids.map(() => '?').join(',')}) ORDER BY sw.status = 'pending_manager' DESC, sw.created_at DESC LIMIT 200`, ...ids).map(decorateSwap);
  }
  return all(`${SWAP_SELECT} WHERE sw.requester_id = ? OR sw.target_user_id = ? ORDER BY sw.created_at DESC LIMIT 100`, u.id, u.id).map(decorateSwap);
}));

r.get('/swap-options', h(req => {
  const u = req.user;
  const a = get('SELECT * FROM shifts WHERE id = ? AND user_id = ?', int(req.query.shift_id), u.id);
  if (!a) fail(404, 'NOT_FOUND');
  if (a.start_utc <= T.nowIso()) fail(400, 'SWAP_STARTED');
  const until = T.addDays(a.local_date, 21), from = T.addDays(a.local_date, -14);
  const colleagues = all(`SELECT id, name, position_id FROM users WHERE active = 1 AND branch_id = ? AND id != ? AND role != 'admin' ORDER BY name`, a.branch_id, u.id);
  const now = T.nowIso();
  return colleagues.map(c => {
    const cover = C.checkAssignment({ userId: c.id, branchId: a.branch_id, positionId: a.position_id, startUtc: a.start_utc, endUtc: a.end_utc, localDate: a.local_date, excludeShiftIds: [a.id], strict: true });
    const shifts = shiftsWhere(`s.user_id = ? AND s.status = 'published' AND s.start_utc > ? AND s.local_date BETWEEN ? AND ?`, c.id, now, from, until).map(b => {
      const e1 = C.checkAssignment({ userId: c.id, branchId: a.branch_id, positionId: a.position_id, startUtc: a.start_utc, endUtc: a.end_utc, localDate: a.local_date, excludeShiftIds: [a.id, b.id], strict: true });
      const e2 = C.checkAssignment({ userId: u.id, branchId: b.branch_id, positionId: b.position_id, startUtc: b.start_utc, endUtc: b.end_utc, localDate: b.local_date, excludeShiftIds: [a.id, b.id], strict: true });
      return { ...publicShift(b), swap_ok: !e1.errors.length && !e2.errors.length, issues: [...e1.errors, ...e2.errors].map(x => x.code === 'CONFLICT_LEAVE' ? { code: 'UNAVAILABLE' } : x) };
    });
    // never reveal leave details: collapse to "unavailable"
    const issues = cover.errors.map(x => x.code === 'CONFLICT_LEAVE' ? { code: 'UNAVAILABLE' } : x);
    return { id: c.id, name: c.name, position_id: c.position_id, can_cover: !issues.length, cover_issues: issues, shifts };
  });
}));

r.post('/swaps', h(req => tx(() => {
  const u = req.user;
  const kind = req.body.kind === 'cover' ? 'cover' : 'swap';
  const sw = { kind, requester_id: u.id, requester_shift_id: int(req.body.requester_shift_id), target_user_id: int(req.body.target_user_id), target_shift_id: kind === 'swap' ? int(req.body.target_shift_id) : null };
  reqd(sw.requester_shift_id, 'requester_shift_id'); reqd(sw.target_user_id, 'target_user_id'); if (kind === 'swap') reqd(sw.target_shift_id, 'target_shift_id');
  const errs = C.validateSwap(sw);
  if (errs.length) fail(409, 'SWAP_INVALID', { errors: errs.map(x => x.code === 'CONFLICT_LEAVE' ? { code: 'UNAVAILABLE' } : x) });
  const ids = [sw.requester_shift_id, sw.target_shift_id].filter(Boolean);
  if (get(`SELECT 1 FROM swap_requests WHERE status IN ('pending_peer','pending_manager') AND (requester_shift_id IN (${ids.map(() => '?').join(',')}) OR target_shift_id IN (${ids.map(() => '?').join(',')}))`, ...ids, ...ids)) fail(409, 'SWAP_ALREADY_PENDING');
  const a = get('SELECT * FROM shifts WHERE id = ?', sw.requester_shift_id);
  const b = sw.target_shift_id ? get('SELECT * FROM shifts WHERE id = ?', sw.target_shift_id) : null;
  const expires = b && b.start_utc < a.start_utc ? b.start_utc : a.start_utc;
  const info = run(`INSERT INTO swap_requests (kind, requester_id, requester_shift_id, target_user_id, target_shift_id, reason, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    kind, u.id, sw.requester_shift_id, sw.target_user_id, sw.target_shift_id, str(req.body.reason, 500), expires, T.nowIso());
  const id = Number(info.lastInsertRowid);
  C.audit(u.id, 'create', 'swap_request', id, null, { ...sw, reason: req.body.reason });
  C.notify(sw.target_user_id, kind === 'swap'
    ? { type: 'swap', th: `${u.name} ขอแลกกะกับคุณ: ${C.shiftLabel(a)} ⇄ ${C.shiftLabel(b)}`, en: `${u.name} wants to swap: ${C.shiftLabel(a)} ⇄ ${C.shiftLabel(b)}`, link: '#/requests?tab=swap' }
    : { type: 'swap', th: `${u.name} ขอให้คุณรับกะแทน: ${C.shiftLabel(a)}`, en: `${u.name} asked you to cover: ${C.shiftLabel(a)}`, link: '#/requests?tab=swap' });
  return { ok: true, id };
})));

function loadSwap(id) { const sw = get(`${SWAP_SELECT} WHERE sw.id = ?`, int(id)); if (!sw) fail(404, 'NOT_FOUND'); return sw; }
function expireIfNeeded(sw) {
  if (['pending_peer', 'pending_manager'].includes(sw.status) && sw.expires_at <= T.nowIso()) {
    run(`UPDATE swap_requests SET status = 'expired' WHERE id = ?`, sw.id);
    fail(409, 'SWAP_EXPIRED');
  }
}
r.post('/swaps/:id/accept', h(req => tx(() => {
  const sw = loadSwap(req.params.id);
  if (sw.target_user_id !== req.user.id) fail(403, 'FORBIDDEN');
  if (sw.status !== 'pending_peer') fail(409, 'ALREADY_DECIDED');
  expireIfNeeded(sw);
  const errs = C.validateSwap(sw);
  if (errs.length) fail(409, 'SWAP_INVALID', { errors: errs.map(x => x.code === 'CONFLICT_LEAVE' ? { code: 'UNAVAILABLE' } : x) });
  run(`UPDATE swap_requests SET status = 'pending_manager', peer_note = ?, peer_responded_at = ? WHERE id = ?`, str(req.body.note, 500), T.nowIso(), sw.id);
  C.audit(req.user.id, 'peer_accept', 'swap_request', sw.id, { status: sw.status }, { status: 'pending_manager' });
  const a = get('SELECT * FROM shifts WHERE id = ?', sw.requester_shift_id);
  C.notify(sw.requester_id, { type: 'swap', th: `${sw.target_name} ยอมรับคำขอแล้ว — รอผู้จัดการอนุมัติ`, en: `${sw.target_name} accepted — waiting for manager approval`, link: '#/requests?tab=swap' });
  C.notify(C.approversForBranch(a.branch_id).filter(x => ![sw.requester_id, sw.target_user_id].includes(x)), {
    type: 'approval', th: `คำขอ${sw.kind === 'swap' ? 'แลกกะ' : 'รับกะแทน'}รออนุมัติ: ${sw.requester_name} → ${sw.target_name}`, en: `${sw.kind === 'swap' ? 'Swap' : 'Cover'} request awaiting approval: ${sw.requester_name} → ${sw.target_name}`, link: '#/approvals?tab=swap',
  });
  return { ok: true };
})));
r.post('/swaps/:id/decline', h(req => tx(() => {
  const sw = loadSwap(req.params.id);
  if (sw.target_user_id !== req.user.id) fail(403, 'FORBIDDEN');
  if (sw.status !== 'pending_peer') fail(409, 'ALREADY_DECIDED');
  run(`UPDATE swap_requests SET status = 'peer_declined', peer_note = ?, peer_responded_at = ? WHERE id = ?`, str(req.body.note, 500), T.nowIso(), sw.id);
  C.audit(req.user.id, 'peer_decline', 'swap_request', sw.id, { status: sw.status }, { status: 'peer_declined' });
  C.notify(sw.requester_id, { type: 'swap', th: `${sw.target_name} ปฏิเสธคำขอแลกกะ`, en: `${sw.target_name} declined your swap request`, link: '#/requests?tab=swap' });
  return { ok: true };
})));
r.post('/swaps/:id/cancel', h(req => tx(() => {
  const sw = loadSwap(req.params.id);
  if (sw.requester_id !== req.user.id) fail(403, 'FORBIDDEN');
  if (!['pending_peer', 'pending_manager'].includes(sw.status)) fail(409, 'ALREADY_DECIDED');
  run(`UPDATE swap_requests SET status = 'cancelled' WHERE id = ?`, sw.id);
  C.audit(req.user.id, 'cancel', 'swap_request', sw.id, { status: sw.status }, { status: 'cancelled' });
  C.notify(sw.target_user_id, { type: 'swap', th: `${sw.requester_name} ยกเลิกคำขอแลกกะ`, en: `${sw.requester_name} cancelled the swap request`, link: '#/requests?tab=swap' });
  return { ok: true };
})));
function decideSwap(req, approve) {
  return tx(() => {
    const u = req.user; C.requireManager(u);
    const sw = loadSwap(req.params.id);
    const a = get('SELECT * FROM shifts WHERE id = ?', sw.requester_shift_id);
    if (!C.canManageBranch(u, a.branch_id)) fail(403, 'FORBIDDEN');
    if ([sw.requester_id, sw.target_user_id].includes(u.id)) fail(403, 'CANNOT_APPROVE_OWN');
    if (sw.status !== 'pending_manager') fail(409, 'ALREADY_DECIDED');
    const note = str(req.body.note, 1000);
    const now = T.nowIso();
    if (!approve) {
      if (!note) fail(400, 'REJECT_REASON_REQUIRED');
      run(`UPDATE swap_requests SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?`, u.id, now, note, sw.id);
      C.audit(u.id, 'reject', 'swap_request', sw.id, { status: sw.status }, { status: 'rejected', note });
      C.notify([sw.requester_id, sw.target_user_id], { type: 'decision', th: 'คำขอแลกกะไม่ได้รับอนุมัติ', en: 'Swap request rejected', body_th: note, body_en: note, link: '#/requests?tab=swap' });
      return { ok: true };
    }
    expireIfNeeded(sw);
    const errs = C.validateSwap(sw); // re-check at approval time
    if (errs.length) fail(409, 'SWAP_INVALID', { errors: errs });
    const b = sw.target_shift_id ? get('SELECT * FROM shifts WHERE id = ?', sw.target_shift_id) : null;
    run('UPDATE shifts SET user_id = ?, needs_cover = 0, reminder_sent = 0, updated_by = ?, updated_at = ? WHERE id = ?', sw.target_user_id, u.id, now, a.id);
    C.audit(u.id, 'reassign', 'shift', a.id, { user_id: a.user_id }, { user_id: sw.target_user_id }, `swap #${sw.id}`);
    if (b) {
      run('UPDATE shifts SET user_id = ?, needs_cover = 0, reminder_sent = 0, updated_by = ?, updated_at = ? WHERE id = ?', sw.requester_id, u.id, now, b.id);
      C.audit(u.id, 'reassign', 'shift', b.id, { user_id: b.user_id }, { user_id: sw.requester_id }, `swap #${sw.id}`);
    }
    run(`UPDATE swap_requests SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?`, u.id, now, note, sw.id);
    C.audit(u.id, 'approve', 'swap_request', sw.id, { status: sw.status }, { status: 'approved' });
    C.notify(sw.target_user_id, { type: 'decision', th: `อนุมัติแล้ว: คุณรับกะ ${C.shiftLabel(a)}`, en: `Approved: you now work ${C.shiftLabel(a)}`, link: '#/schedule' });
    C.notify(sw.requester_id, { type: 'decision', th: b ? `อนุมัติแล้ว: คุณทำกะ ${C.shiftLabel(b)} แทน` : `อนุมัติแล้ว: ${sw.target_name} รับกะ ${C.shiftLabel(a)} แทนคุณ`, en: b ? `Approved: you now work ${C.shiftLabel(b)}` : `Approved: ${sw.target_name} covers ${C.shiftLabel(a)}`, link: '#/schedule' });
    return { ok: true };
  });
}
r.post('/swaps/:id/approve', h(req => decideSwap(req, true)));
r.post('/swaps/:id/reject', h(req => decideSwap(req, false)));

module.exports = r;
