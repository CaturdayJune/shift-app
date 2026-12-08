'use strict';
const express = require('express');
const ExcelJS = require('exceljs');
const { all, get, run, tx, getSettings, saveSettings, DEFAULT_SETTINGS } = require('./db');
const C = require('./core');
const T = require('./time');
const A = require('./auth');
const { h, int, str, reqd, shiftById, shiftsWhere } = require('./helpers');

const r = express.Router();
const { fail } = C;
const inList = ids => ids.map(() => '?').join(',');

function scopeBranches(u, branchId) {
  C.requireManager(u);
  const managed = C.managedBranchIds(u);
  if (branchId) { if (!managed.includes(branchId)) fail(403, 'FORBIDDEN'); return [branchId]; }
  return managed;
}

/* ---------------- dashboard ---------------- */
r.get('/dashboard', h(req => {
  const u = req.user;
  const ids = scopeBranches(u, int(req.query.branch_id));
  if (!ids.length) return { branches: [], pending: { leave: 0, emergency: 0, swap: 0, correction: 0, review: 0, signup: 0 }, now: T.nowIso() };
  const s = getSettings();
  const now = T.nowIso();
  const branches = all(`SELECT * FROM branches WHERE id IN (${inList(ids)})`, ...ids);
  const out = { branches: [], pending: {}, now };
  for (const b of branches) {
    const today = T.isDate(req.query.date) ? req.query.date : T.todayIn(b.timezone);
    const shifts = shiftsWhere(`s.branch_id = ? AND s.status = 'published' AND (s.local_date = ? OR (s.start_utc <= ? AND s.end_utc > ? AND s.local_date = ?))`, b.id, today, now, now, T.addDays(today, -1));
    const rows = shifts.map(sh => {
      const e = get('SELECT * FROM time_entries WHERE shift_id = ? ORDER BY clock_in_utc DESC LIMIT 1', sh.id);
      let state = 'scheduled';
      const st = e ? C.entryStats(e, sh) : null;
      if (!sh.user_id) state = 'open';
      else if (e && !e.clock_out_utc) state = st.open_break ? 'on_break' : 'working';
      else if (e) state = 'done';
      else if (now > new Date(new Date(sh.start_utc).getTime() + s.late_grace_min * 60000).toISOString()) state = now >= sh.end_utc ? 'absent' : 'not_clocked_in';
      return { shift: sh, entry: e, stats: st, state, late: st ? st.late_min : 0 };
    });
    const offSchedule = all(`SELECT te.*, u.name AS user_name FROM time_entries te JOIN users u ON u.id = te.user_id WHERE te.branch_id = ? AND te.shift_id IS NULL AND (te.clock_out_utc IS NULL OR te.clock_in_utc >= ?)`, b.id, T.zonedToUtc(today, '00:00', b.timezone))
      .map(e => ({ ...e, stats: C.entryStats(e, null) }));
    const leaves = all(`SELECT l.id, l.user_id, l.status, l.is_emergency, l.unit, l.start_date, l.end_date, u.name AS user_name, lt.name_th, lt.name_en, lt.color FROM leave_requests l
      JOIN users u ON u.id = l.user_id JOIN leave_types lt ON lt.id = l.leave_type_id
      WHERE u.branch_id = ? AND l.status IN ('pending','info_requested','approved','cancel_requested') AND l.start_date <= ? AND l.end_date >= ?`, b.id, today, today);
    const openShifts = shiftsWhere(`s.branch_id = ? AND s.user_id IS NULL AND s.end_utc > ? AND s.local_date <= ?`, b.id, now, T.addDays(today, 14));
    // week scheduled vs actual
    const ws = T.startOfWeek(today);
    const weekShifts = shiftsWhere(`s.branch_id = ? AND s.status = 'published' AND s.local_date BETWEEN ? AND ? AND s.user_id IS NOT NULL`, b.id, ws, T.addDays(ws, 6));
    const per = new Map();
    for (const sh of weekShifts) {
      const p = per.get(sh.user_id) || { user_id: sh.user_id, name: sh.user_name, scheduled_min: 0, worked_min: 0 };
      p.scheduled_min += T.minutes(sh.start_utc, sh.end_utc) - (sh.break_paid ? 0 : sh.break_minutes); per.set(sh.user_id, p);
    }
    for (const e of all(`SELECT te.*, u.name AS user_name FROM time_entries te JOIN users u ON u.id = te.user_id WHERE te.branch_id = ? AND te.clock_in_utc >= ? AND te.clock_in_utc < ?`, b.id, T.zonedToUtc(ws, '00:00', b.timezone), T.zonedToUtc(T.addDays(ws, 7), '00:00', b.timezone))) {
      const p = per.get(e.user_id) || { user_id: e.user_id, name: e.user_name, scheduled_min: 0, worked_min: 0 };
      p.worked_min += C.entryStats(e, e.shift_id ? get('SELECT * FROM shifts WHERE id = ?', e.shift_id) : null).worked_min; per.set(e.user_id, p);
    }
    out.branches.push({ branch: b, date: today, rows, off_schedule: offSchedule, leaves, open_shifts: openShifts, week: { start: ws, people: [...per.values()].sort((a, c) => a.name.localeCompare(c.name)) } });
  }
  const q = inList(ids);
  out.pending = {
    leave: get(`SELECT COUNT(*) AS n FROM leave_requests l JOIN users u ON u.id = l.user_id WHERE u.branch_id IN (${q}) AND l.user_id != ? AND l.status IN ('pending','cancel_requested')`, ...ids, u.id).n,
    emergency: get(`SELECT COUNT(*) AS n FROM leave_requests l JOIN users u ON u.id = l.user_id WHERE u.branch_id IN (${q}) AND l.user_id != ? AND l.status = 'pending' AND l.is_emergency = 1`, ...ids, u.id).n,
    swap: get(`SELECT COUNT(*) AS n FROM swap_requests sw JOIN shifts s ON s.id = sw.requester_shift_id WHERE s.branch_id IN (${q}) AND sw.status = 'pending_manager' AND sw.requester_id != ? AND sw.target_user_id != ?`, ...ids, u.id, u.id).n,
    correction: get(`SELECT COUNT(*) AS n FROM time_corrections c JOIN users u ON u.id = c.user_id WHERE u.branch_id IN (${q}) AND c.user_id != ? AND c.status = 'pending'`, ...ids, u.id).n,
    review: get(`SELECT COUNT(*) AS n FROM time_entries te WHERE te.branch_id IN (${q}) AND te.user_id != ? AND te.review_status = 'pending'`, ...ids, u.id).n,
    signup: get(`SELECT COUNT(*) AS n FROM users WHERE branch_id IN (${q}) AND signup_status = 'pending'`, ...ids).n,
  };
  return out;
}));

