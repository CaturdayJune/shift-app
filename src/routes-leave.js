'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { all, get, run, tx, getSettings, DATA_DIR } = require('./db');
const C = require('./core');
const T = require('./time');
const { h, int, str, reqd, shiftById } = require('./helpers');

const r = express.Router();
const { fail } = C;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_FILE = 5 * 1024 * 1024;

const LEAVE_SELECT = `SELECT l.*, u.name AS user_name, u.branch_id, lt.name_th, lt.name_en, lt.color, lt.requires_doc, lt.paid,
  a.name AS approver_name, d.name AS decided_by_name,
  (SELECT COUNT(*) FROM attachments x WHERE x.leave_request_id = l.id) AS attachment_count
  FROM leave_requests l JOIN users u ON u.id = l.user_id JOIN leave_types lt ON lt.id = l.leave_type_id
  LEFT JOIN users a ON a.id = l.approver_id LEFT JOIN users d ON d.id = l.decided_by`;

function loadLeave(id, user, { manage = false } = {}) {
  const l = get(`${LEAVE_SELECT} WHERE l.id = ?`, int(id));
  if (!l) fail(404, 'NOT_FOUND');
  const owner = l.user_id === user.id;
  const mgr = C.canManageUser(user, C.userById(l.user_id));
  if (manage ? !mgr : !(owner || mgr)) fail(403, 'FORBIDDEN');
  return l;
}

r.get('/leave', h(req => {
  const u = req.user;
  if (req.query.scope === 'team') {
    C.requireManager(u);
    const ids = C.managedBranchIds(u); if (!ids.length) return [];
    return all(`${LEAVE_SELECT} WHERE u.branch_id IN (${ids.map(() => '?').join(',')}) AND l.user_id != ? AND l.status != 'draft'
      ORDER BY l.status IN ('pending','cancel_requested') DESC, l.is_emergency DESC, l.created_at DESC LIMIT 300`, ...ids, u.id);
  }
  return all(`${LEAVE_SELECT} WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 200`, u.id);
}));

r.get('/leave/balances', h(req => {
  const uid = int(req.query.user_id) || req.user.id;
  if (uid !== req.user.id && !C.canManageUser(req.user, C.userById(uid))) fail(403, 'FORBIDDEN');
  const year = int(req.query.year) || +T.todayIn(C.branchTz(C.userById(uid).branch_id)).slice(0, 4);
  return C.leaveBalances(uid, year);
}));

r.get('/leave/:id', h(req => {
  const l = loadLeave(req.params.id, req.user);
  l.attachments = all('SELECT id, filename, mime, size, uploaded_at FROM attachments WHERE leave_request_id = ?', l.id);
  l.affected_shifts = C.leaveAffectedShifts(l).map(s => shiftById(s.id));
  l.balances = C.leaveBalances(l.user_id, +l.start_date.slice(0, 4)).find(b => b.leave_type_id === l.leave_type_id);
  l.history = all(`SELECT a.action, a.note, a.created_at, a.after_json, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.entity = 'leave_request' AND a.entity_id = ? ORDER BY a.created_at`, l.id);
  if (C.canManageUser(req.user, C.userById(l.user_id))) {
    // impact: others from the same branch already off on these dates (names only, no reasons)
    l.others_off = all(`SELECT DISTINCT u.name FROM leave_requests x JOIN users u ON u.id = x.user_id WHERE u.branch_id = ? AND x.user_id != ? AND x.status IN ('approved','pending','cancel_requested') AND x.start_date <= ? AND x.end_date >= ?`,
      l.branch_id, l.user_id, l.end_date, l.start_date).map(x => x.name);
  }
  return l;
}));

