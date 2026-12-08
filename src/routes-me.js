'use strict';
const express = require('express');
const { all, get, run, tx, getSettings } = require('./db');
const C = require('./core');
const T = require('./time');
const A = require('./auth');
const { h, int, str, reqd, shiftById, shiftsWhere, attachPendingSwaps } = require('./helpers');

const r = express.Router();
const { fail } = C;

/* ---------------- auth ---------------- */
const loginAttempts = new Map();
r.post('/login', h((req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const key = `${req.ip}|${email}`;
  const a = loginAttempts.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) fail(429, 'TOO_MANY_ATTEMPTS');
  const u = get('SELECT * FROM users WHERE email = ? AND (active = 1 OR signup_status IS NOT NULL)', email);
  if (!u || !A.verifyPassword(String(req.body.password || ''), u.password_hash)) {
    a.n++; loginAttempts.set(key, a); fail(401, 'BAD_LOGIN');
  }
  if (!u.active) fail(403, u.signup_status === 'rejected' ? 'SIGNUP_REJECTED' : 'SIGNUP_PENDING');
  loginAttempts.delete(key);
  const token = A.createSession(u.id);
  A.setSessionCookie(res, token, req.secure);
  C.audit(u.id, 'login', 'user', u.id);
  return { ok: true };
}));
r.post('/logout', h((req, res) => {
  if (req.sessionToken) run('DELETE FROM sessions WHERE token = ?', req.sessionToken);
  A.clearSessionCookie(res); return { ok: true };
}));

r.use(A.requireAuth);

r.put('/me', h(req => {
  const lang = ['th', 'en'].includes(req.body.lang) ? req.body.lang : null;
  if (lang) run('UPDATE users SET lang = ? WHERE id = ?', lang, req.user.id);
  if (req.body.new_password) {
    const u = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
    if (!A.verifyPassword(String(req.body.current_password || ''), u.password_hash)) fail(400, 'BAD_PASSWORD');
    if (String(req.body.new_password).length < 8) fail(400, 'PASSWORD_SHORT');
    run('UPDATE users SET password_hash = ?, updated_at = ?, updated_by = ? WHERE id = ?', A.hashPassword(String(req.body.new_password)), T.nowIso(), req.user.id, req.user.id);
    run('DELETE FROM sessions WHERE user_id = ? AND token != ?', req.user.id, req.sessionToken);
    C.audit(req.user.id, 'change_password', 'user', req.user.id);
  }
  return { ok: true };
}));

r.get('/bootstrap', h(req => {
  const u = req.user;
  const s = getSettings();
  const managed = C.managedBranchIds(u);
  const branches = all('SELECT * FROM branches WHERE active = 1 ORDER BY id');
  const positions = all('SELECT * FROM positions WHERE active = 1 ORDER BY id');
  const leave_types = all('SELECT * FROM leave_types WHERE active = 1 ORDER BY sort, id');
  const approvers = all(`SELECT DISTINCT u.id, u.name, u.role FROM users u LEFT JOIN manager_branches mb ON mb.user_id = u.id
     WHERE u.active = 1 AND u.id != ? AND (u.role = 'admin' OR (u.role = 'manager' AND mb.branch_id = ?)) ORDER BY u.role DESC, u.name`, u.id, u.branch_id);
  let users;
  if (managed.length) {
    const q = managed.map(() => '?').join(',');
    users = all(`SELECT id, name, email, phone, role, branch_id, position_id, employee_code, active FROM users WHERE (branch_id IN (${q}) OR id = ? OR role = 'admin') AND signup_status IS NULL ORDER BY name`, ...managed, u.id);
    const quals = all('SELECT * FROM user_positions');
    for (const x of users) x.position_ids = quals.filter(q2 => q2.user_id === x.id).map(q2 => q2.position_id);
  } else {
    users = all('SELECT id, name, branch_id, position_id FROM users WHERE active = 1 AND branch_id = ? ORDER BY name', u.branch_id);
  }
  const unread = get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', u.id).n;
  return {
    me: { ...u, managed_branch_ids: managed },
    settings: { company_name: s.company_name, leave_enabled: s.leave_enabled, geo_mode: s.geo_mode, hours_per_day: s.hours_per_day,
      emergency_doc_days: s.emergency_doc_days, default_break_minutes: s.default_break_minutes, default_break_paid: s.default_break_paid,
      allow_off_schedule_clock: s.allow_off_schedule_clock, demo_reset: process.env.ALLOW_DEMO_RESET !== '0', ...(u.role === 'admin' ? { full: s } : {}) },
    // warn people still using the sample email or the shared demo password
    insecure_login: /@demo\.com$/i.test(u.email) || A.verifyPassword('demo1234', get('SELECT password_hash FROM users WHERE id = ?', u.id).password_hash),
    branches, positions, leave_types, approvers, users, unread,
  };
}));