/* ---------------- time review (over-shift / off-schedule / geo) ---------------- */
r.get('/review', h(req => {
  const u = req.user;
  const ids = scopeBranches(u, int(req.query.branch_id)); if (!ids.length) return [];
  const status = req.query.status === 'reviewed' ? 'reviewed' : 'pending';
  return all(`SELECT te.*, u.name AS user_name, r.name AS reviewed_by_name, b.timezone FROM time_entries te JOIN users u ON u.id = te.user_id
     LEFT JOIN users r ON r.id = te.reviewed_by LEFT JOIN branches b ON b.id = te.branch_id
     WHERE te.branch_id IN (${inList(ids)}) AND te.user_id != ? AND te.review_status = ? ORDER BY te.clock_in_utc DESC LIMIT 200`, ...ids, u.id, status)
    .map(e => { const sh = e.shift_id ? shiftById(e.shift_id) : null; return { ...e, shift: sh, stats: C.entryStats(e, sh) }; });
}));
r.post('/time-entries/:id/review', h(req => tx(() => {
  const u = req.user; C.requireManager(u);
  const e = get('SELECT * FROM time_entries WHERE id = ?', int(req.params.id));
  if (!e) fail(404, 'NOT_FOUND');
  if (!C.canManageUser(u, C.userById(e.user_id))) fail(403, 'FORBIDDEN');
  if (!e.clock_out_utc) fail(409, 'ENTRY_OPEN');
  const sh = e.shift_id ? get('SELECT * FROM shifts WHERE id = ?', e.shift_id) : null;
  const st = C.entryStats(e, sh);
  const maxOt = sh ? Math.max(st.over_min, 0) : st.worked_min;
  const ot = Math.max(0, Math.min(int(req.body.ot_approved_min) || 0, maxOt));
  const note = str(req.body.note, 1000);
  run(`UPDATE time_entries SET review_status = 'reviewed', ot_approved_min = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?`, ot, u.id, T.nowIso(), note, e.id);
  C.audit(u.id, 'review', 'time_entry', e.id, { review_status: e.review_status, ot_approved_min: e.ot_approved_min }, { review_status: 'reviewed', ot_approved_min: ot, note });
  if (ot > 0) C.notify(e.user_id, { type: 'decision', th: `อนุมัติ OT ${ot} นาที`, en: `${ot} min overtime approved`, link: '#/history' });
  else if (st.over_min > 0) C.notify(e.user_id, { type: 'decision', th: 'ตรวจสอบเวลาเกินกะแล้ว (ไม่อนุมัติเป็น OT)', en: 'Over-shift time reviewed (not approved as OT)', body_th: note, body_en: note, link: '#/history' });
  return { ok: true, ot_approved_min: ot };
})));

