/* Core: state, i18n, API, formatting, UI primitives, router */
'use strict';
const S = { boot: null, lang: 'th', timers: [], route: null };
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

function t(key, p = {}) {
  const d = I18N[S.lang] || I18N.th;
  let s = d[key] ?? I18N.th[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (p[k] !== undefined ? p[k] : `{${k}}`));
}
const nameOf = o => (o ? (S.lang === 'en' ? (o.name_en || o.name_th || o.name) : (o.name_th || o.name_en || o.name)) : '');

/* ---------- API ---------- */
async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch('/api' + path, { method, credentials: 'same-origin', headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) { throw { code: 'NETWORK', params: {} }; }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = { status: res.status, code: (data && data.error) || 'SERVER_ERROR', params: (data && data.params) || {} };
    if (res.status === 401 && path !== '/login') { S.boot = null; location.hash = '#/login'; }
    throw err;
  }
  return data;
}
function errText(e) {
  if (!e) return '';
  const p = { ...(e.params || {}) };
  if (p.field) p.field = t(p.field) !== p.field ? t(p.field) : p.field;
  return t('err.' + e.code, p);
}
function errHtml(e) {
  const list = [...((e.params && e.params.errors) || [])];
  const warns = (e.params && e.params.warnings) || [];
  let h = `<div>${esc(errText(e))}</div>`;
  if (list.length) h += `<ul>${list.map(x => `<li>${esc(errText(x))}</li>`).join('')}</ul>`;
  if (warns.length) h += `<div class="small" style="margin-top:6px">${esc(t('warnings'))}:</div><ul>${warns.map(x => `<li>${esc(errText(x))}</li>`).join('')}</ul>`;
  return h;
}

