'use strict';
const { all, run, get, getSettings } = require('./db');
const C = require('./core');
const T = require('./time');

function tick() {
  const s = getSettings();
  const now = T.nowIso();
  // 1) upcoming shift reminders
  const soon = new Date(Date.now() + s.shift_reminder_min * 60000).toISOString();
  for (const sh of all(`SELECT * FROM shifts WHERE status = 'published' AND user_id IS NOT NULL AND reminder_sent = 0 AND start_utc > ? AND start_utc <= ?`, now, soon)) {
    run('UPDATE shifts SET reminder_sent = 1 WHERE id = ?', sh.id);
    C.notify(sh.user_id, { type: 'reminder', th: `ใกล้ถึงเวลาเริ่มงาน: ${C.shiftLabel(sh)}`, en: `Your shift starts soon: ${C.shiftLabel(sh)}`, link: '#/' });
  }
  // 2) forgot to clock out
  for (const e of all(`SELECT te.*, s.end_utc AS shift_end, u.name AS user_name FROM time_entries te LEFT JOIN shifts s ON s.id = te.shift_id JOIN users u ON u.id = te.user_id
      WHERE te.clock_out_utc IS NULL AND te.forgot_notified = 0`)) {
    const due = e.shift_end ? new Date(new Date(e.shift_end).getTime() + s.forgot_clockout_min * 60000) : new Date(new Date(e.clock_in_utc).getTime() + 12 * 3600000);
    if (due.toISOString() > now) continue;
    run('UPDATE time_entries SET forgot_notified = 1 WHERE id = ?', e.id);
    C.notify(e.user_id, { type: 'forgot', urgent: 1, th: 'คุณยังไม่ได้ Clock Out — หากลืม กรุณาส่งคำขอแก้ไขเวลา', en: 'You have not clocked out — if you forgot, please request a time correction', link: '#/' });
    C.notify(C.approversForBranch(e.branch_id).filter(x => x !== e.user_id), { type: 'forgot', th: `${e.user_name} ยังไม่ Clock Out หลังเลิกกะ`, en: `${e.user_name} has not clocked out after shift end`, link: '#/dashboard' });
  }
  // 3) swap requests expire when either shift starts
  for (const sw of all(`SELECT * FROM swap_requests WHERE status IN ('pending_peer','pending_manager') AND expires_at <= ?`, now)) {
    run(`UPDATE swap_requests SET status = 'expired' WHERE id = ?`, sw.id);
    C.audit(null, 'expire', 'swap_request', sw.id, { status: sw.status }, { status: 'expired' });
    C.notify([sw.requester_id, sw.target_user_id], { type: 'swap', th: 'คำขอแลกกะหมดอายุ เพราะถึงเวลาเริ่มกะแล้ว', en: 'Swap request expired because the shift has started', link: '#/requests?tab=swap' });
  }
  run('DELETE FROM sessions WHERE expires_at < ?', now);
}
function start() {
  const safe = () => { try { tick(); } catch (e) { console.error('[jobs]', e); } };
  safe();
  return setInterval(safe, 60000);
}
module.exports = { start, tick };