/* ---------------- reports ---------------- */
const fmtLocal = (iso, tz) => { if (!iso) return ''; const z = T.utcToZoned(iso, tz); return `${z.date} ${z.time}`; };
const hrs = m => Math.round((m / 60) * 100) / 100;
function buildReport(kind, from, to, ids, lang) {
  const en = lang === 'en';
  const branches = all(`SELECT * FROM branches WHERE id IN (${inList(ids)})`, ...ids);
  const tzOf = id => (branches.find(b => b.id === id) || {}).timezone || 'Asia/Bangkok';
  const bname = id => (branches.find(b => b.id === id) || {}).name || '';
  const entriesInRange = () => {
    const out = [];
    for (const b of branches) {
      out.push(...all(`SELECT te.*, u.name AS user_name, u.employee_code FROM time_entries te JOIN users u ON u.id = te.user_id WHERE te.branch_id = ? AND te.clock_in_utc >= ? AND te.clock_in_utc < ? ORDER BY te.clock_in_utc`,
        b.id, T.zonedToUtc(from, '00:00', b.timezone), T.zonedToUtc(T.addDays(to, 1), '00:00', b.timezone)));
    }
    return out.map(e => { const sh = e.shift_id ? get('SELECT * FROM shifts WHERE id = ?', e.shift_id) : null; return { ...e, shift: sh, st: C.entryStats(e, sh) }; });
  };
  if (kind === 'attendance' || kind === 'overtime') {
    let rows = entriesInRange();
    if (kind === 'overtime') rows = rows.filter(e => e.st.over_min > 0 || e.ot_approved_min > 0 || e.off_schedule);
    const cols = kind === 'attendance'
      ? (en ? ['Date', 'Employee', 'Code', 'Branch', 'Shift', 'Clock in', 'Clock out', 'Unpaid break (min)', 'Actual hours', 'Late (min)', 'Left early (min)', 'Over shift (min, unreviewed)', 'Approved OT (min)', 'Review', 'Off-schedule', 'Source']
        : ['วันที่', 'พนักงาน', 'รหัส', 'สาขา', 'กะ', 'เข้างาน', 'ออกงาน', 'พักไม่รับค่าจ้าง (นาที)', 'ชั่วโมงจริง', 'สาย (นาที)', 'ออกก่อน (นาที)', 'เกินกะ (นาที, รอตรวจ)', 'OT อนุมัติ (นาที)', 'ตรวจสอบ', 'นอกตาราง', 'ที่มา'])
      : (en ? ['Date', 'Employee', 'Branch', 'Shift', 'Clock out', 'Over shift (min)', 'Off-schedule hours', 'Approved OT (min)', 'Approved OT (h)', 'Review status', 'Reviewer note']
        : ['วันที่', 'พนักงาน', 'สาขา', 'กะ', 'ออกงาน', 'เกินกะ (นาที)', 'ชั่วโมงนอกตาราง', 'OT อนุมัติ (นาที)', 'OT อนุมัติ (ชม.)', 'สถานะตรวจ', 'หมายเหตุผู้ตรวจ']);
    const data = rows.map(e => {
      const tz = tzOf(e.branch_id);
      const shiftTxt = e.shift ? `${e.shift.start_local}-${e.shift.end_local}` : (en ? 'off-schedule' : 'นอกตาราง');
      if (kind === 'attendance') return [T.utcToZoned(e.clock_in_utc, tz).date, e.user_name, e.employee_code || '', bname(e.branch_id), shiftTxt, fmtLocal(e.clock_in_utc, tz), fmtLocal(e.clock_out_utc, tz),
        e.st.unpaid_break_min, hrs(e.st.worked_min), e.st.late_min, e.st.early_min, e.review_status === 'reviewed' ? 0 : e.st.over_min, e.ot_approved_min, e.review_status, e.off_schedule ? 'Y' : '', e.source];
      return [T.utcToZoned(e.clock_in_utc, tz).date, e.user_name, bname(e.branch_id), shiftTxt, fmtLocal(e.clock_out_utc, tz), e.st.over_min, e.off_schedule ? hrs(e.st.worked_min) : 0, e.ot_approved_min, hrs(e.ot_approved_min), e.review_status, e.review_note || ''];
    });
    return { cols, data };
  }
  if (kind === 'timesheet') {
    const people = new Map();
    const P = (id, name, code, br) => { if (!people.has(id)) people.set(id, { name, code, branch: br, shifts: 0, sched: 0, worked: 0, ubreak: 0, lateN: 0, lateM: 0, earlyN: 0, earlyM: 0, overPending: 0, ot: 0, absent: 0, leaveDays: 0 }); return people.get(id); };
    const now = T.nowIso();
    const shifts = shiftsWhere(`s.branch_id IN (${inList(ids)}) AND s.status = 'published' AND s.local_date BETWEEN ? AND ? AND s.user_id IS NOT NULL`, ...ids, from, to);
    for (const sh of shifts) {
      const uu = get('SELECT employee_code FROM users WHERE id = ?', sh.user_id);
      const p = P(sh.user_id, sh.user_name, uu && uu.employee_code, sh.branch_name);
      p.shifts++; p.sched += T.minutes(sh.start_utc, sh.end_utc) - (sh.break_paid ? 0 : sh.break_minutes);
      if (sh.end_utc < now && !get('SELECT 1 FROM time_entries WHERE shift_id = ?', sh.id)) p.absent++;
    }
    for (const e of entriesInRange()) {
      const p = P(e.user_id, e.user_name, e.employee_code, bname(e.branch_id));
      p.worked += e.st.worked_min; p.ubreak += e.st.unpaid_break_min;
      if (e.st.late_min) { p.lateN++; p.lateM += e.st.late_min; }
      if (e.st.early_min) { p.earlyN++; p.earlyM += e.st.early_min; }
      if (e.review_status !== 'reviewed') p.overPending += e.st.over_min;
      p.ot += e.ot_approved_min;
    }
    for (const l of all(`SELECT l.*, u.name, u.employee_code, u.branch_id FROM leave_requests l JOIN users u ON u.id = l.user_id WHERE u.branch_id IN (${inList(ids)}) AND l.status IN ('approved','cancel_requested') AND l.start_date <= ? AND l.end_date >= ?`, ...ids, to, from)) {
      const p = P(l.user_id, l.name, l.employee_code, bname(l.branch_id));
      if (l.unit === 'full') { const s0 = l.start_date < from ? from : l.start_date; const e0 = l.end_date > to ? to : l.end_date; p.leaveDays += T.daysBetween(s0, e0); } else p.leaveDays += l.days;
    }
    const cols = en ? ['Employee', 'Code', 'Branch', 'Shifts', 'Scheduled hours', 'Actual hours', 'Difference (h)', 'Unpaid break (h)', 'Late (times)', 'Late (min)', 'Left early (times)', 'Left early (min)', 'Over shift unreviewed (min)', 'Approved OT (h)', 'No clock-in', 'Leave days']
      : ['พนักงาน', 'รหัส', 'สาขา', 'จำนวนกะ', 'ชั่วโมงตามตาราง', 'ชั่วโมงจริง', 'ส่วนต่าง (ชม.)', 'พักไม่รับค่าจ้าง (ชม.)', 'สาย (ครั้ง)', 'สาย (นาที)', 'ออกก่อน (ครั้ง)', 'ออกก่อน (นาที)', 'เกินกะรอตรวจ (นาที)', 'OT อนุมัติ (ชม.)', 'ไม่ลงเวลา', 'วันลา'];
    const data = [...people.values()].sort((a, b) => a.name.localeCompare(b.name)).map(p => [p.name, p.code || '', p.branch, p.shifts, hrs(p.sched), hrs(p.worked), hrs(p.worked - p.sched), hrs(p.ubreak), p.lateN, p.lateM, p.earlyN, p.earlyM, p.overPending, hrs(p.ot), p.absent, p.leaveDays]);
    return { cols, data };
  }
  if (kind === 'leave') {
    const rows = all(`SELECT l.*, u.name, u.branch_id, lt.name_th, lt.name_en, d.name AS decided_by_name FROM leave_requests l JOIN users u ON u.id = l.user_id JOIN leave_types lt ON lt.id = l.leave_type_id LEFT JOIN users d ON d.id = l.decided_by
      WHERE u.branch_id IN (${inList(ids)}) AND l.status != 'draft' AND l.start_date <= ? AND l.end_date >= ? ORDER BY l.start_date`, ...ids, to, from);
    const cols = en ? ['Employee', 'Branch', 'Type', 'Start', 'End', 'Unit', 'Days', 'Emergency', 'Status', 'Decided by', 'Decided at', 'Note']
      : ['พนักงาน', 'สาขา', 'ประเภท', 'เริ่ม', 'สิ้นสุด', 'หน่วย', 'วัน', 'ฉุกเฉิน', 'สถานะ', 'ผู้พิจารณา', 'เวลาพิจารณา', 'หมายเหตุ'];
    return { cols, data: rows.map(l => [l.name, bname(l.branch_id), en ? l.name_en : l.name_th, l.start_date, l.end_date, l.unit, l.days, l.is_emergency ? 'Y' : '', l.status, l.decided_by_name || '', fmtLocal(l.decided_at, tzOf(l.branch_id)), l.decision_note || ''] ) };
  }
  if (kind === 'swaps') {
    const rows = all(`SELECT sw.*, ru.name AS rn, tu.name AS tn, d.name AS dn, a.local_date AS a_date, a.start_local AS a_s, a.end_local AS a_e, a.branch_id, b.local_date AS b_date, b.start_local AS b_s, b.end_local AS b_e
      FROM swap_requests sw JOIN users ru ON ru.id = sw.requester_id JOIN users tu ON tu.id = sw.target_user_id LEFT JOIN users d ON d.id = sw.decided_by
      JOIN shifts a ON a.id = sw.requester_shift_id LEFT JOIN shifts b ON b.id = sw.target_shift_id
      WHERE a.branch_id IN (${inList(ids)}) AND a.local_date BETWEEN ? AND ? ORDER BY sw.created_at`, ...ids, from, to);
    const cols = en ? ['Created', 'Type', 'Requester', 'Requester shift', 'Colleague', 'Colleague shift', 'Status', 'Decided by', 'Decided at', 'Note']
      : ['สร้างเมื่อ', 'ประเภท', 'ผู้ขอ', 'กะผู้ขอ', 'เพื่อนร่วมงาน', 'กะเพื่อน', 'สถานะ', 'ผู้พิจารณา', 'เวลาพิจารณา', 'หมายเหตุ'];
    return { cols, data: rows.map(s => [fmtLocal(s.created_at, tzOf(s.branch_id)), s.kind, s.rn, `${s.a_date} ${s.a_s}-${s.a_e}`, s.tn, s.b_date ? `${s.b_date} ${s.b_s}-${s.b_e}` : '', s.status, s.dn || '', fmtLocal(s.decided_at, tzOf(s.branch_id)), s.decision_note || ''] ) };
  }
  fail(400, 'BAD_REPORT');
}
r.get('/reports/:kind', async (req, res, next) => {
  try {
    const u = req.user;
    const ids = scopeBranches(u, int(req.query.branch_id));
    const from = T.isDate(req.query.from) ? req.query.from : null, to = T.isDate(req.query.to) ? req.query.to : null;
    if (!from || !to || to < from) fail(400, 'FIELD_REQUIRED', { field: 'from' });
    if (T.daysBetween(from, to) > 366) fail(400, 'RANGE_TOO_LARGE');
    const lang = req.query.lang === 'en' ? 'en' : 'th';
    const rep = ids.length ? buildReport(req.params.kind, from, to, ids, lang) : { cols: [], data: [] };
    const fname = `${req.params.kind}_${from}_${to}`;
    C.audit(u.id, 'export', 'report', null, null, { kind: req.params.kind, from, to, format: req.query.format || 'json' });
    if (req.query.format === 'csv') {
      const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}.csv"`);
      return res.send('﻿' + [rep.cols, ...rep.data].map(r2 => r2.map(q).join(',')).join('\r\n'));
    }
    if (req.query.format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(req.params.kind);
      ws.addRow(rep.cols).font = { bold: true };
      for (const row of rep.data) ws.addRow(row);
      ws.columns.forEach((c, i) => { c.width = Math.min(40, Math.max(10, String(rep.cols[i] || '').length + 4)); });
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}.xlsx"`);
      await wb.xlsx.write(res);
      return res.end();
    }
    res.json(rep);
  } catch (e) { next(e); }
});

