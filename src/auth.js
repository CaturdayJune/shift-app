'use strict';
const crypto = require('crypto');
const { get, run } = require('./db');
const { fail } = require('./core');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}
const SESSION_DAYS = 30;
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)', token, userId, now.toISOString(),
    new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString());
  return token;
}
function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function authMiddleware(req, res, next) {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) {
    const s = get('SELECT * FROM sessions WHERE token = ? AND expires_at > ?', token, new Date().toISOString());
    if (s) {
      const u = get('SELECT id, name, email, role, branch_id, position_id, lang, active, employee_code, phone FROM users WHERE id = ?', s.user_id);
      if (u && u.active) { req.user = u; req.sessionToken = token; }
    }
  }
  next();
}
function requireAuth(req, res, next) { if (!req.user) return next(Object.assign(new Error('UNAUTHENTICATED'), { status: 401, code: 'UNAUTHENTICATED' })); next(); }
function setSessionCookie(res, token, secure) {
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`);
}
function clearSessionCookie(res) { res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0'); }

module.exports = { hashPassword, verifyPassword, createSession, authMiddleware, requireAuth, setSessionCookie, clearSessionCookie, fail };