/* ---------------- home ---------------- */
function openEntry(userId) { return get('SELECT * FROM time_entries WHERE user_id = ? AND clock_out_utc IS NULL ORDER BY clock_in_utc DESC LIMIT 1', userId); }
function decorateEntry(e) {
  if (!e) return null;
  const shift = e.shift_id ? shiftById(e.shift_id) : null;
  return { ...e, shift, stats: C.entryStats(e, shift), breaks: all('SELECT * FROM breaks WHERE time_entry_id = ? ORDER BY start_utc', e.id) };
}

r.get('/home', h(req => {
  const u = req.user;
  const tz = C.branchTz(u.branch_id);
  const now = T.nowIso();
  const today = T.todayIn(tz);
  const s = getSettings();
  const todayShifts = attachPendingSwaps(shiftsWhere(`s.user_id = ? AND s.status = 'published' AND (s.local_date = ? OR (s.start_utc <= ? AND s.end_utc > ?))`, u.id, today, now, now));
  const open = decorateEntry(openEntry(u.id));
  const todayEntries = all('SELECT * FROM time_entries WHERE user_id = ? AND clock_in_utc >= ? ORDER BY clock_in_utc', u.id, T.zonedToUtc(today, '00:00', tz)).map(decorateEntry);
  let status = 'not_started';
  if (open) status = open.stats.open_break ? 'on_break' : 'working';
  else if (todayEntries.length) status = 'done';
  const upcoming = attachPendingSwaps(shiftsWhere(`s.user_id = ? AND s.status = 'published' AND s.start_utc > ?`, u.id, now).slice(0, 6));
  const weekStart = T.startOfWeek(today);
  const weekEntries = all('SELECT * FROM time_entries WHERE user_id = ? AND clock_in_utc >= ?', u.id, T.zonedToUtc(weekStart, '00:00', tz));
  const weekMin = weekEntries.reduce((a, e) => a + C.entryStats(e, e.shift_id ? shiftById(e.shift_id) : null).worked_min, 0);
  const weekSched = shiftsWhere(`s.user_id = ? AND s.status = 'published' AND s.local_date BETWEEN ? AND ?`, u.id, weekStart, T.addDays(weekStart, 6))
    .reduce((a, sh) => a + T.minutes(sh.start_utc, sh.end_utc) - (sh.break_paid ? 0 : sh.break_minutes), 0);
  const latest = [
    ...all(`SELECT 'leave' AS kind, l.id, l.status, l.is_emergency, l.start_date, l.end_date, lt.name_th, lt.name_en, COALESCE(l.updated_at, l.created_at) AS ts FROM leave_requests l JOIN leave_types lt ON lt.id = l.leave_type_id WHERE l.user_id = ? ORDER BY ts DESC LIMIT 3`, u.id),
    ...all(`SELECT 'swap' AS kind, id, status, kind AS swap_kind, COALESCE(decided_at, peer_responded_at, created_at) AS ts FROM swap_requests WHERE requester_id = ? OR target_user_id = ? ORDER BY ts DESC LIMIT 3`, u.id, u.id),
    ...all(`SELECT 'correction' AS kind, id, status, work_date, COALESCE(decided_at, created_at) AS ts FROM time_corrections WHERE user_id = ? ORDER BY ts DESC LIMIT 3`, u.id),
  ].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 4);
  const incomingSwaps = get(`SELECT COUNT(*) AS n FROM swap_requests WHERE target_user_id = ? AND status = 'pending_peer'`, u.id).n;
  return {
    today, timezone: tz, status, today_shifts: todayShifts, open_entry: open, today_entries: todayEntries, upcoming,
    week: { start: weekStart, worked_min: weekMin, scheduled_min: weekSched },
    balances: s.leave_enabled ? C.leaveBalances(u.id, +today.slice(0, 4)) : null,
    latest, incoming_swaps: incomingSwaps,
    unread: get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', u.id).n,
  };
}));