/* ---------------- admin: users ---------------- */
function userPayload(id) {
  const x = get('SELECT id, name, email, phone, role, branch_id, position_id, employee_code, lang, active, signup_status, created_at, updated_at FROM users WHERE id = ?', id);
  x.position_ids = all('SELECT position_id FROM user_positions WHERE user_id = ?', id).map(r2 => r2.position_id);
  x.managed_branch_ids = all('SELECT branch_id FROM manager_branches WHERE user_id = ?', id).map(r2 => r2.branch_id);
  return x;
}
r.get('/admin/users', h(req => { C.requireAdmin(req.user); return all('SELECT id FROM users ORDER BY active DESC, name').map(x => userPayload(x.id)); }));
function saveUser(req, existing) {
  C.requireAdmin(req.user);
  const b = req.body;
  const d = {
    name: reqd(str(b.name ?? existing?.name, 120), 'name'),
    email: reqd(str(b.email ?? existing?.email, 200), 'email').toLowerCase(),
    phone: b.phone !== undefined ? str(b.phone, 40) : existing?.phone ?? null,
    role: ['admin', 'manager', 'employee'].includes(b.role) ? b.role : existing?.role || 'employee',
    branch_id: int(b.branch_id ?? existing?.branch_id),
    position_id: int(b.position_id ?? existing?.position_id),
    employee_code: b.employee_code !== undefined ? str(b.employee_code, 40) : existing?.employee_code ?? null,
    active: b.active !== undefined ? (b.active ? 1 : 0) : existing ? existing.active : 1,
  };
  if (!/^[^@\s]+@[^@\s]+$/.test(d.email)) fail(400, 'BAD_EMAIL');
  const dup = get('SELECT id FROM users WHERE email = ? AND id != ?', d.email, existing ? existing.id : 0); if (dup) fail(409, 'EMAIL_TAKEN');
  if (existing && existing.id === req.user.id && (d.role !== 'admin' || !d.active)) fail(400, 'CANNOT_DEMOTE_SELF');
  const now = T.nowIso();
  let id;
  if (existing) {
    run('UPDATE users SET name=?, email=?, phone=?, role=?, branch_id=?, position_id=?, employee_code=?, active=?, updated_by=?, updated_at=? WHERE id = ?', d.name, d.email, d.phone, d.role, d.branch_id, d.position_id, d.employee_code, d.active, req.user.id, now, existing.id);
    id = existing.id;
    if (b.password) { if (String(b.password).length < 8) fail(400, 'PASSWORD_SHORT'); run('UPDATE users SET password_hash = ? WHERE id = ?', A.hashPassword(String(b.password)), id); run('DELETE FROM sessions WHERE user_id = ?', id); }
    if (!d.active) run('DELETE FROM sessions WHERE user_id = ?', id);
    else if (existing.signup_status) run('UPDATE users SET signup_status = NULL WHERE id = ?', id); // activating a sign-up = approving it
  } else {
    if (!b.password || String(b.password).length < 8) fail(400, 'PASSWORD_SHORT');
    id = Number(run('INSERT INTO users (name, email, phone, password_hash, role, branch_id, position_id, employee_code, active, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      d.name, d.email, d.phone, A.hashPassword(String(b.password)), d.role, d.branch_id, d.position_id, d.employee_code, d.active, req.user.id, now, req.user.id, now).lastInsertRowid);
  }
  if (Array.isArray(b.position_ids)) { run('DELETE FROM user_positions WHERE user_id = ?', id); for (const p of b.position_ids.map(int).filter(Boolean)) run('INSERT OR IGNORE INTO user_positions VALUES (?,?)', id, p); }
  if (d.position_id) run('INSERT OR IGNORE INTO user_positions VALUES (?,?)', id, d.position_id);
  if (Array.isArray(b.managed_branch_ids)) { run('DELETE FROM manager_branches WHERE user_id = ?', id); if (d.role === 'manager') for (const br of b.managed_branch_ids.map(int).filter(Boolean)) run('INSERT OR IGNORE INTO manager_branches VALUES (?,?)', id, br); }
  if (d.role !== 'manager') run('DELETE FROM manager_branches WHERE user_id = ?', id);
  const { password, ...safe } = b;
  C.audit(req.user.id, existing ? 'update' : 'create', 'user', id, existing ? userPayload(id) : null, safe);
  return userPayload(id);
}
r.post('/admin/users', h(req => tx(() => saveUser(req, null))));
r.put('/admin/users/:id', h(req => tx(() => { const e = get('SELECT * FROM users WHERE id = ?', int(req.params.id)); if (!e) fail(404, 'NOT_FOUND'); return saveUser(req, e); })));
r.get('/admin/users/:id/quotas', h(req => {
  C.requireAdmin(req.user);
  const year = int(req.query.year) || new Date().getUTCFullYear();
  const uid = int(req.params.id);
  return all('SELECT * FROM leave_types WHERE active = 1 ORDER BY sort, id').map(t => {
    const q = get('SELECT quota_days FROM leave_quotas WHERE user_id = ? AND leave_type_id = ? AND year = ?', uid, t.id, year);
    return { leave_type_id: t.id, name_th: t.name_th, name_en: t.name_en, default_quota_days: t.default_quota_days, quota_days: q ? q.quota_days : null, has_override: !!q };
  });
}));
r.put('/admin/users/:id/quotas', h(req => tx(() => {
  C.requireAdmin(req.user);
  const uid = int(req.params.id); const year = int(req.body.year); if (!year) fail(400, 'FIELD_REQUIRED', { field: 'year' });
  for (const q of req.body.quotas || []) {
    const lt = int(q.leave_type_id); if (!lt) continue;
    if (q.quota_days === null || q.quota_days === '' || q.quota_days === undefined) run('DELETE FROM leave_quotas WHERE user_id = ? AND leave_type_id = ? AND year = ?', uid, lt, year);
    else run('INSERT INTO leave_quotas VALUES (?,?,?,?) ON CONFLICT(user_id, leave_type_id, year) DO UPDATE SET quota_days = excluded.quota_days', uid, lt, year, Number(q.quota_days));
  }
  C.audit(req.user.id, 'update_quota', 'user', uid, null, req.body);
  return { ok: true };
})));

/* ---------------- admin: branches / positions / leave types / settings ---------------- */
r.post('/admin/branches', h(req => tx(() => saveBranch(req, null))));
r.put('/admin/branches/:id', h(req => tx(() => { const e = get('SELECT * FROM branches WHERE id = ?', int(req.params.id)); if (!e) fail(404, 'NOT_FOUND'); return saveBranch(req, e); })));
function saveBranch(req, e) {
  C.requireAdmin(req.user);
  const b = req.body;
  const tz = str(b.timezone ?? e?.timezone, 64) || 'Asia/Bangkok';
  if (!T.isValidTz(tz)) fail(400, 'BAD_TIMEZONE');
  const num = (v, old) => (v === undefined ? old ?? null : v === '' || v === null ? null : Number(v));
  const d = { name: reqd(str(b.name ?? e?.name, 120), 'name'), timezone: tz, address: b.address !== undefined ? str(b.address, 300) : e?.address ?? null,
    lat: num(b.lat, e?.lat), lng: num(b.lng, e?.lng), radius_m: int(b.radius_m ?? e?.radius_m) || 200, active: b.active !== undefined ? (b.active ? 1 : 0) : e ? e.active : 1 };
  const now = T.nowIso();
  let id;
  if (e) {
    if (e.timezone !== tz && get('SELECT 1 FROM shifts WHERE branch_id = ? AND start_utc > ?', e.id, now)) {
      // keep local wall-clock times, recompute UTC for future shifts in the new zone
      for (const s of all('SELECT * FROM shifts WHERE branch_id = ? AND start_utc > ?', e.id, now)) {
        const rg = T.shiftRange(s.local_date, s.start_local, s.end_local, tz);
        run('UPDATE shifts SET start_utc = ?, end_utc = ? WHERE id = ?', rg.start_utc, rg.end_utc, s.id);
      }
    }
    run('UPDATE branches SET name=?, timezone=?, address=?, lat=?, lng=?, radius_m=?, active=?, updated_by=?, updated_at=? WHERE id = ?', d.name, d.timezone, d.address, d.lat, d.lng, d.radius_m, d.active, req.user.id, now, e.id); id = e.id;
  } else id = Number(run('INSERT INTO branches (name, timezone, address, lat, lng, radius_m, active, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', d.name, d.timezone, d.address, d.lat, d.lng, d.radius_m, d.active, req.user.id, now, req.user.id, now).lastInsertRowid);
  C.audit(req.user.id, e ? 'update' : 'create', 'branch', id, e, d);
  return get('SELECT * FROM branches WHERE id = ?', id);
}
r.get('/admin/branches', h(req => { C.requireAdmin(req.user); return all('SELECT * FROM branches ORDER BY id'); }));
r.get('/admin/positions', h(req => { C.requireAdmin(req.user); return all('SELECT * FROM positions ORDER BY id'); }));
r.post('/admin/positions', h(req => tx(() => { C.requireAdmin(req.user); const id = Number(run('INSERT INTO positions (name, color) VALUES (?,?)', reqd(str(req.body.name, 80), 'name'), str(req.body.color, 9) || '#4f6bed').lastInsertRowid); C.audit(req.user.id, 'create', 'position', id, null, req.body); return get('SELECT * FROM positions WHERE id = ?', id); })));
r.put('/admin/positions/:id', h(req => tx(() => {
  C.requireAdmin(req.user); const e = get('SELECT * FROM positions WHERE id = ?', int(req.params.id)); if (!e) fail(404, 'NOT_FOUND');
  run('UPDATE positions SET name = ?, color = ?, active = ? WHERE id = ?', str(req.body.name, 80) || e.name, str(req.body.color, 9) || e.color, req.body.active === undefined ? e.active : (req.body.active ? 1 : 0), e.id);
  C.audit(req.user.id, 'update', 'position', e.id, e, req.body); return get('SELECT * FROM positions WHERE id = ?', e.id);
})));
r.get('/admin/leave-types', h(req => { C.requireAdmin(req.user); return all('SELECT * FROM leave_types ORDER BY sort, id'); }));
function saveLeaveType(req, e) {
  C.requireAdmin(req.user);
  const b = req.body;
  const q = b.default_quota_days === undefined ? e?.default_quota_days ?? null : (b.default_quota_days === '' || b.default_quota_days === null ? null : Number(b.default_quota_days));
  const d = { name_th: reqd(str(b.name_th ?? e?.name_th, 80), 'name_th'), name_en: reqd(str(b.name_en ?? e?.name_en, 80), 'name_en'), paid: (b.paid ?? e?.paid ?? 1) ? 1 : 0,
    default_quota_days: q, requires_doc: (b.requires_doc ?? e?.requires_doc ?? 0) ? 1 : 0, color: str(b.color, 9) || e?.color || '#22a06b', active: (b.active ?? e?.active ?? 1) ? 1 : 0, sort: int(b.sort ?? e?.sort) || 0 };
  let id;
  if (e) { run('UPDATE leave_types SET name_th=?, name_en=?, paid=?, default_quota_days=?, requires_doc=?, color=?, active=?, sort=? WHERE id = ?', d.name_th, d.name_en, d.paid, d.default_quota_days, d.requires_doc, d.color, d.active, d.sort, e.id); id = e.id; }
  else id = Number(run('INSERT INTO leave_types (name_th, name_en, paid, default_quota_days, requires_doc, color, active, sort) VALUES (?,?,?,?,?,?,?,?)', d.name_th, d.name_en, d.paid, d.default_quota_days, d.requires_doc, d.color, d.active, d.sort).lastInsertRowid);
  C.audit(req.user.id, e ? 'update' : 'create', 'leave_type', id, e, d);
  return get('SELECT * FROM leave_types WHERE id = ?', id);
}
r.post('/admin/leave-types', h(req => tx(() => saveLeaveType(req, null))));
r.put('/admin/leave-types/:id', h(req => tx(() => { const e = get('SELECT * FROM leave_types WHERE id = ?', int(req.params.id)); if (!e) fail(404, 'NOT_FOUND'); return saveLeaveType(req, e); })));
r.put('/admin/settings', h(req => tx(() => {
  C.requireAdmin(req.user);
  const before = getSettings(); const next = { ...before };
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (req.body[k] === undefined) continue;
    const v = req.body[k];
    if (typeof def === 'boolean') next[k] = !!v;
    else if (typeof def === 'number') { const n = Number(v); if (!Number.isFinite(n) || n < 0) fail(400, 'BAD_VALUE', { field: k }); next[k] = n; }
    else if (k === 'geo_mode') { if (!['off', 'flag', 'require'].includes(v)) fail(400, 'BAD_VALUE', { field: k }); next[k] = v; }
    else next[k] = str(v, 200) || def;
  }
  saveSettings(next);
  C.audit(req.user.id, 'update', 'settings', 1, before, next);
  return next;
})));

/* ---------------- audit log ---------------- */
r.get('/audit', h(req => {
  C.requireAdmin(req.user);
  const where = [], p = [];
  if (req.query.entity) { where.push('a.entity = ?'); p.push(String(req.query.entity)); }
  if (req.query.entity_id) { where.push('a.entity_id = ?'); p.push(int(req.query.entity_id)); }
  return all(`SELECT a.*, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ?`, ...p, Math.min(int(req.query.limit) || 200, 1000));
}));

r.post('/admin/reset-demo', h(req => { C.requireAdmin(req.user); if (process.env.ALLOW_DEMO_RESET === '0') fail(403, 'FORBIDDEN'); require('./seed').seed({ reset: true }); return { ok: true }; }));

module.exports = r;