function parseLeave(b, user, existing) {
  const s = getSettings();
  if (!s.leave_enabled) fail(400, 'LEAVE_DISABLED');
  const leave_type_id = int(b.leave_type_id ?? existing?.leave_type_id);
  const lt = get('SELECT * FROM leave_types WHERE id = ? AND active = 1', leave_type_id); if (!lt) fail(400, 'FIELD_REQUIRED', { field: 'leave_type_id' });
  const unit = ['full', 'half', 'hours'].includes(b.unit) ? b.unit : (existing?.unit || 'full');
  const start_date = b.start_date ?? existing?.start_date; if (!T.isDate(start_date)) fail(400, 'FIELD_REQUIRED', { field: 'start_date' });
  let end_date = unit === 'full' ? (b.end_date ?? existing?.end_date ?? start_date) : start_date;
  if (!T.isDate(end_date)) end_date = start_date;
  if (end_date < start_date) fail(400, 'END_BEFORE_START');
  if (T.daysBetween(start_date, end_date) > 90) fail(400, 'RANGE_TOO_LARGE');
  const hours = unit === 'hours' ? Number(b.hours ?? existing?.hours) : null;
  if (unit === 'hours' && !(hours > 0 && hours <= 24)) fail(400, 'FIELD_REQUIRED', { field: 'hours' });
  const d = {
    leave_type_id, unit, start_date, end_date, hours,
    half: unit === 'half' ? (b.half === 'pm' ? 'pm' : 'am') : null,
    start_time: unit === 'hours' && T.isTime(b.start_time) ? b.start_time : null,
    reason: b.reason !== undefined ? str(b.reason, 2000) : existing?.reason ?? null,
    approver_id: b.approver_id !== undefined ? int(b.approver_id) : existing?.approver_id ?? null,
    expected_duration: b.expected_duration !== undefined ? str(b.expected_duration, 200) : existing?.expected_duration ?? null,
  };
  d.days = C.leaveDays(d);
  if (d.approver_id && !C.approversForBranch(user.branch_id).includes(d.approver_id)) fail(400, 'BAD_APPROVER');
  const ov = get(`SELECT id FROM leave_requests WHERE user_id = ? AND id != ? AND status IN ('pending','info_requested','approved','cancel_requested') AND start_date <= ? AND end_date >= ?`,
    user.id, existing ? existing.id : 0, d.end_date, d.start_date);
  if (ov && unit === 'full') fail(409, 'LEAVE_OVERLAP');
  return d;
}
function setShifts(leaveId, userId, ids) {
  run('DELETE FROM leave_request_shifts WHERE leave_request_id = ?', leaveId);
  for (const sid of (Array.isArray(ids) ? ids : []).map(int).filter(Boolean)) {
    if (get('SELECT 1 FROM shifts WHERE id = ? AND user_id = ?', sid, userId)) run('INSERT OR IGNORE INTO leave_request_shifts VALUES (?,?)', leaveId, sid);
  }
}
function notifySubmitted(l, user) {
  const lt = get('SELECT * FROM leave_types WHERE id = ?', l.leave_type_id);
  const targets = l.approver_id ? [l.approver_id, ...(l.is_emergency ? C.approversForBranch(user.branch_id) : [])] : C.approversForBranch(user.branch_id);
  const range = l.start_date === l.end_date ? l.start_date : `${l.start_date} – ${l.end_date}`;
  C.notify(targets.filter(x => x !== user.id), l.is_emergency
    ? { type: 'urgent', urgent: 1, th: `🚨 เร่งด่วน: ${user.name} แจ้งลาฉุกเฉิน ${range}`, en: `🚨 URGENT: ${user.name} emergency leave ${range}`, body_th: l.reason, body_en: l.reason, link: `#/leave/${l.id}` }
    : { type: 'approval', th: `${user.name} ขอ${lt.name_th} ${range}`, en: `${user.name} requested ${lt.name_en} ${range}`, link: `#/leave/${l.id}` });
}