/* ---------------- clock ---------------- */
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function geoCheck(body, branchId) {
  const s = getSettings();
  if (s.geo_mode === 'off') return { flag: null };
  const b = get('SELECT * FROM branches WHERE id = ?', branchId);
  if (!b || b.lat == null || b.lng == null) return { flag: null };
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    if (s.geo_mode === 'require') fail(400, 'GEO_REQUIRED');
    return { flag: 'no_location' };
  }
  const d = haversine(lat, lng, b.lat, b.lng);
  if (d > (b.radius_m || 200)) {
    if (s.geo_mode === 'require') fail(400, 'GEO_OUTSIDE', { distance: Math.round(d) });
    return { flag: `outside_${Math.round(d)}m`, lat, lng };
  }
  return { flag: null, lat, lng };
}

r.post('/clock/in', h(req => tx(() => {
  const u = req.user; const s = getSettings(); const now = T.nowIso();
  if (openEntry(u.id)) fail(409, 'ALREADY_CLOCKED_IN');
  const early = new Date(Date.now() + s.clock_in_early_min * 60000).toISOString();
  const candidates = shiftsWhere(`s.user_id = ? AND s.status = 'published' AND s.start_utc <= ? AND s.end_utc > ?
    AND NOT EXISTS (SELECT 1 FROM time_entries te WHERE te.shift_id = s.id AND te.clock_out_utc IS NOT NULL)`, u.id, early, now);
  const shift = candidates[0] || null;
  const reason = str(req.body.reason, 500);
  if (!shift) {
    if (!s.allow_off_schedule_clock) fail(400, 'NO_SHIFT_NOW');
    if (!reason) fail(400, 'OFF_SCHEDULE_REASON_REQUIRED');
  }
  const branchId = shift ? shift.branch_id : u.branch_id;
  const g = geoCheck(req.body, branchId);
  const reasons = [];
  if (!shift) reasons.push('off_schedule');
  if (g.flag) reasons.push('geo');
  const info = run(`INSERT INTO time_entries (user_id, shift_id, branch_id, clock_in_utc, in_lat, in_lng, geo_flag, off_schedule, off_schedule_reason, review_status, review_reasons, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, u.id, shift ? shift.id : null, branchId, now, g.lat ?? null, g.lng ?? null, g.flag, shift ? 0 : 1, reason,
    reasons.length ? 'pending' : 'none', reasons.join(',') || null, now);
  const id = Number(info.lastInsertRowid);
  C.audit(u.id, 'clock_in', 'time_entry', id, null, { clock_in_utc: now, shift_id: shift && shift.id, off_schedule: !shift, geo_flag: g.flag });
  if (reasons.length) {
    C.notify(C.approversForBranch(branchId).filter(x => x !== u.id), {
      type: 'review', th: `${u.name} ลงเวลานอกตาราง/ต้องตรวจสอบ`, en: `${u.name} clocked in off-schedule / needs review`,
      body_th: reason || g.flag, body_en: reason || g.flag, link: '#/approvals?tab=time',
    });
  }
  return { ok: true, entry: decorateEntry(get('SELECT * FROM time_entries WHERE id = ?', id)) };
})));

r.post('/clock/out', h(req => tx(() => {
  const u = req.user; const now = T.nowIso();
  const e = openEntry(u.id);
  if (!e) fail(409, 'NOT_CLOCKED_IN');
  const g = geoCheck(req.body, e.branch_id);
  run('UPDATE breaks SET end_utc = ? WHERE time_entry_id = ? AND end_utc IS NULL', now, e.id);
  const reasons = (e.review_reasons ? e.review_reasons.split(',') : []);
  if (g.flag && !reasons.includes('geo')) reasons.push('geo');
  const shift = e.shift_id ? shiftById(e.shift_id) : null;
  const stats = C.entryStats({ ...e, clock_out_utc: now }, shift);
  if (stats.over_min > 0 && !reasons.includes('over')) reasons.push('over');
  run(`UPDATE time_entries SET clock_out_utc = ?, out_lat = ?, out_lng = ?, geo_flag = COALESCE(?, geo_flag), review_reasons = ?, review_status = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
    now, g.lat ?? null, g.lng ?? null, g.flag, reasons.join(',') || null, reasons.length && e.review_status !== 'reviewed' ? 'pending' : e.review_status, now, u.id, e.id);
  C.audit(u.id, 'clock_out', 'time_entry', e.id, { clock_out_utc: null }, { clock_out_utc: now, ...stats });
  if (stats.over_min > 0) {
    C.notify(C.approversForBranch(e.branch_id).filter(x => x !== u.id), {
      type: 'review', th: `${u.name} ทำงานเกินกะ ${stats.over_min} นาที (รอตรวจสอบ)`, en: `${u.name} worked ${stats.over_min} min past shift (needs review)`,
      link: '#/approvals?tab=time',
    });
  }
  return { ok: true, entry: decorateEntry(get('SELECT * FROM time_entries WHERE id = ?', e.id)) };
})));

