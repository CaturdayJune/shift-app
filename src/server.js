'use strict';
process.removeAllListeners('warning');
const path = require('path');
const express = require('express');
const { get } = require('./db');
const A = require('./auth');
const { AppError } = require('./core');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  next();
});
app.use(express.json({ limit: '8mb' }));
app.get('/healthz', (req, res) => res.json({ ok: true }));
// what the login page may show: demo buttons only while demo accounts still exist
app.get('/api/public-config', (req, res) => res.json({
  demo_logins: !!get("SELECT 1 FROM users WHERE active = 1 AND email LIKE '%@demo.com' LIMIT 1"),
  demo_reset: process.env.ALLOW_DEMO_RESET !== '0',
}));
app.use(A.authMiddleware);
// simple CSRF guard: state-changing API calls must be JSON (forms cannot send this cross-site without CORS)
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'DELETE'].includes(req.method) && !req.is('application/json')) return res.status(415).json({ error: 'JSON_REQUIRED' });
  next();
});
app.use('/api', require('./routes-signup')); // public sign-up must come before routes that require login
app.use('/api', require('./routes-me'));
app.use('/api', require('./routes-schedule'));
app.use('/api', require('./routes-leave'));
app.use('/api', require('./routes-admin'));
app.use('/api', require('./routes-data'));
app.get('/api/me', (req, res) => res.json(req.user || null));
app.use('/api', (req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err instanceof AppError ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.code || (status >= 500 ? 'SERVER_ERROR' : 'BAD_REQUEST'), params: err.params || {} });
});

if (!get('SELECT 1 FROM users LIMIT 1') && process.env.SEED_DEMO !== '0') {
  require('./seed').seed({ reset: false });
  console.log('Seeded demo data');
}
require('./jobs').start();

const PORT = Number(process.env.PORT) || 3000;
if (require.main === module) app.listen(PORT, () => console.log(`Shift app running on http://localhost:${PORT}`));
module.exports = app;