r.post('/leave', h(req => tx(() => {
  const u = req.user;
  const emergency = !!req.body.is_emergency;
  const d = parseLeave(req.body, u, null);
  if (emergency) {
    const today = T.todayIn(C.branchTz(u.branch_id));
    if (d.start_date < today) fail(400, 'EMERGENCY_PAST');
    if (!d.reason) fail(400, 'FIELD_REQUIRED', { field: 'reason' });
  }
  const submit = emergency || !!req.body.submit;
  const lt = get('SELECT * FROM leave_types WHERE id = ?', d.leave_type_id);
  if (submit && !emergency && lt.requires_doc) fail(400, 'DOC_REQUIRED');
  const now = T.nowIso();
  const info = run(`INSERT INTO leave_requests (user_id, leave_type_id, start_date, end_date, unit, half, hours, start_time, days, reason, status, is_emergency, expected_duration, approver_id, submitted_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, u.id, d.leave_type_id, d.start_date, d.end_date, d.unit, d.half, d.hours, d.start_time, d.days, d.reason,
    submit ? 'pending' : 'draft', emergency ? 1 : 0, d.expected_duration, d.approver_id, submit ? now : null, now, now);
  const id = Number(info.lastInsertRowid);
  setShifts(id, u.id, req.body.shift_ids);
  C.audit(u.id, submit ? 'submit' : 'create_draft', 'leave_request', id, null, { ...d, is_emergency: emergency });
  if (submit) notifySubmitted({ ...d, id, is_emergency: emergency }, u);
  return { ok: true, id, status: submit ? 'pending' : 'draft' };
})));

r.put('/leave/:id', h(req => tx(() => {
  const l = loadLeave(req.params.id, req.user);
  if (l.user_id !== req.user.id) fail(403, 'FORBIDDEN');
  if (!['draft', 'info_requested'].includes(l.status)) fail(409, 'NOT_EDITABLE');
  const d = parseLeave(req.body, req.user, l);
  run(`UPDATE leave_requests SET leave_type_id=?, start_date=?, end_date=?, unit=?, half=?, hours=?, start_time=?, days=?, reason=?, approver_id=?, expected_duration=?, updated_at=? WHERE id = ?`,
    d.leave_type_id, d.start_date, d.end_date, d.unit, d.half, d.hours, d.start_time, d.days, d.reason, d.approver_id, d.expected_duration, T.nowIso(), l.id);
  if (req.body.shift_ids) setShifts(l.id, l.user_id, req.body.shift_ids);
  C.audit(req.user.id, 'update', 'leave_request', l.id, l, d);
  return { ok: true };
})));

r.post('/leave/:id/submit', h(req => tx(() => {
  const l = loadLeave(req.params.id, req.user);
  if (l.user_id !== req.user.id) fail(403, 'FORBIDDEN');
  if (!['draft', 'info_requested'].includes(l.status)) fail(409, 'NOT_EDITABLE');
  if (l.requires_doc && !l.is_emergency && !l.attachment_count) fail(400, 'DOC_REQUIRED');
  run(`UPDATE leave_requests SET status = 'pending', submitted_at = ?, updated_at = ? WHERE id = ?`, T.nowIso(), T.nowIso(), l.id);
  C.audit(req.user.id, l.status === 'info_requested' ? 'resubmit' : 'submit', 'leave_request', l.id, { status: l.status }, { status: 'pending', note: str(req.body.note, 1000) });
  notifySubmitted(l, req.user);
  return { ok: true };
})));

r.post('/leave/:id/cancel', h(req => tx(() => {
  const l = loadLeave(req.params.id, req.user);
  if (l.user_id !== req.user.id) fail(403, 'FORBIDDEN');
  const reason = str(req.body.reason, 1000);
  if (['draft', 'pending', 'info_requested'].includes(l.status)) {
    run(`UPDATE leave_requests SET status = 'cancelled', cancel_reason = ?, updated_at = ? WHERE id = ?`, reason, T.nowIso(), l.id);
    C.audit(req.user.id, 'cancel', 'leave_request', l.id, { status: l.status }, { status: 'cancelled' });
    return { ok: true, status: 'cancelled' };
  }
  if (l.status === 'approved') {
    if (!reason) fail(400, 'FIELD_REQUIRED', { field: 'reason' });
    run(`UPDATE leave_requests SET status = 'cancel_requested', cancel_reason = ?, updated_at = ? WHERE id = ?`, reason, T.nowIso(), l.id);
    C.audit(req.user.id, 'request_cancel', 'leave_request', l.id, { status: l.status }, { status: 'cancel_requested', reason });
    C.notify(C.approversForBranch(l.branch_id).filter(x => x !== l.user_id), { type: 'approval', th: `${l.user_name} ขอยกเลิกวันลาที่อนุมัติแล้ว (${l.start_date})`, en: `${l.user_name} asked to cancel approved leave (${l.start_date})`, link: `#/leave/${l.id}` });
    return { ok: true, status: 'cancel_requested' };
  }
  fail(409, 'NOT_EDITABLE');
})));