r.post('/clock/break/start', h(req => tx(() => {
  const e = openEntry(req.user.id);
  if (!e) fail(409, 'NOT_CLOCKED_IN');
  if (get('SELECT 1 FROM breaks WHERE time_entry_id = ? AND end_utc IS NULL', e.id)) fail(409, 'ALREADY_ON_BREAK');
  const shift = e.shift_id ? shiftById(e.shift_id) : null;
  const paid = shift ? shift.break_paid : (getSettings().default_break_paid ? 1 : 0);
  const info = run('INSERT INTO breaks (time_entry_id, start_utc, paid) VALUES (?,?,?)', e.id, T.nowIso(), paid ? 1 : 0);
  C.audit(req.user.id, 'break_start', 'time_entry', e.id, null, { break_id: Number(info.lastInsertRowid) });
  return { ok: true, entry: decorateEntry(e) };
})));
r.post('/clock/break/end', h(req => tx(() => {
  const e = openEntry(req.user.id);
  if (!e) fail(409, 'NOT_CLOCKED_IN');
  const b = get('SELECT * FROM breaks WHERE time_entry_id = ? AND end_utc IS NULL', e.id);
  if (!b) fail(409, 'NOT_ON_BREAK');
  run('UPDATE breaks SET end_utc = ? WHERE id = ?', T.nowIso(), b.id);
  C.audit(req.user.id, 'break_end', 'time_entry', e.id, null, { break_id: b.id });
  return { ok: true, entry: decorateEntry(e) };
})));

/* ---------------- time entries (history) ---------------- */
r.get('/time-entries', h(req => {
  const u = req.user;
  let userId = int(req.query.user_id) || u.id;
  if (userId !== u.id && !C.canManageUser(u, C.userById(userId))) fail(403, 'FORBIDDEN');
  const from = T.isDate(req.query.from) ? req.query.from : T.addDays(T.todayIn(C.branchTz(u.branch_id)), -30);
  const to = T.isDate(req.query.to) ? req.query.to : T.addDays(from, 45);
  const tz = C.branchTz(C.userById(userId).branch_id);
  return all('SELECT * FROM time_entries WHERE user_id = ? AND clock_in_utc >= ? AND clock_in_utc < ? ORDER BY clock_in_utc DESC',
    userId, T.zonedToUtc(from, '00:00', tz), T.zonedToUtc(T.addDays(to, 1), '00:00', tz)).map(decorateEntry);
}));