/* ---------- formatting ---------- */
const locale = () => (S.lang === 'en' ? 'en-GB' : 'th-TH');
const myTz = () => { const b = S.boot && S.boot.branches.find(x => x.id === S.boot.me.branch_id); return (b && b.timezone) || 'Asia/Bangkok'; };
const branchById = id => S.boot.branches.find(b => b.id === id);
const tzOfBranch = id => (branchById(id) || {}).timezone || myTz();
function fmtTime(iso, tz) { if (!iso) return '—'; return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz || myTz() }).format(new Date(iso)); }
function fmtDate(date, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  if (!date) return '—';
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(locale(), { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
function fmtDateTime(iso, tz) { if (!iso) return '—'; return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz || myTz() }).format(new Date(iso)); }
function fmtDur(min) { min = Math.max(0, Math.round(min || 0)); const h = Math.floor(min / 60), m = min % 60; return S.lang === 'en' ? `${h}h ${String(m).padStart(2, '0')}m` : `${h} ชม. ${m} น.`; }
const fmtHours = min => (Math.round((min / 60) * 10) / 10).toLocaleString(locale());
function zonedDate(iso, tz) { const p = {}; for (const x of new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso))) p[x.type] = x.value; return `${p.year}-${p.month}-${p.day}`; }
const todayStr = tz => zonedDate(new Date().toISOString(), tz || myTz());
function addDays(date, n) { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function weekdayOf(date) { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
const startOfWeek = date => addDays(date, -((weekdayOf(date) + 6) % 7));
const monthStart = date => date.slice(0, 8) + '01';
function monthEnd(date) { const [y, m] = date.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }
const shiftTimes = s => `${s.start_local}–${s.end_local}${s.end_local <= s.start_local ? ' 🌙' : ''}`;
const shiftLine = s => `${fmtDate(s.local_date)} · ${shiftTimes(s)}`;
const tzNote = tz => (tz && tz !== myTz() ? ` <span class="badge">${esc(tz)}</span>` : '');
const STATUS_CLS = { draft: '', pending: 'warn', info_requested: 'violet', approved: 'ok', rejected: 'bad', cancelled: '', cancel_requested: 'warn', pending_peer: 'info', peer_declined: 'bad', pending_manager: 'warn', expired: '', published: 'ok' };
const statusBadge = s => `<span class="badge ${STATUS_CLS[s] || ''}">${esc(t('s_' + s))}</span>`;
const userName = id => { const u = S.boot.users.find(x => x.id === id); return u ? u.name : `#${id}`; };
const posById = id => S.boot.positions.find(p => p.id === id);
const leaveTypeById = id => S.boot.leave_types.find(x => x.id === id);
const isMgr = () => S.boot && ['admin', 'manager'].includes(S.boot.me.role);
const isAdmin = () => S.boot && S.boot.me.role === 'admin';

/* ---------- UI primitives ---------- */
function toast(msg, kind = 'info', ms = 3500) {
  const box = $('#toast'); const el = document.createElement('div');
  el.className = `t ${kind}`; el.setAttribute('role', kind === 'bad' ? 'alert' : 'status'); el.textContent = msg;
  box.appendChild(el); setTimeout(() => el.remove(), ms);
}
function modal({ title, html, actions = [], onMount, wide }) {
  return new Promise(resolve => {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" ${wide ? 'style="max-width:760px"' : ''}><div class="mh"><h2>${esc(title)}</h2><button class="icon-btn" data-x aria-label="${esc(t('close'))}">✕</button></div>
      <div class="mb">${html}</div><div class="actions">${actions.map((a, i) => `<button class="btn ${a.cls || ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div></div>`;
    document.body.appendChild(bg);
    const close = v => { bg.remove(); resolve(v); };
    const ctx = { el: $('.modal', bg), close, setError(h) { let a = $('.merr', ctx.el); if (!a) { a = document.createElement('div'); a.className = 'alert bad merr'; $('.mb', ctx.el).prepend(a); } a.innerHTML = h; a.scrollIntoView({ block: 'nearest' }); } };
    $('[data-x]', bg).onclick = () => close(null);
    bg.addEventListener('click', e => { if (e.target === bg) close(null); });
    $$('[data-i]', bg).forEach(b => b.onclick = async () => {
      const a = actions[+b.dataset.i];
      if (!a.onClick) return close(a.value ?? true);
      b.disabled = true; const old = b.innerHTML; b.innerHTML = '<span class="spinner"></span>';
      try { const r = await a.onClick(ctx); if (r !== false) close(r ?? a.value ?? true); }
      catch (e) { ctx.setError(errHtml(e)); }
      finally { if (document.body.contains(b)) { b.disabled = false; b.innerHTML = old; } }
    });
    if (onMount) onMount(ctx);
    const f = $('input,select,textarea', ctx.el); if (f && window.innerWidth > 640) f.focus();
  });
}
const confirmBox = (msg, { danger } = {}) => modal({ title: t('confirm'), html: `<p>${esc(msg)}</p>`, actions: [{ label: t('cancel'), value: false }, { label: t('confirm'), cls: danger ? 'bad' : 'primary', value: true }] });
function promptBox(title, label, { required = true, value = '', multiline = true } = {}) {
  return modal({
    title, html: `<label class="f"><span>${esc(label)}</span>${multiline ? `<textarea id="pv">${esc(value)}</textarea>` : `<input type="text" id="pv" value="${esc(value)}">`}</label>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('confirm'), cls: 'primary', onClick: ctx => { const v = $('#pv', ctx.el).value.trim(); if (required && !v) { ctx.setError(esc(t('err.FIELD_REQUIRED', { field: label }))); return false; } return v || ''; } }],
  });
}
async function act(btn, fn, okMsg) {
  if (btn) { btn.disabled = true; btn.dataset.old = btn.innerHTML; btn.innerHTML = '<span class="spinner"></span>'; }
  try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; }
  catch (e) { toast(errText(e), 'bad', 5000); throw e; }
  finally { if (btn && document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = btn.dataset.old; } }
}
const quiet = p => p.catch(() => null);
const loading = () => `<div class="empty"><span class="spinner dark"></span> ${esc(t('loading'))}</div>`;
function fileToB64(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); }); }
const ALLOWED_FILES = ['application/pdf', 'image/jpeg', 'image/png'];
async function uploadFiles(leaveId, files) {
  for (const f of files) {
    if (f.size > 5 * 1024 * 1024) throw { code: 'FILE_TOO_LARGE' };
    if (f.type && !ALLOWED_FILES.includes(f.type)) throw { code: 'FILE_TYPE' };
    await api(`/leave/${leaveId}/attachments`, { method: 'POST', body: { filename: f.name, data: await fileToB64(f) } });
  }
}
function approverOptions(selected) {
  return `<option value="">${esc(t('any_approver'))}</option>` + S.boot.approvers.map(a => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.name)} · ${esc(t('role_' + a.role))}</option>`).join('');
}

/* ---------- router ---------- */
const ROUTES = [];
function route(pattern, view, opts = {}) { ROUTES.push({ re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), view, ...opts }); }
function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
const go = h => { if (location.hash === h) render(); else location.hash = h; };

async function render() {
  S.timers.forEach(clearInterval); S.timers = [];
  const { path, query } = parseHash();
  if (path === '/login') return renderLogin();
  if (path === '/signup') return renderSignup();
  if (!S.boot) {
    try { S.boot = await api('/bootstrap'); S.lang = S.boot.me.lang || 'th'; document.documentElement.lang = S.lang; }
    catch (e) { if (e.code === 'NETWORK') { document.body.innerHTML = `<div class="login card"><div class="alert bad">${esc(t('err.NETWORK'))}</div><button class="btn primary block" onclick="location.reload()">↻</button></div>`; return; } return go('#/login'); }
  }
  const target = path;
  if (!location.hash && isMgr()) return go('#/dashboard');
  const r = ROUTES.find(x => x.re.test(target)) || ROUTES[0];
  if (r.manager && !isMgr()) return go('#/');
  if (r.admin && !isAdmin()) return go('#/');
  S.route = { path: target, query, params: (target.match(r.re) || {}).groups || {} };
  shell(r.nav || target);
  const view = $('#view');
  view.innerHTML = loading();
  try { await r.view(view, S.route); if (S.boot.insecure_login && target !== '/me') view.insertAdjacentHTML('afterbegin', `<a class="alert bad" style="display:block" href="${isAdmin() ? '#/team' : '#/me'}">🔒 ${esc(t(isAdmin() ? 'insecure_admin' : 'insecure_login'))}</a>`); }
  catch (e) { console.error(e); view.innerHTML = `<div class="alert bad">${errHtml(e.code ? e : { code: 'SERVER_ERROR' })}</div>`; }
  window.scrollTo(0, 0);
}

function navItems() {
  if (isMgr()) return [
    ['#/dashboard', '📊', t('nav_dashboard'), '/dashboard'], ['#/schedule', '🗓️', t('nav_schedule'), '/schedule'],
    ['#/approvals', '✅', t('nav_approvals'), '/approvals', 'approvals'], ['#/?mine=1', '⏱️', t('nav_myclock'), '/'], ['#/more', '☰', t('nav_more'), '/more'],
  ];
  return [['#/', '🏠', t('nav_home'), '/'], ['#/schedule', '🗓️', t('nav_schedule'), '/schedule'], ['#/requests', '📝', t('nav_requests'), '/requests', 'incoming'], ['#/notifications', '🔔', t('nav_notifs'), '/notifications', 'unread'], ['#/me', '👤', t('nav_me'), '/me']];
}
function shell(active) {
  const b = S.boot;
  if (!$('#shell')) {
    document.body.innerHTML = `<div id="shell"><header class="topbar"><div class="brand" id="brand"></div>
      <button class="icon-btn" id="langBtn" aria-label="language"></button>
      <button class="icon-btn" id="bellBtn" aria-label="${esc(t('notifications'))}">🔔<span class="dot hidden" id="bellDot"></span></button></header>
      <main id="view"></main><nav class="bottomnav" id="nav"></nav></div><div id="toast" aria-live="polite"></div>`;
    $('#langBtn').onclick = async () => { S.lang = S.lang === 'th' ? 'en' : 'th'; document.documentElement.lang = S.lang; quiet(api('/me', { method: 'PUT', body: { lang: S.lang } })); S.boot.me.lang = S.lang; $('#nav').dataset.sig = ''; render(); };
    $('#bellBtn').onclick = () => go('#/notifications');
    refreshBadges();
    setInterval(refreshBadges, 60000);
  }
  $('#brand').innerHTML = `${esc(b.settings.company_name)}<small>${esc(b.me.name)} · ${esc(t('role_' + b.me.role))}</small>`;
  $('#langBtn').textContent = S.lang === 'th' ? 'EN' : 'ไทย';
  $('#nav').innerHTML = navItems().map(([href, ico, label, key, badge]) => `<a href="${href}" class="${active === key || (key !== '/' && active.startsWith(key)) ? 'active' : ''}">
    <span class="ico" aria-hidden="true">${ico}</span><span>${esc(label)}</span>${badge ? `<span class="dot hidden" data-badge="${badge}"></span>` : ''}</a>`).join('');
  paintBadges();
}
S.badges = { unread: 0, approvals: 0, incoming: 0 };
async function refreshBadges() {
  const r = await quiet(api('/badges'));
  if (r) { S.badges = r; paintBadges(); }
}
function paintBadges() {
  const dot = $('#bellDot'); if (dot) { dot.textContent = S.badges.unread; dot.classList.toggle('hidden', !S.badges.unread); }
  $$('[data-badge]').forEach(el => { const n = S.badges[el.dataset.badge] || 0; el.textContent = n; el.classList.toggle('hidden', !n); });
}

/* ---------- sign-up (new account waits for approval) ---------- */
async function renderSignup() {
  S.boot = null;
  const o = await quiet(api('/signup/options'));
  const langBtn = `<button class="btn sm" id="lg">${S.lang === 'th' ? 'EN' : 'ไทย'}</button>`;
  if (!o || !o.enabled) {
    document.body.innerHTML = `<div class="login"><div class="card"><div class="row between"><h1>📝 ${esc(t('signup_title'))}</h1>${langBtn}</div>
      <div class="alert warn" style="margin-top:16px">${esc(t(o ? 'err.SIGNUP_DISABLED' : 'err.NETWORK'))}</div><a class="btn block" href="#/login">${esc(t('have_account'))}</a></div></div><div id="toast"></div>`;
  } else {
    document.body.innerHTML = `<div class="login"><div class="card"><div class="row between"><h1>📝 ${esc(t('signup_title'))}</h1>${langBtn}</div>
      <div class="small muted" style="margin-top:4px">${esc(o.company_name)}</div>
      <form id="sf" style="margin-top:16px" novalidate><div id="serr"></div>
      <label class="f"><span>${esc(t('name'))}</span><input type="text" id="sn" autocomplete="name" maxlength="120" required></label>
      <label class="f"><span>${esc(t('email'))}</span><input type="email" id="se" autocomplete="email" required></label>
      <label class="f"><span>${esc(t('phone'))}</span><input type="tel" id="sp" autocomplete="tel" maxlength="40"></label>
      <label class="f"><span>${esc(t('signup_branch'))}</span><select id="sb">${o.branches.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>
      <label class="f"><span>${esc(t('password'))}</span><input type="password" id="spw" autocomplete="new-password" minlength="8" required><span class="tiny muted">${esc(t('err.PASSWORD_SHORT'))}</span></label>
      <label class="f"><span>${esc(t('confirm_password'))}</span><input type="password" id="spw2" autocomplete="new-password" required></label>
      <div class="alert info small">${esc(t('signup_note'))}</div>
      <button class="btn primary block" type="submit">${esc(t('signup_btn'))}</button></form>
      <a class="btn block" href="#/login" style="margin-top:10px">${esc(t('have_account'))}</a></div></div><div id="toast"></div>`;
    $('#sf').onsubmit = async e => {
      e.preventDefault();
      const body = { name: $('#sn').value.trim(), email: $('#se').value.trim(), phone: $('#sp').value.trim(), branch_id: +$('#sb').value, password: $('#spw').value };
      const showErr = err => { $('#serr').innerHTML = `<div class="alert bad">${esc(errText(err))}</div>`; $('#serr').scrollIntoView({ block: 'nearest' }); };
      if (!body.name) return showErr({ code: 'FIELD_REQUIRED', params: { field: 'name' } });
      if (!body.email) return showErr({ code: 'FIELD_REQUIRED', params: { field: 'email' } });
      if (body.password.length < 8) return showErr({ code: 'PASSWORD_SHORT' });
      if (body.password !== $('#spw2').value) return showErr({ code: 'PASSWORD_MISMATCH' });
      try {
        await act($('button[type=submit]', e.target), () => api('/signup', { method: 'POST', body }));
        $('.login .card').innerHTML = `<h1>✅ ${esc(t('signup_done_title'))}</h1><p style="margin:12px 0">${esc(t('signup_done', { email: body.email }))}</p><a class="btn primary block" href="#/login">${esc(t('login'))}</a>`;
      } catch (err) { showErr(err); }
    };
  }
  $('#lg').onclick = () => { S.lang = S.lang === 'th' ? 'en' : 'th'; renderSignup(); };
}

/* ---------- login ---------- */
function renderLogin() {
  S.boot = null;
  const demo = [['admin@demo.com', 'role_admin'], ['manager@demo.com', 'role_manager'], ['ploy@demo.com', 'role_employee'], ['nat@demo.com', 'role_employee'], ['manager.syd@demo.com', 'role_manager'], ['jack@demo.com', 'role_employee']];
  document.body.innerHTML = `<div class="login"><div class="card"><div class="row between"><h1>⏱️ ${esc(t('app'))}</h1><button class="btn sm" id="lg">${S.lang === 'th' ? 'EN' : 'ไทย'}</button></div>
    <form id="lf" style="margin-top:16px"><div id="lerr"></div>
    <label class="f"><span>${esc(t('email'))}</span><input type="email" id="em" autocomplete="username" required></label>
    <label class="f"><span>${esc(t('password'))}</span><input type="password" id="pw" autocomplete="current-password" required></label>
    <button class="btn primary block" type="submit">${esc(t('login'))}</button></form>
    <div class="row between hidden" id="suw" style="margin-top:14px"><span class="small muted">${esc(t('no_account'))}</span><a class="btn" href="#/signup">📝 ${esc(t('signup'))}</a></div></div>
    <div class="card flat demo-accts hidden" id="demoCard"><div class="small muted" style="margin-bottom:8px">${esc(t('demo_accounts'))}</div><div class="grid">
    ${demo.map(([e, r]) => `<button class="btn block" data-e="${e}"><span style="flex:1;text-align:left">${esc(e)}</span><span class="badge">${esc(t(r))}</span></button>`).join('')}</div></div></div><div id="toast"></div>`;
  $('#lg').onclick = () => { S.lang = S.lang === 'th' ? 'en' : 'th'; renderLogin(); };
  quiet(api('/public-config')).then(c => { if (c && c.demo_logins && $('#demoCard')) $('#demoCard').classList.remove('hidden'); });
  quiet(api('/signup/options')).then(o => { if (o && o.enabled && $('#suw')) $('#suw').classList.remove('hidden'); });
  $$('[data-e]').forEach(b => b.onclick = () => { $('#em').value = b.dataset.e; $('#pw').value = 'demo1234'; $('#lf').requestSubmit(); });
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    try {
      await act(btn, () => api('/login', { method: 'POST', body: { email: $('#em').value, password: $('#pw').value } }));
      S.boot = await api('/bootstrap'); S.lang = S.boot.me.lang || S.lang; document.documentElement.lang = S.lang;
      document.body.innerHTML = ''; go(isMgr() ? '#/dashboard' : '#/');
    }
    catch (err) { $('#lerr').innerHTML = `<div class="alert bad">${esc(errText(err))}</div>`; }
  };
}

window.addEventListener('hashchange', render);
window.addEventListener('DOMContentLoaded', render);