function applyLeaveToSchedule(l, actor) {
  if (!getSettings().unassign_on_leave) return [];
  const now = T.nowIso();
  const out = [];
  for (const s of C.leaveAffectedShifts(l)) {
    if (s.user_id !== l.user_id) continue;
    if (get('SELECT 1 FROM time_entries WHERE shift_id = ? AND clock_out_utc IS NOT NULL', s.id)) continue;
    run(`UPDATE shifts SET original_user_id = user_id, user_id = NULL, needs_cover = 1, cover_reason = 'leave', leave_request_id = ?, updated_by = ?, updated_at = ? WHERE id = ?`, l.id, actor.id, now, s.id);
    C.audit(actor.id, 'unassign_for_leave', 'shift', s.id, { user_id: s.user_id }, { user_id: null, needs_cover: 1 }, `leave #${l.id}`);
    for (const sw of all(`SELECT * FROM swap_requests WHERE status IN ('pending_peer','pending_manager') AND (requester_shift_id = ? OR target_shift_id = ?)`, s.id, s.id)) {
      run(`UPDATE swap_requests SET status = 'cancelled', decision_note = 'leave approved', decided_at = ? WHERE id = ?`, now, sw.id);
      C.notify([sw.requester_id, sw.target_user_id], { type: 'swap', th: 'คำขอแลกกะถูกยกเลิกเพราะมีการอนุมัติวันลา', en: 'Swap request cancelled because leave was approved', link: '#/requests?tab=swap' });
    }
    out.push(s);
  }
  if (out.length) C.notify(C.approversForBranch(l.branch_id), { type: 'cover', urgent: l.is_emergency ? 1 : 0, th: `ต้องหาคนแทน ${out.length} กะ (${l.user_name} ลา)`, en: `${out.length} shift(s) need cover (${l.user_name} on leave)`, link: '#/schedule?open=1' });
  return out;
}
function restoreSchedule(l, actor) {
  const now = T.nowIso();
  for (const s of all('SELECT * FROM shifts WHERE leave_request_id = ? AND user_id IS NULL AND start_utc > ?', l.id, now)) {
    const c = C.checkAssignment({ userId: s.original_user_id, branchId: s.branch_id, positionId: s.position_id, startUtc: s.start_utc, endUtc: s.end_utc, localDate: s.local_date, excludeShiftIds: [s.id] });
    if (c.errors.filter(e => e.code !== 'CONFLICT_LEAVE').length) continue;
    run(`UPDATE shifts SET user_id = original_user_id, original_user_id = NULL, needs_cover = 0, cover_reason = NULL, leave_request_id = NULL, updated_by = ?, updated_at = ? WHERE id = ?`, actor.id, now, s.id);
    C.audit(actor.id, 'restore_after_leave_cancel', 'shift', s.id, { user_id: null }, { user_id: s.original_user_id }, `leave #${l.id}`);
  }
}