/* ---------------- time corrections ---------------- */
r.get('/corrections', h(req => {
  const u = req.user;
  const base = `SELECT c.*, u.name AS user_name, u.branch_id, a.name AS approver_name, d.name AS decided_by_name FROM time_corrections c
    JOIN users u ON u.id = c.user_id LEFT JOIN users a ON a.id = c.approver_id LEFT JOIN users d ON d.id = c.decided_by`;
  if (req.query.scope === 'team') {
    C.requireManager(u);
    const ids = C.managedBranchIds(u); if (!ids.length) return [];
    return all(`${base} WHERE u.branch_id IN (${ids.map(() => '?').join(',')}) AND c.user_id != ? ORDER BY c.status = 'pending' DESC, c.created_at DESC LIMIT 200`, ...ids, u.id).map(withCorrectionCtx);
  }
  return all(`${base} WHERE c.user_id = ? ORDER BY c.created_at DESC LIMIT 100`, u.id).map(withCorrectionCtx);
}));
function withCorrectionCtx(c) {
  c.shift = c.shift_id ? shiftById(c.shift_id) : null;
  c.entry = c.time_entry_id ? get('SELECT * FROM time_entries WHERE id = ?', c.time_entry_id) : null;
  c.timezone = C.branchTz(c.branch_id || (c.shift && c.shift.branch_id));
  return c;
}
r.post('/corrections', h(req => tx(() => {
  const u = req.user;
  const work_date = reqd(T.isDate(req.body.work_date) ? req.body.work_date : null, 'work_date');
  const reason = reqd(str(req.body.reason, 1000), 'reason');
  const newIn = req.body.new_in || null, newOut = req.body.new_out || null;
  if ((newIn && !T.isTime(newIn)) || (newOut && !T.isTime(newOut))) fail(400, 'BAD_TIME');
  if (!newIn && !newOut) fail(400, 'FIELD_REQUIRED', { field: 'new_in' });
  let entry = null, shift = null;
  if (req.body.time_entry_id) { entry = get('SELECT * FROM time_entries WHERE id = ? AND user_id = ?', int(req.body.time_entry_id), u.id); if (!entry) fail(404, 'NOT_FOUND'); }
  if (req.body.shift_id) { shift = get('SELECT * FROM shifts WHERE id = ? AND (user_id = ? OR original_user_id = ?)', int(req.body.shift_id), u.id, u.id); if (!shift) fail(404, 'NOT_FOUND'); }
  if (!shift && entry && entry.shift_id) shift = get('SELECT * FROM shifts WHERE id = ?', entry.shift_id);
  if (!entry && shift) entry = get('SELECT * FROM time_entries WHERE shift_id = ? AND user_id = ?', shift.id, u.id);
  const tz = C.branchTz(shift ? shift.branch_id : u.branch_id);
  const inUtc = newIn ? T.zonedToUtc(work_date, newIn, tz) : (entry ? entry.clock_in_utc : null);
  let outUtc = null;
  if (newOut) {
    const inLocal = newIn || (entry ? T.utcToZoned(entry.clock_in_utc, tz).time : '00:00');
    outUtc = T.zonedToUtc(newOut <= inLocal ? T.addDays(work_date, 1) : work_date, newOut, tz);
  }
  if (!inUtc) fail(400, 'FIELD_REQUIRED', { field: 'new_in' });
  if (outUtc && outUtc <= inUtc) fail(400, 'BAD_TIME');
  if (outUtc && outUtc > T.nowIso()) fail(400, 'TIME_IN_FUTURE');
  if (get(`SELECT 1 FROM time_corrections WHERE user_id = ? AND status = 'pending' AND work_date = ? AND COALESCE(shift_id,0) = ?`, u.id, work_date, shift ? shift.id : 0)) fail(409, 'DUPLICATE_PENDING');
  const approver = int(req.body.approver_id);
  const old = entry ? { clock_in_utc: entry.clock_in_utc, clock_out_utc: entry.clock_out_utc } : null;
  const info = run(`INSERT INTO time_corrections (user_id, time_entry_id, shift_id, work_date, new_in_utc, new_out_utc, reason, approver_id, old_values, new_values, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, u.id, entry ? entry.id : null, shift ? shift.id : null, work_date, inUtc, outUtc, reason, approver,
    old ? JSON.stringify(old) : null, JSON.stringify({ clock_in_utc: inUtc, clock_out_utc: outUtc || (entry && entry.clock_out_utc) || null }), T.nowIso());
  const id = Number(info.lastInsertRowid);
  C.audit(u.id, 'create', 'time_correction', id, old, { new_in_utc: inUtc, new_out_utc: outUtc, reason });
  C.notify(approver ? [approver] : C.approversForBranch(u.branch_id).filter(x => x !== u.id), {
    type: 'approval', th: `${u.name} ขอแก้ไขเวลา (${work_date})`, en: `${u.name} requested a time correction (${work_date})`, link: '#/approvals?tab=time',
  });
  return { ok: true, id };
})));
function decideCorrection(req, approve) {
  return tx(() => {
    const u = req.user; C.requireManager(u);
    const c = get('SELECT * FROM time_corrections WHERE id = ?', int(req.params.id));
    if (!c) fail(404, 'NOT_FOUND');
    const owner = C.userById(c.user_id);
    if (!C.canManageUser(u, owner)) fail(403, 'FORBIDDEN');
    if (c.status !== 'pending') fail(409, 'ALREADY_DECIDED');
    const note = str(req.body.note, 1000);
    if (!approve && !note) fail(400, 'REJECT_REASON_REQUIRED');
    const now = T.nowIso();
    let entryId = c.time_entry_id;
    if (approve) {
      const nv = JSON.parse(c.new_values);
      if (entryId) {
        const before = get('SELECT clock_in_utc, clock_out_utc FROM time_entries WHERE id = ?', entryId);
        run(`UPDATE time_entries SET clock_in_utc = ?, clock_out_utc = ?, source = 'correction', updated_at = ?, updated_by = ? WHERE id = ?`, nv.clock_in_utc, nv.clock_out_utc, now, u.id, entryId);
        C.audit(u.id, 'correct', 'time_entry', entryId, before, nv, `correction #${c.id}`);
      } else {
        const sh = c.shift_id ? get('SELECT * FROM shifts WHERE id = ?', c.shift_id) : null;
        const info = run(`INSERT INTO time_entries (user_id, shift_id, branch_id, clock_in_utc, clock_out_utc, source, created_at, updated_by, updated_at) VALUES (?,?,?,?,?, 'correction', ?,?,?)`,
          c.user_id, c.shift_id, sh ? sh.branch_id : owner.branch_id, nv.clock_in_utc, nv.clock_out_utc, now, u.id, now);
        entryId = Number(info.lastInsertRowid);
        C.audit(u.id, 'create', 'time_entry', entryId, null, nv, `correction #${c.id}`);
      }
      const e = get('SELECT * FROM time_entries WHERE id = ?', entryId);
      const st = C.entryStats(e, e.shift_id ? get('SELECT * FROM shifts WHERE id = ?', e.shift_id) : null);
      if (st.over_min > 0 && e.review_status === 'none') run(`UPDATE time_entries SET review_status = 'pending', review_reasons = 'over' WHERE id = ?`, entryId);
    }
    run('UPDATE time_corrections SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?, time_entry_id = ? WHERE id = ?', approve ? 'approved' : 'rejected', u.id, now, note, entryId, c.id);
    C.audit(u.id, approve ? 'approve' : 'reject', 'time_correction', c.id, { status: 'pending' }, { status: approve ? 'approved' : 'rejected', note });
    C.notify(c.user_id, approve
      ? { type: 'decision', th: `คำขอแก้ไขเวลา ${c.work_date} ได้รับอนุมัติ`, en: `Time correction for ${c.work_date} approved`, link: '#/requests?tab=time' }
      : { type: 'decision', th: `คำขอแก้ไขเวลา ${c.work_date} ไม่ได้รับอนุมัติ`, en: `Time correction for ${c.work_date} rejected`, body_th: note, body_en: note, link: '#/requests?tab=time' });
    return { ok: true };
  });
}
r.post('/corrections/:id/approve', h(req => decideCorrection(req, true)));
r.post('/corrections/:id/reject', h(req => decideCorrection(req, false)));
r.post('/corrections/:id/cancel', h(req => tx(() => {
  const c = get('SELECT * FROM time_corrections WHERE id = ? AND user_id = ?', int(req.params.id), req.user.id);
  if (!c) fail(404, 'NOT_FOUND'); if (c.status !== 'pending') fail(409, 'ALREADY_DECIDED');
  run(`UPDATE time_corrections SET status = 'cancelled' WHERE id = ?`, c.id);
  C.audit(req.user.id, 'cancel', 'time_correction', c.id);
  return { ok: true };
})));

