'use strict';
/* Admin: delete records and clear the sample data so the company can start fresh. */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, all, get, run, tx, DATA_DIR } = require('./db');
const C = require('./core');
const { h, int } = require('./helpers');

const r = express.Router();
const { fail } = C;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const removeFiles = rows => { for (const a of rows) { try { fs.unlinkSync(path.join(UPLOAD_DIR, a.stored_name)); } catch (_) { /* already gone */ } } };

/** Remove a user and everything that belongs only to them. Their shifts stay as open shifts. */
function purgeUser(id) {
  const files = all('SELECT stored_name FROM attachments WHERE user_id = ? OR leave_request_id IN (SELECT id FROM leave_requests WHERE user_id = ?)', id, id);
  run('DELETE FROM attachments WHERE user_id = ? OR leave_request_id IN (SELECT id FROM leave_requests WHERE user_id = ?)', id, id);
  run('DELETE FROM swap_requests WHERE requester_id = ? OR target_user_id = ?', id, id);
  run('DELETE FROM leave_requests WHERE user_id = ?', id);
  run('UPDATE leave_requests SET approver_id = NULL WHERE approver_id = ?', id);
  run('DELETE FROM time_corrections WHERE user_id = ?', id);
  run('DELETE FROM time_entries WHERE user_id = ?', id);
  run('UPDATE shifts SET user_id = NULL, needs_cover = 1 WHERE user_id = ?', id);
  run('UPDATE shifts SET original_user_id = NULL WHERE original_user_id = ?', id);
  run('DELETE FROM users WHERE id = ?', id); // sessions, notifications, availability, quotas, positions, managed branches cascade
  return files;
}

r.get('/admin/users/:id/usage', h(req => {
  C.requireAdmin(req.user);
  const id = int(req.params.id);
  const n = (sql) => get(sql, id).n;
  return {
    shifts: n('SELECT COUNT(*) AS n FROM shifts WHERE user_id = ?'),
    time_entries: n('SELECT COUNT(*) AS n FROM time_entries WHERE user_id = ?'),
    leave_requests: n('SELECT COUNT(*) AS n FROM leave_requests WHERE user_id = ?'),
  };
}));

r.delete('/admin/users/:id', h(req => {
  C.requireAdmin(req.user);
  const u = get('SELECT id, name, email, role FROM users WHERE id = ?', int(req.params.id));
  if (!u) fail(404, 'NOT_FOUND');
  if (u.id === req.user.id) fail(400, 'CANNOT_DELETE_SELF');
  if (u.role === 'admin' && get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?", u.id).n === 0) fail(400, 'LAST_ADMIN');
  const files = tx(() => { const f = purgeUser(u.id); C.audit(req.user.id, 'delete', 'user', u.id, u, null); return f; });
  removeFiles(files);
  return { ok: true };
}));

/* Branches, positions and leave types can be deleted only while nothing uses them; otherwise deactivate. */
function deleteIfUnused(req, { table, entity, uses }) {
  C.requireAdmin(req.user);
  const id = int(req.params.id);
  const row = get(`SELECT * FROM ${table} WHERE id = ?`, id);
  if (!row) fail(404, 'NOT_FOUND');
  for (const [sql, what] of uses) { const n = get(sql, id).n; if (n) fail(409, 'IN_USE', { n, what }); }
  tx(() => { run(`DELETE FROM ${table} WHERE id = ?`, id); C.audit(req.user.id, 'delete', entity, id, row, null); });
  return { ok: true };
}
r.delete('/admin/branches/:id', h(req => deleteIfUnused(req, { table: 'branches', entity: 'branch', uses: [
  ['SELECT COUNT(*) AS n FROM users WHERE branch_id = ?', 'users'], ['SELECT COUNT(*) AS n FROM shifts WHERE branch_id = ?', 'shifts'], ['SELECT COUNT(*) AS n FROM time_entries WHERE branch_id = ?', 'time_entries']] })));
r.delete('/admin/positions/:id', h(req => deleteIfUnused(req, { table: 'positions', entity: 'position', uses: [
  ['SELECT COUNT(*) AS n FROM users WHERE position_id = ?', 'users'], ['SELECT COUNT(*) AS n FROM shifts WHERE position_id = ?', 'shifts']] })));
r.delete('/admin/leave-types/:id', h(req => deleteIfUnused(req, { table: 'leave_types', entity: 'leave_type', uses: [
  ['SELECT COUNT(*) AS n FROM leave_requests WHERE leave_type_id = ?', 'leave_requests']] })));

/* Start fresh: delete every user except the admin doing it, and all shifts, time, leave, swaps, notifications and history. */
r.post('/admin/clear-data', h(req => {
  C.requireAdmin(req.user);
  if (String((req.body || {}).confirm || '').trim().toUpperCase() !== 'DELETE') fail(400, 'CONFIRM_REQUIRED');
  const keepSetup = (req.body || {}).keep_setup !== false;
  const files = all('SELECT stored_name FROM attachments');
  tx(() => {
    for (const t of ['swap_requests', 'attachments', 'leave_request_shifts', 'leave_requests', 'time_corrections', 'breaks', 'time_entries', 'shifts', 'availability', 'notifications', 'audit_log'])
      db.exec(`DELETE FROM ${t}`);
    run('DELETE FROM sessions WHERE user_id != ?', req.user.id);
    run('DELETE FROM users WHERE id != ?', req.user.id);
    if (!keepSetup) {
      run('UPDATE users SET branch_id = NULL, position_id = NULL WHERE id = ?', req.user.id);
      for (const t of ['leave_quotas', 'user_positions', 'manager_branches', 'leave_types', 'positions', 'branches']) db.exec(`DELETE FROM ${t}`);
    }
    C.audit(req.user.id, 'clear_data', 'company', null, null, { keep_setup: keepSetup });
  });
  removeFiles(files);
  return { ok: true };
}));

module.exports = r;
