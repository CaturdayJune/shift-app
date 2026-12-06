'use strict';
/* Demo data. All dates are relative to "today" so every flow can be tried at any time. */
const fs = require('fs');
const path = require('path');
const { db, run, get, all, tx, saveSettings, DEFAULT_SETTINGS, DATA_DIR } = require('./db');
const { hashPassword } = require('./auth');
const T = require('./time');
const C = require('./core');

const PASSWORD = 'demo1234';
const TABLES = ['audit_log', 'notifications', 'swap_requests', 'attachments', 'leave_request_shifts', 'leave_requests', 'leave_quotas', 'leave_types',
  'time_corrections', 'breaks', 'time_entries', 'shifts', 'availability', 'sessions', 'manager_branches', 'user_positions', 'users', 'positions', 'branches', 'settings'];

// 1x1 PNG used as a sample "medical certificate"
const SAMPLE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function seed({ reset }) {
  tx(() => {
    if (reset) for (const t of TABLES) db.exec(`DELETE FROM ${t}`);
    const now = T.nowIso();
    saveSettings({ ...DEFAULT_SETTINGS, company_name: 'Demo Café Group Co., Ltd.' });

    const br = (name, tz, lat, lng, addr) => Number(run('INSERT INTO branches (name, timezone, lat, lng, radius_m, address, created_at) VALUES (?,?,?,?,?,?,?)', name, tz, lat, lng, 200, addr, now).lastInsertRowid);
    const B1 = br('Nimman · นิมมาน', 'Asia/Bangkok', 18.7996, 98.9676, 'Nimmanhaemin Rd, Chiang Mai');
    const B2 = br('Old City · เมืองเก่า', 'Asia/Bangkok', 18.7877, 98.9931, 'Ratchadamnoen Rd, Chiang Mai');
    const B3 = br('Sydney CBD', 'Australia/Sydney', -33.8688, 151.2093, 'George St, Sydney NSW');

    const pos = (name, color) => Number(run('INSERT INTO positions (name, color) VALUES (?,?)', name, color).lastInsertRowid);
    const BAR = pos('บาริสต้า / Barista', '#7c4dff'), CASH = pos('แคชเชียร์ / Cashier', '#0091ea'), KIT = pos('ครัว / Kitchen', '#ef6c00'), SRV = pos('เสิร์ฟ / Server', '#2e7d32');

    const pw = hashPassword(PASSWORD);
    const usr = (name, email, role, branch, position, code, extraPos = [], lang = 'th') => {
      const id = Number(run('INSERT INTO users (name, email, password_hash, role, branch_id, position_id, employee_code, lang, phone, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        name, email, pw, role, branch, position, code, lang, '08x-xxx-xxxx', now).lastInsertRowid);
      for (const p of [position, ...extraPos].filter(Boolean)) run('INSERT OR IGNORE INTO user_positions VALUES (?,?)', id, p);
      return id;
    };
    const ADMIN = usr('สมศรี ใจดี (เจ้าของ)', 'admin@demo.com', 'admin', B1, null, 'A001');
    const MGR = usr('วิชัย มั่นคง (ผู้จัดการ)', 'manager@demo.com', 'manager', B1, SRV, 'M001', [BAR, CASH]);
    const MGR2 = usr('Emma Wilson (Manager)', 'manager.syd@demo.com', 'manager', B3, SRV, 'M002', [BAR], 'en');
    run('INSERT INTO manager_branches VALUES (?,?),(?,?),(?,?)', MGR, B1, MGR, B2, MGR2, B3);
    const PLOY = usr('พลอย ศรีสุข', 'ploy@demo.com', 'employee', B1, BAR, 'E101', [CASH]);
    const NAT = usr('ณัฐ วงศ์ไทย', 'nat@demo.com', 'employee', B1, BAR, 'E102', [CASH]);
    const MINT = usr('มิ้นท์ แก้วใส', 'mint@demo.com', 'employee', B1, CASH, 'E103', [SRV]);
    const TON = usr('ต้น ทองดี', 'ton@demo.com', 'employee', B1, KIT, 'E104');
    const FAH = usr('ฟ้า ใสสะอาด', 'fah@demo.com', 'employee', B1, SRV, 'E105', [CASH]);
    const BEAM = usr('บีม รุ่งเรือง', 'beam@demo.com', 'employee', B2, BAR, 'E201', [SRV]);
    const AOM = usr('ออม สุขใจ', 'aom@demo.com', 'employee', B2, SRV, 'E202', [CASH]);
    const JACK = usr('Jack Brown', 'jack@demo.com', 'employee', B3, BAR, 'E301', [], 'en');
    const LILY = usr('Lily Chen', 'lily@demo.com', 'employee', B3, SRV, 'E302', [CASH], 'en');

    // leave types — sample values only; each company sets its own policy
    const lt = (th, en, paid, quota, doc, color, sort) => Number(run('INSERT INTO leave_types (name_th, name_en, paid, default_quota_days, requires_doc, color, sort) VALUES (?,?,?,?,?,?,?)', th, en, paid, quota, doc, color, sort).lastInsertRowid);
    const SICK = lt('ลาป่วย', 'Sick leave', 1, 30, 0, '#e53935', 1);
    const ANNUAL = lt('ลาพักร้อน', 'Annual leave', 1, 6, 0, '#1e88e5', 2);
    const PERSONAL = lt('ลากิจ', 'Personal leave', 1, 3, 0, '#8e24aa', 3);
    lt('ลาไม่รับค่าจ้าง', 'Unpaid leave', 0, null, 0, '#757575', 4);
    lt('อื่น ๆ (ต้องแนบเอกสาร)', 'Other (document required)', 1, null, 1, '#00897b', 5);
    const year = +T.todayIn('Asia/Bangkok').slice(0, 4);
    run('INSERT INTO leave_quotas VALUES (?,?,?,?)', PLOY, ANNUAL, year, 8); // example per-person override

    // availability
    const av = (u, wd, s, e, ok = 1, note = null) => run('INSERT INTO availability (user_id, weekday, start_time, end_time, available, note, updated_at) VALUES (?,?,?,?,?,?,?)', u, wd, s, e, ok, note, now);
    for (const wd of [1, 2, 3, 4, 5]) av(PLOY, wd, '07:00', '17:00');
    av(PLOY, 0, null, null, 0, 'เรียนวันอาทิตย์');
    for (const wd of [0, 1, 2, 3, 4, 5, 6]) av(NAT, wd, '06:00', '23:00');
    for (const wd of [3, 4, 5, 6, 0]) av(FAH, wd, '10:00', '22:00');

    // shifts: 7 days back to 20 days ahead
    const tzOf = { [B1]: 'Asia/Bangkok', [B2]: 'Asia/Bangkok', [B3]: 'Australia/Sydney' };
    const today = { [B1]: T.todayIn('Asia/Bangkok'), [B3]: T.todayIn('Australia/Sydney') };
    today[B2] = today[B1];
    const mk = (branch, position, user, date, start, end, brk, status, extra = {}) => {
      const r = T.shiftRange(date, start, end, tzOf[branch]);
      return Number(run(`INSERT INTO shifts (branch_id, position_id, user_id, local_date, start_local, end_local, start_utc, end_utc, break_minutes, break_paid, status, needs_cover, original_user_id, cover_reason, leave_request_id, note, created_by, created_at, updated_by, updated_at, published_at, reminder_sent)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`, branch, position, user, date, start, end, r.start_utc, r.end_utc, brk, extra.paid ? 1 : 0, status, user ? 0 : 1,
        extra.orig ?? null, extra.cover ?? null, extra.leave ?? null, extra.note ?? null, MGR, now, MGR, now, status === 'published' ? now : null).lastInsertRowid);
    };
    const nextWeekStart = T.addDays(T.startOfWeek(today[B1]), 7);
    const statusFor = d => (d >= T.addDays(nextWeekStart, 7) ? 'draft' : 'published'); // week after next = draft (try Publish)
    const pattern = {
      [PLOY]: { days: [1, 2, 3, 4, 5], s: '07:00', e: '15:00', p: BAR, b: B1 },
      [NAT]: { days: [0, 1, 3, 4, 6], s: '14:00', e: '22:00', p: BAR, b: B1 },
      [MINT]: { days: [1, 2, 3, 5, 6], s: '10:00', e: '18:00', p: CASH, b: B1 },
      [TON]: { days: [2, 3, 4, 5, 6], s: '22:00', e: '06:00', p: KIT, b: B1 }, // overnight
      [FAH]: { days: [0, 3, 4, 5, 6], s: '11:00', e: '19:00', p: SRV, b: B1 },
      [MGR]: { days: [1, 2, 3, 4, 5], s: '09:00', e: '17:00', p: SRV, b: B1 },
      [BEAM]: { days: [0, 1, 2, 4, 5, 6], s: '08:00', e: '16:00', p: BAR, b: B2 },
      [AOM]: { days: [0, 2, 3, 4, 5, 6], s: '12:00', e: '20:00', p: SRV, b: B2 },
      [JACK]: { days: [1, 2, 3, 4, 5], s: '06:30', e: '14:30', p: BAR, b: B3 },
      [LILY]: { days: [0, 3, 4, 5, 6], s: '11:00', e: '19:00', p: SRV, b: B3 },
    };
    const shiftOf = {}; // `${user}|${date}` -> id
    for (const [uid, pt] of Object.entries(pattern)) {
      for (let i = -7; i <= 20; i++) {
        const date = T.addDays(today[pt.b], i);
        const wd = T.weekday(date);
        let { s, e } = pt;
        const dyn = { [PLOY]: 1, [NAT]: 1, [MINT]: 3, [FAH]: 2 }[uid];
        if (dyn && i === 0) {
          // today's shifts for these people start 1–3 h before "now", so the demo always shows
          // someone working / on break / not clocked in, and Ploy can try Clock In at any hour
          const nowLocal = T.utcToZoned(now, tzOf[pt.b]).time;
          const hh = Math.max(0, +nowLocal.slice(0, 2) - dyn);
          s = `${String(hh).padStart(2, '0')}:00`; e = `${String((hh + 8) % 24).padStart(2, '0')}:00`;
        } else if (!pt.days.includes(wd)) continue;
        shiftOf[`${uid}|${date}`] = mk(pt.b, pt.p, +uid, date, s, e, 60, statusFor(date));
      }
    }
    // extra open shift that needs a person
    mk(B1, SRV, null, T.addDays(today[B1], 2), '17:00', '23:00', 30, 'published', { note: 'งานเลี้ยงลูกค้า / private event' });

    const D = n => T.addDays(today[B1], n);
    const S = (u, n) => { const id = shiftOf[`${u}|${D(n)}`]; return id ? get('SELECT * FROM shifts WHERE id = ?', id) : null; };
    // most recent past day (2–6 days ago) on which Nat had a shift: he "forgot to clock" that day
    const natMissDay = [-2, -3, -4, -5, -6].find(n => shiftOf[`${NAT}|${D(n)}`]) ?? -2;

    // time entries for past shifts
    const addMin = (iso, m) => new Date(new Date(iso).getTime() + m * 60000).toISOString();
    let k = 0;
    for (const sh of all(`SELECT * FROM shifts WHERE status = 'published' AND user_id IS NOT NULL AND end_utc < ? ORDER BY start_utc`, now)) {
      k++;
      if (sh.user_id === NAT && sh.local_date === D(natMissDay)) continue; // forgot -> correction request below
      if (k % 11 === 0) continue; // a few no-shows
      const late = k % 5 === 0 ? 12 + (k % 7) : -(k % 6);
      const over = k % 7 === 0 ? 35 + k % 20 : k % 3;
      const inT = addMin(sh.start_utc, late), outT = addMin(sh.end_utc, over);
      const reviewed = sh.local_date < D(-2);
      const st = over > 10;
      const id = Number(run(`INSERT INTO time_entries (user_id, shift_id, branch_id, clock_in_utc, clock_out_utc, review_status, review_reasons, ot_approved_min, reviewed_by, reviewed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        sh.user_id, sh.id, sh.branch_id, inT, outT, st ? (reviewed ? 'reviewed' : 'pending') : 'none', st ? 'over' : null, st && reviewed ? Math.floor(over / 15) * 15 : 0, st && reviewed ? MGR : null, st && reviewed ? now : null, inT).lastInsertRowid);
      const bs = addMin(sh.start_utc, 240);
      run('INSERT INTO breaks (time_entry_id, start_utc, end_utc, paid) VALUES (?,?,?,0)', id, bs, addMin(bs, 55 + (k % 10)));
    }
    // today: people whose shift already started are working / on break; Nat (if started) shows "not clocked in"
    for (const sh of all(`SELECT * FROM shifts WHERE status = 'published' AND user_id IS NOT NULL AND start_utc <= ? AND end_utc > ?`, now, now)) {
      if ([PLOY, NAT, BEAM].includes(sh.user_id)) continue;
      const inT = addMin(sh.start_utc, sh.user_id === MINT ? 9 : -3);
      const id = Number(run('INSERT INTO time_entries (user_id, shift_id, branch_id, clock_in_utc, created_at) VALUES (?,?,?,?,?)', sh.user_id, sh.id, sh.branch_id, inT, inT).lastInsertRowid);
      if (sh.user_id === MINT && new Date(now) - new Date(inT) > 20 * 60000) run('INSERT INTO breaks (time_entry_id, start_utc, paid) VALUES (?,?,0)', id, addMin(now, -10));
    }
    // off-schedule entry yesterday (pending review)
    const offIn = T.zonedToUtc(D(-1), '19:00', 'Asia/Bangkok');
    run(`INSERT INTO time_entries (user_id, branch_id, clock_in_utc, clock_out_utc, off_schedule, off_schedule_reason, review_status, review_reasons, created_at) VALUES (?,?,?,?,1,?, 'pending', 'off_schedule', ?)`,
      FAH, B1, offIn, addMin(offIn, 150), 'ผู้จัดการขอให้มาช่วยงานเลี้ยงเย็นนี้ / asked to help with evening event', offIn);

    // ---- leave requests ----
    const leave = (u, type, s, e, unit, days, reason, status, extra = {}) => {
      const id = Number(run(`INSERT INTO leave_requests (user_id, leave_type_id, start_date, end_date, unit, half, days, reason, status, is_emergency, expected_duration, approver_id, decided_by, decided_at, decision_note, info_request, submitted_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, u, type, s, e, unit, extra.half ?? null, days, reason, status, extra.emergency ? 1 : 0, extra.duration ?? null, extra.approver ?? MGR,
        extra.decided ? MGR : null, extra.decided ? now : null, extra.note ?? null, extra.info ?? null, status === 'draft' ? null : now, now, now).lastInsertRowid);
      C.audit(u, status === 'draft' ? 'create_draft' : 'submit', 'leave_request', id, null, { status });
      if (extra.decided) C.audit(MGR, status === 'approved' ? 'approve' : status, 'leave_request', id, { status: 'pending' }, { status, note: extra.note });
      return id;
    };
    // pending annual leave next week (Fah)
    const fahDay = [7, 8, 9, 10, 11, 12, 13].find(n => shiftOf[`${FAH}|${D(n)}`] && shiftOf[`${FAH}|${D(n + 1)}`]) ?? 8;
    leave(FAH, ANNUAL, D(fahDay), D(fahDay + 1), 'full', 2, 'ไปงานแต่งงานญาติที่ลำปาง', 'pending');
    // approved sick leave with document (Aom, 2 days ago)
    const L2 = leave(AOM, SICK, D(-2), D(-2), 'full', 1, 'ไข้หวัด', 'approved', { decided: true, note: 'หายไว ๆ นะ' });
    const stored = 'sample-medical-cert.png';
    fs.writeFileSync(path.join(DATA_DIR, 'uploads', stored), SAMPLE_PNG);
    run('INSERT INTO attachments (user_id, leave_request_id, filename, mime, size, stored_name, uploaded_at) VALUES (?,?,?,?,?,?,?)', AOM, L2, 'ใบรับรองแพทย์.png', 'image/png', SAMPLE_PNG.length, stored, now);
    // info requested (Mint)
    leave(MINT, SICK, D(-3), D(-3), 'full', 1, 'ปวดท้อง', 'info_requested', { info: 'รบกวนแนบใบรับรองแพทย์ภายใน 3 วัน / please attach a medical certificate' });
    // draft (Ploy)
    leave(PLOY, PERSONAL, D(10), D(10), 'half', 0.5, 'ติดต่อราชการ', 'draft', { half: 'am' });
    // approved future leave for Ton -> his shift becomes "needs cover"
    const tonDay = [3, 4, 5, 6].map(D).find(d => shiftOf[`${TON}|${d}`]);
    if (tonDay) {
      const L5 = leave(TON, ANNUAL, tonDay, tonDay, 'full', 1, 'พาแม่ไปหาหมอ', 'approved', { decided: true });
      const sid = shiftOf[`${TON}|${tonDay}`];
      run(`UPDATE shifts SET original_user_id = user_id, user_id = NULL, needs_cover = 1, cover_reason = 'leave', leave_request_id = ? WHERE id = ?`, L5, sid);
      run('INSERT INTO leave_request_shifts VALUES (?,?)', L5, sid);
    }
    // emergency leave today (Beam) — pending, urgent
    const beamShift = shiftOf[`${BEAM}|${D(0)}`] || shiftOf[`${BEAM}|${D(1)}`];
    const beamDate = shiftOf[`${BEAM}|${D(0)}`] ? D(0) : D(1);
    const L6 = leave(BEAM, SICK, beamDate, beamDate, 'full', 1, 'มีไข้สูงตั้งแต่เมื่อคืน จะไปหาหมอ', 'pending', { emergency: true, duration: '1 วัน / 1 day' });
    if (beamShift) run('INSERT INTO leave_request_shifts VALUES (?,?)', L6, beamShift);

    // ---- swaps ----
    // Nat asks Ploy to swap (pending peer) — pick a future day where both have shifts
    let swapDay = null;
    for (let i = 1; i <= 6; i++) if (shiftOf[`${PLOY}|${D(i)}`] && shiftOf[`${NAT}|${D(i + 1)}`] && !shiftOf[`${PLOY}|${D(i + 1)}`] && !shiftOf[`${NAT}|${D(i)}`]) { swapDay = i; break; }
    if (swapDay === null) for (let i = 1; i <= 6; i++) if (shiftOf[`${PLOY}|${D(i)}`] && shiftOf[`${NAT}|${D(i)}`]) { swapDay = i; break; }
    const swap = (kind, req, a, target, b, reason, status) => {
      const A = get('SELECT * FROM shifts WHERE id = ?', a), Bs = b ? get('SELECT * FROM shifts WHERE id = ?', b) : null;
      const exp = Bs && Bs.start_utc < A.start_utc ? Bs.start_utc : A.start_utc;
      const id = Number(run('INSERT INTO swap_requests (kind, requester_id, requester_shift_id, target_user_id, target_shift_id, reason, status, peer_responded_at, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        kind, req, a, target, b, reason, status, status === 'pending_manager' ? now : null, exp, now).lastInsertRowid);
      C.audit(req, 'create', 'swap_request', id, null, { kind, status });
      return id;
    };
    if (swapDay !== null) {
      const natShift = shiftOf[`${NAT}|${D(swapDay + 1)}`] || shiftOf[`${NAT}|${D(swapDay)}`];
      const ployShift = shiftOf[`${PLOY}|${D(swapDay)}`];
      // Nat requests Ploy's... no: Nat offers his evening shift for Ploy's morning shift
      if (natShift && ployShift && C.validateSwap({ kind: 'swap', requester_id: NAT, requester_shift_id: natShift, target_user_id: PLOY, target_shift_id: ployShift }).length === 0) {
        swap('swap', NAT, natShift, PLOY, ployShift, 'มีสอบช่วงเย็น ขอแลกเป็นกะเช้าได้ไหม', 'pending_peer');
        C.notify(PLOY, { type: 'swap', th: 'ณัฐ วงศ์ไทย ขอแลกกะกับคุณ', en: 'Nat wants to swap shifts with you', link: '#/requests?tab=swap' });
      } else if (ployShift) {
        swap('cover', NAT, natShift, PLOY, null, 'มีธุระ ขอให้ช่วยรับกะแทน', 'pending_peer');
      }
    }
    // Mint asked Fah to cover — Fah accepted, waiting for manager
    for (let i = 1; i <= 6; i++) {
      const ms = shiftOf[`${MINT}|${D(i)}`];
      if (ms && C.validateSwap({ kind: 'cover', requester_id: MINT, requester_shift_id: ms, target_user_id: FAH }).length === 0) {
        swap('cover', MINT, ms, FAH, null, 'ต้องพาลูกไปฉีดวัคซีน', 'pending_manager');
        break;
      }
    }

    // ---- time correction (Nat forgot to clock 2 days ago) ----
    const natMissed = S(NAT, natMissDay);
    if (natMissed) {
      const inU = T.zonedToUtc(D(natMissDay), natMissed.start_local, 'Asia/Bangkok');
      const outU = natMissed.end_utc;
      const id = Number(run(`INSERT INTO time_corrections (user_id, shift_id, work_date, new_in_utc, new_out_utc, reason, approver_id, new_values, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
        NAT, natMissed.id, D(natMissDay), inU, outU, 'โทรศัพท์แบตหมด ลืมลงเวลาทั้งเข้าและออก', MGR, JSON.stringify({ clock_in_utc: inU, clock_out_utc: outU }), now).lastInsertRowid);
      C.audit(NAT, 'create', 'time_correction', id, null, { reason: 'forgot' });
    }

    // ---- notifications ----
    C.notify([MGR, ADMIN], { type: 'urgent', urgent: 1, th: '🚨 เร่งด่วน: บีม รุ่งเรือง แจ้งลาฉุกเฉิน', en: '🚨 URGENT: Beam emergency leave', link: `#/leave/${L6}` });
    C.notify(MINT, { type: 'doc', th: 'ผู้จัดการขอเอกสารเพิ่มเติมสำหรับใบลา', en: 'Manager requested a document for your leave', link: '#/requests' });
    C.notify([PLOY, NAT, MINT, TON, FAH], { type: 'schedule', th: 'เผยแพร่ตารางงานสัปดาห์นี้แล้ว', en: 'This week\'s schedule is published', link: '#/schedule' });
    C.notify(MGR, { type: 'approval', th: 'มีคำขอรออนุมัติ 4 รายการ', en: '4 requests are waiting for approval', link: '#/approvals' });
  });
}
module.exports = { seed, PASSWORD };
if (require.main === module) { seed({ reset: true }); console.log('Demo data reset. Password for all accounts:', PASSWORD); }