function decide(req, action) {
  return tx(() => {
    const u = req.user; C.requireManager(u);
    const l = loadLeave(req.params.id, u, { manage: true });
    const note = str(req.body.note, 1000);
    const now = T.nowIso();
    const set = (status, extra = '') => run(`UPDATE leave_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ?${extra} WHERE id = ?`, status, u.id, now, note, now, l.id);
    const range = l.start_date === l.end_date ? l.start_date : `${l.start_date} – ${l.end_date}`;
    if (action === 'approve') {
      if (l.status !== 'pending') fail(409, 'ALREADY_DECIDED');
      set('approved');
      const affected = applyLeaveToSchedule(l, u);
      C.audit(u.id, 'approve', 'leave_request', l.id, { status: l.status }, { status: 'approved', note, shifts_unassigned: affected.map(s => s.id) });
      C.notify(l.user_id, { type: 'decision', th: `อนุมัติ${l.name_th} ${range}`, en: `${l.name_en} ${range} approved`, link: `#/leave/${l.id}` });
      return { ok: true, unassigned: affected.length };
    }
    if (action === 'reject') {
      if (!['pending', 'info_requested'].includes(l.status)) fail(409, 'ALREADY_DECIDED');
      if (!note) fail(400, 'REJECT_REASON_REQUIRED');
      set('rejected');
      C.audit(u.id, 'reject', 'leave_request', l.id, { status: l.status }, { status: 'rejected', note });
      C.notify(l.user_id, { type: 'decision', th: `ไม่อนุมัติ${l.name_th} ${range}`, en: `${l.name_en} ${range} rejected`, body_th: note, body_en: note, link: `#/leave/${l.id}` });
      return { ok: true };
    }
    if (action === 'request_info') {
      if (l.status !== 'pending') fail(409, 'ALREADY_DECIDED');
      if (!note) fail(400, 'FIELD_REQUIRED', { field: 'note' });
      run(`UPDATE leave_requests SET status = 'info_requested', info_request = ?, updated_at = ? WHERE id = ?`, note, now, l.id);
      C.audit(u.id, 'request_info', 'leave_request', l.id, { status: l.status }, { status: 'info_requested', note });
      C.notify(l.user_id, { type: 'doc', th: `ผู้จัดการขอข้อมูล/เอกสารเพิ่มเติม (${range})`, en: `Manager requested more info/documents (${range})`, body_th: note, body_en: note, link: `#/leave/${l.id}` });
      return { ok: true };
    }
    if (action === 'approve_cancel' || action === 'reject_cancel') {
      if (l.status !== 'cancel_requested') fail(409, 'ALREADY_DECIDED');
      if (action === 'approve_cancel') { set('cancelled'); restoreSchedule(l, u); }
      else { if (!note) fail(400, 'REJECT_REASON_REQUIRED'); set('approved'); }
      C.audit(u.id, action, 'leave_request', l.id, { status: l.status }, { status: action === 'approve_cancel' ? 'cancelled' : 'approved', note });
      C.notify(l.user_id, action === 'approve_cancel'
        ? { type: 'decision', th: `อนุมัติการยกเลิกวันลา ${range}`, en: `Leave cancellation approved (${range})`, link: `#/leave/${l.id}` }
        : { type: 'decision', th: `ไม่อนุมัติการยกเลิกวันลา ${range}`, en: `Leave cancellation rejected (${range})`, body_th: note, body_en: note, link: `#/leave/${l.id}` });
      return { ok: true };
    }
    fail(400, 'BAD_ACTION');
  });
}
r.post('/leave/:id/approve', h(req => decide(req, 'approve')));
r.post('/leave/:id/reject', h(req => decide(req, 'reject')));
r.post('/leave/:id/request-info', h(req => decide(req, 'request_info')));
r.post('/leave/:id/approve-cancel', h(req => decide(req, 'approve_cancel')));
r.post('/leave/:id/reject-cancel', h(req => decide(req, 'reject_cancel')));

