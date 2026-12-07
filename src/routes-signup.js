'use strict';
/* Self sign-up with email + password. New accounts start inactive and wait for an admin
   or a manager of the chosen branch to approve them in Approvals → Sign-ups. */
const express = require('express');
const { all, get, run, tx, getSettings } = require('./db');
const C = require('./core');
const T = require('./time');
const A = require('./auth');
const { h, int, str, reqd } = require('./helpers');

const r = express.Router();
const { fail } = C;

r.get('/signup/options', h(() => {
  const s = getSettings();
  return { enabled: !!s.allow_signup, company_name: s.company_name, branches: s.allow_signup ? all('SELECT id, name, timezone FROM branches WHERE active = 1 ORDER BY id') : [] };
}));

const attempts = new Map();
r.post('/signup', h(req => tx(() => {
  if (!getSettings().allow_signup) fail(403, 'SIGNUP_DISABLED');
  const a = attempts.get(req.ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 60 * 60000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) fail(429, 'TOO_MANY_ATTEMPTS');
  a.n++; attempts.set(req.ip, a);
  const b = req.body || {};
  const name = reqd(str(b.name, 120), 'name');
  const email = reqd(str(b.email, 200), 'email').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, 'BAD_EMAIL');
  const password = String(b.password || '');
  if (password.length < 8) fail(400, 'PASSWORD_SHORT');
  const branch = get('SELECT id, name FROM branches WHERE id = ? AND active = 1', int(b.branch_id));
  if (!branch) fail(400, 'BAD_BRANCH');
  const phone = str(b.phone, 40);
  const now = T.nowIso();
  const existing = get('SELECT id, signup_status FROM users WHERE email = ?', email);
  let id;
  if (existing && existing.signup_status === 'rejected') {
    // a rejected applicant may apply again
    id = existing.id;
    run(`UPDATE users SET name=?, phone=?, password_hash=?, role='employee', branch_id=?, active=0, signup_status='pending', updated_at=? WHERE id = ?`,
      name, phone, A.hashPassword(password), branch.id, now, id);
  } else if (existing) {
    fail(409, existing.signup_status === 'pending' ? 'SIGNUP_PENDING' : 'EMAIL_TAKEN');
  } else {
    id = Number(run(`INSERT INTO users (name, email, phone, password_hash, role, branch_id, active, signup_status, created_at, updated_at)
      VALUES (?,?,?,?, 'employee', ?, 0, 'pending', ?, ?)`, name, email, phone, A.hashPassword(password), branch.id, now, now).lastInsertRowid);
  }
  C.audit(null, 'signup', 'user', id, null, { name, email, phone, branch_id: branch.id });
  C.notify(C.approversForBranch(branch.id), {
    type: 'signup', th: `มีผู้สมัครใหม่: ${name}`, en: `New sign-up: ${name}`,
    body_th: `${email} · สาขา ${branch.name} รออนุมัติ`, body_en: `${email} · ${branch.name} branch, waiting for approval`, link: '#/approvals?tab=signup',
  });
  return { ok: true, status: 'pending' };
})));

/* ---------- approval (admin, or manager of the applicant's branch) ---------- */
r.get('/signups', h(req => {
  if (!req.user) fail(401, 'UNAUTHENTICATED');
  C.requireManager(req.user);
  const ids = C.managedBranchIds(req.user);
  if (!ids.length) return [];
  const statuses = req.query.all === '1' ? "('pending','rejected')" : "('pending')";
  return all(`SELECT id, name, email, phone, branch_id, signup_status, created_at FROM users
    WHERE signup_status IN ${statuses} AND branch_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at DESC`, ...ids);
}));

function pendingFor(req) {
  if (!req.user) fail(401, 'UNAUTHENTICATED');
  C.requireManager(req.user);
  const u = get('SELECT * FROM users WHERE id = ?', int(req.params.id));
  if (!u) fail(404, 'NOT_FOUND');
  if (!C.canManageBranch(req.user, u.branch_id)) fail(403, 'FORBIDDEN');
  if (u.signup_status !== 'pending') fail(409, 'ALREADY_DECIDED');
  return u;
}
r.post('/signups/:id/approve', h(req => tx(() => {
  const u = pendingFor(req);
  const b = req.body || {};
  const branchId = int(b.branch_id) || u.branch_id;
  if (!C.canManageBranch(req.user, branchId)) fail(403, 'FORBIDDEN');
  const positionId = int(b.position_id);
  if (positionId && !get('SELECT 1 FROM positions WHERE id = ? AND active = 1', positionId)) fail(400, 'BAD_VALUE', { field: 'position' });
  const code = str(b.employee_code, 40);
  run(`UPDATE users SET active = 1, signup_status = NULL, role = 'employee', branch_id = ?, position_id = ?, employee_code = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
    branchId, positionId, code, req.user.id, T.nowIso(), u.id);
  if (positionId) run('INSERT OR IGNORE INTO user_positions VALUES (?,?)', u.id, positionId);
  C.audit(req.user.id, 'approve_signup', 'user', u.id, { signup_status: 'pending', active: 0 }, { active: 1, branch_id: branchId, position_id: positionId, employee_code: code });
  C.notify(u.id, { type: 'signup_approved', th: 'บัญชีของคุณได้รับอนุมัติแล้ว', en: 'Your account has been approved', link: '#/' });
  return { ok: true };
})));
r.post('/signups/:id/reject', h(req => tx(() => {
  const u = pendingFor(req);
  const note = str((req.body || {}).note, 500);
  run(`UPDATE users SET signup_status = 'rejected', active = 0, updated_by = ?, updated_at = ? WHERE id = ?`, req.user.id, T.nowIso(), u.id);
  C.audit(req.user.id, 'reject_signup', 'user', u.id, { signup_status: 'pending' }, { signup_status: 'rejected' }, note);
  return { ok: true };
})));

module.exports = r;