/* ---------------- availability ---------------- */
r.get('/availability', h(req => {
  const uid = int(req.query.user_id) || req.user.id;
  if (uid !== req.user.id && !C.canManageUser(req.user, C.userById(uid))) fail(403, 'FORBIDDEN');
  return all('SELECT * FROM availability WHERE user_id = ? ORDER BY weekday, start_time', uid);
}));
r.put('/availability', h(req => tx(() => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  const before = all('SELECT weekday, start_time, end_time, available, note FROM availability WHERE user_id = ?', req.user.id);
  run('DELETE FROM availability WHERE user_id = ?', req.user.id);
  for (const x of rows) {
    const wd = int(x.weekday); if (wd === null || wd < 0 || wd > 6) continue;
    const st = T.isTime(x.start_time) ? x.start_time : null, et = T.isTime(x.end_time) ? x.end_time : null;
    run('INSERT INTO availability (user_id, weekday, start_time, end_time, available, note, updated_at) VALUES (?,?,?,?,?,?,?)',
      req.user.id, wd, st, et, x.available === false || x.available === 0 ? 0 : 1, str(x.note, 200), T.nowIso());
  }
  C.audit(req.user.id, 'update', 'availability', req.user.id, before, rows);
  return { ok: true };
})));

/* ---------------- badges ---------------- */
r.get('/badges', h(req => {
  const u = req.user;
  const out = {
    unread: get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', u.id).n,
    incoming: get(`SELECT COUNT(*) AS n FROM swap_requests WHERE target_user_id = ? AND status = 'pending_peer'`, u.id).n,
    approvals: 0,
  };
  const ids = C.managedBranchIds(u);
  if (ids.length) {
    const q = ids.map(() => '?').join(',');
    out.approvals =
      get(`SELECT COUNT(*) AS n FROM leave_requests l JOIN users x ON x.id = l.user_id WHERE x.branch_id IN (${q}) AND l.user_id != ? AND l.status IN ('pending','cancel_requested')`, ...ids, u.id).n +
      get(`SELECT COUNT(*) AS n FROM swap_requests sw JOIN shifts s ON s.id = sw.requester_shift_id WHERE s.branch_id IN (${q}) AND sw.status = 'pending_manager' AND sw.requester_id != ? AND sw.target_user_id != ?`, ...ids, u.id, u.id).n +
      get(`SELECT COUNT(*) AS n FROM time_corrections c JOIN users x ON x.id = c.user_id WHERE x.branch_id IN (${q}) AND c.user_id != ? AND c.status = 'pending'`, ...ids, u.id).n +
      get(`SELECT COUNT(*) AS n FROM time_entries te WHERE te.branch_id IN (${q}) AND te.user_id != ? AND te.review_status = 'pending' AND te.clock_out_utc IS NOT NULL`, ...ids, u.id).n +
      get(`SELECT COUNT(*) AS n FROM users WHERE branch_id IN (${q}) AND signup_status = 'pending'`, ...ids).n;
  }
  return out;
}));

/* ---------------- notifications ---------------- */
r.get('/notifications', h(req => all('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', req.user.id)));
r.post('/notifications/read', h(req => {
  if (req.body.all) run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', T.nowIso(), req.user.id);
  else for (const id of (req.body.ids || [])) run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?', T.nowIso(), int(id), req.user.id);
  return { ok: true };
}));

module.exports = r;