/* ---------------- attachments ---------------- */
function sniff(buf) {
  if (buf.slice(0, 4).toString() === '%PDF') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  return null;
}
r.post('/leave/:id/attachments', h(req => tx(() => {
  const l = loadLeave(req.params.id, req.user);
  if (l.user_id !== req.user.id) fail(403, 'FORBIDDEN');
  if (['rejected', 'cancelled'].includes(l.status)) fail(409, 'NOT_EDITABLE');
  const data = String(req.body.data || '').replace(/^data:[^,]*,/, '');
  const buf = Buffer.from(data, 'base64');
  if (!buf.length) fail(400, 'FIELD_REQUIRED', { field: 'file' });
  if (buf.length > MAX_FILE) fail(400, 'FILE_TOO_LARGE');
  const kind = sniff(buf); if (!kind) fail(400, 'FILE_TYPE');
  if (get('SELECT COUNT(*) AS n FROM attachments WHERE leave_request_id = ?', l.id).n >= 5) fail(400, 'TOO_MANY_FILES');
  const stored = `${crypto.randomBytes(16).toString('hex')}.${kind.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
  const filename = (str(req.body.filename, 120) || `document.${kind.ext}`).replace(/[^\p{L}\p{N}._ -]/gu, '_');
  const info = run('INSERT INTO attachments (user_id, leave_request_id, filename, mime, size, stored_name, uploaded_at) VALUES (?,?,?,?,?,?,?)', req.user.id, l.id, filename, kind.mime, buf.length, stored, T.nowIso());
  C.audit(req.user.id, 'attach', 'leave_request', l.id, null, { filename, size: buf.length });
  if (['pending', 'approved', 'info_requested', 'cancel_requested'].includes(l.status))
    C.notify(C.approversForBranch(l.branch_id).filter(x => x !== l.user_id), { type: 'doc', th: `${l.user_name} แนบเอกสารเพิ่ม (${filename})`, en: `${l.user_name} attached a document (${filename})`, link: `#/leave/${l.id}` });
  return { ok: true, id: Number(info.lastInsertRowid) };
})));
function loadAttachment(id, user) {
  const a = get('SELECT * FROM attachments WHERE id = ?', int(id));
  if (!a) fail(404, 'NOT_FOUND');
  if (a.user_id !== user.id && !C.canManageUser(user, C.userById(a.user_id))) fail(403, 'FORBIDDEN');
  return a;
}
r.get('/attachments/:id', (req, res, next) => {
  try {
    const a = loadAttachment(req.params.id, req.user);
    C.audit(req.user.id, 'view_document', 'attachment', a.id);
    res.setHeader('Content-Type', a.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    fs.createReadStream(path.join(UPLOAD_DIR, a.stored_name)).on('error', next).pipe(res);
  } catch (e) { next(e); }
});
r.delete('/attachments/:id', h(req => tx(() => {
  const a = loadAttachment(req.params.id, req.user);
  if (a.user_id !== req.user.id) fail(403, 'FORBIDDEN');
  const l = get('SELECT status FROM leave_requests WHERE id = ?', a.leave_request_id);
  if (l && !['draft', 'info_requested'].includes(l.status)) fail(409, 'NOT_EDITABLE');
  run('DELETE FROM attachments WHERE id = ?', a.id);
  try { fs.unlinkSync(path.join(UPLOAD_DIR, a.stored_name)); } catch (_) {}
  C.audit(req.user.id, 'remove_document', 'leave_request', a.leave_request_id, { filename: a.filename }, null);
  return { ok: true };
})));

/* ---------------- printable summary ---------------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
r.get('/leave/:id/summary', (req, res, next) => {
  try {
    const l = loadLeave(req.params.id, req.user);
    const s = getSettings();
    const en = (req.query.lang || req.user.lang) === 'en';
    const shifts = C.leaveAffectedShifts(l);
    const atts = all('SELECT filename FROM attachments WHERE leave_request_id = ?', l.id);
    const L = en
      ? { title: 'Leave request summary', emp: 'Employee', type: 'Leave type', dates: 'Dates', amount: 'Amount', reason: 'Reason', status: 'Status', approver: 'Approver', decided: 'Decided by', note: 'Note', shifts: 'Affected shifts', docs: 'Documents', submitted: 'Submitted', days: 'day(s)', emergency: 'Emergency leave' }
      : { title: 'สรุปใบลา', emp: 'พนักงาน', type: 'ประเภทลา', dates: 'วันที่', amount: 'จำนวน', reason: 'เหตุผล', status: 'สถานะ', approver: 'ผู้อนุมัติ', decided: 'ผู้พิจารณา', note: 'หมายเหตุ', shifts: 'กะที่ได้รับผลกระทบ', docs: 'เอกสารแนบ', submitted: 'วันที่ส่ง', days: 'วัน', emergency: 'ลาฉุกเฉิน' };
    const ST = en ? { draft: 'Draft', pending: 'Pending', info_requested: 'More info requested', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', cancel_requested: 'Cancellation requested' }
      : { draft: 'ฉบับร่าง', pending: 'รออนุมัติ', info_requested: 'ขอข้อมูลเพิ่ม', approved: 'อนุมัติ', rejected: 'ไม่อนุมัติ', cancelled: 'ยกเลิก', cancel_requested: 'ขอยกเลิก' };
    const row = (k, v) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(`<!doctype html><html lang="${en ? 'en' : 'th'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(L.title)} #${l.id}</title>
<style>body{font-family:'Sarabun','Noto Sans Thai',system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#1d2433;background:#fff}h1{font-size:22px;margin:0}.co{color:#5b6475}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid #e3e7ef}th{width:34%;color:#5b6475;font-weight:600}.sig{display:flex;gap:24px;margin-top:48px}.sig div{flex:1;border-top:1px solid #999;padding-top:6px;text-align:center;color:#5b6475}.btn{margin-top:20px;padding:10px 16px;font-size:16px}@media print{.btn{display:none}}</style></head><body>
<div class="co">${esc(s.company_name)}</div><h1>${esc(L.title)} #${l.id}${l.is_emergency ? ' — ' + esc(L.emergency) : ''}</h1><table>
${row(L.emp, esc(l.user_name))}${row(L.type, esc(en ? l.name_en : l.name_th))}
${row(L.dates, esc(l.start_date === l.end_date ? l.start_date : `${l.start_date} – ${l.end_date}`) + (l.unit === 'half' ? ` (${l.half === 'pm' ? (en ? 'afternoon' : 'ครึ่งบ่าย') : (en ? 'morning' : 'ครึ่งเช้า')})` : l.unit === 'hours' ? ` (${esc(l.start_time || '')} ${l.hours} h)` : ''))}
${row(L.amount, `${l.days} ${esc(L.days)}`)}${row(L.reason, esc(l.reason || '-'))}${row(L.status, esc(ST[l.status] || l.status))}
${row(L.submitted, esc(l.submitted_at ? new Date(l.submitted_at).toLocaleString(en ? 'en-GB' : 'th-TH', { timeZone: C.branchTz(l.branch_id) }) : '-'))}
${row(L.approver, esc(l.approver_name || '-'))}${row(L.decided, esc(l.decided_by_name ? `${l.decided_by_name} · ${new Date(l.decided_at).toLocaleString(en ? 'en-GB' : 'th-TH', { timeZone: C.branchTz(l.branch_id) })}` : '-'))}
${row(L.note, esc(l.decision_note || l.info_request || '-'))}
${row(L.shifts, shifts.length ? shifts.map(x => esc(C.shiftLabel(x))).join('<br>') : '-')}
${row(L.docs, atts.length ? atts.map(a => esc(a.filename)).join('<br>') : '-')}
</table><div class="sig"><div>${esc(L.emp)}</div><div>${esc(L.decided)}</div></div>
<button class="btn" onclick="print()">${en ? 'Print / Save as PDF' : 'พิมพ์ / บันทึกเป็น PDF'}</button></body></html>`);
  } catch (e) { next(e); }
});

module.exports = r;
