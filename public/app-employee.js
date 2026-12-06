/* Employee-facing views */
'use strict';

/* ================= HOME ================= */
route('/', async (view) => {
  const d = await api('/home');
  const tz = d.timezone;
  const cur = d.open_entry;
  const shift = (cur && cur.shift) || d.today_shifts.find(s => s.end_utc > new Date().toISOString()) || d.today_shifts[0];
  const shiftHtml = shift
    ? `<div class="shift">🕘 <b>${esc(shiftTimes(shift))}</b>${tzNote(shift.timezone)}<br>📍 ${esc(shift.branch_name)} · ${esc(shift.position_name || '')}</div>`
    : `<div class="shift">${esc(t('no_shift_today'))}</div>`;
  const pend = shift && shift.pending_swap ? `<div class="tiny" style="margin-top:6px">⏳ ${esc(t('swap_pending_badge'))}</div>` : '';
  let buttons = '';
  if (d.status === 'working') buttons = `<button class="clock-btn out" data-clock="out">${esc(t('clock_out'))}<small>${esc(t('since'))} ${fmtTime(cur.clock_in_utc, tz)}</small></button>
      <button class="btn block" style="margin-top:10px" data-clock="break/start">☕ ${esc(t('break_start'))}</button>`;
  else if (d.status === 'on_break') buttons = `<button class="clock-btn" style="background:linear-gradient(135deg,#f08c00,#b35c00)" data-clock="break/end">${esc(t('break_end'))}</button>
      <button class="btn block" style="margin-top:10px" data-clock="out">${esc(t('clock_out'))}</button>`;
  else buttons = `<button class="clock-btn in" data-clock="in">${esc(t('clock_in'))}<small>${shift && shift.end_utc > new Date().toISOString() ? esc(shiftTimes(shift)) : esc(t('off_schedule'))}</small></button>`;
  const balances = d.balances ? `<div class="card"><div class="card-h"><h2>${esc(t('leave_balance'))}</h2></div><ul class="list">${d.balances.map(b => `<li class="row between"><span><span class="badge" style="background:${esc(b.color)}22;color:${esc(b.color)}">●</span> ${esc(nameOf(b))}</span>
      <span>${b.remaining == null ? `<span class="muted small">${esc(t('unlimited'))}</span>` : `<b>${b.remaining}</b> <span class="muted small">/ ${b.quota} ${esc(t('days'))}</span>`}${b.pending ? ` <span class="badge warn">${esc(t('pending_short'))} ${b.pending}</span>` : ''}</span></li>`).join('')}</ul></div>` : '';
  view.innerHTML = `
    ${d.incoming_swaps ? `<a class="alert info" style="display:block" href="#/requests?tab=swap">🔁 ${esc(t('incoming_swap', { n: d.incoming_swaps }))} → ${esc(t('view'))}</a>` : ''}
    <div class="status-hero ${d.status}"><div class="label">${esc(t('current_status'))} · ${esc(fmtDate(d.today, { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
      <div class="state">${esc(t('st_' + d.status))}</div>${shiftHtml}${pend}
      ${cur ? `<div class="small" style="margin-top:6px">${esc(t('worked_today'))}: <b id="liveWorked">${fmtDur(cur.stats.worked_min)}</b></div>` : ''}</div>
    <div class="card" style="margin-top:14px"><div id="clockMsg" aria-live="assertive"></div>${buttons}</div>
    <div class="quick" style="margin-bottom:14px">
      <a href="#/leave/new">${'<span class="ico">🌴</span>'}${esc(t('q_leave'))}</a>
      <a href="#/emergency" class="emergency"><span class="ico">🚨</span>${esc(t('q_emergency'))}</a>
      <a href="#/swap/new"><span class="ico">🔁</span>${esc(t('q_swap'))}</a>
      <a href="#/correction/new"><span class="ico">🕒</span>${esc(t('q_correction'))}</a>
    </div>
    <div class="grid two">
      <div class="card"><h2>${esc(t('week_hours'))}</h2><div class="big" style="margin-top:6px">${fmtDur(d.week.worked_min)}</div><div class="muted small">${esc(t('of_scheduled', { h: fmtDur(d.week.scheduled_min) }))}</div></div>
      ${balances}
    </div>
    <div class="card"><div class="card-h"><h2>${esc(t('upcoming'))}</h2><a href="#/schedule" class="small">${esc(t('my_schedule'))} →</a></div>
      ${d.upcoming.length ? d.upcoming.map(s => `<div class="shift-card" style="border-left-color:${esc(s.position_color || '#3b5bdb')}"><div class="row between"><span class="t">${esc(fmtDate(s.local_date))}</span><span>${esc(shiftTimes(s))}</span></div>
        <div class="muted small">📍 ${esc(s.branch_name)} · ${esc(s.position_name || '')}${tzNote(s.timezone)}</div>${s.pending_swap ? `<div class="tiny badge info" style="margin-top:4px">⏳ ${esc(t('swap_pending_badge'))}</div>` : ''}</div>`).join('') : `<div class="empty">${esc(t('no_upcoming'))}</div>`}</div>
    <div class="card"><div class="card-h"><h2>${esc(t('latest_requests'))}</h2><a href="#/requests" class="small">${esc(t('my_requests'))} →</a></div>
      ${d.latest.length ? `<ul class="list">${d.latest.map(x => latestRow(x)).join('')}</ul>` : `<div class="empty">${esc(t('no_requests'))}</div>`}</div>`;
  $$('[data-clock]', view).forEach(b => b.onclick = () => doClock(b.dataset.clock, b));
  if (cur && !cur.stats.open_break) {
    const base = cur.stats.worked_min, t0 = Date.now();
    S.timers.push(setInterval(() => { const el = $('#liveWorked'); if (el) el.textContent = fmtDur(base + (Date.now() - t0) / 60000); }, 30000));
  }
});
function latestRow(x) {
  if (x.kind === 'leave') return `<li class="row between clickable" onclick="go('#/leave/${x.id}')"><span>${x.is_emergency ? '🚨 ' : '🌴 '}${esc(S.lang === 'en' ? x.name_en : x.name_th)} <span class="muted small">${esc(fmtDate(x.start_date))}</span></span>${statusBadge(x.status)}</li>`;
  if (x.kind === 'swap') return `<li class="row between clickable" onclick="go('#/requests?tab=swap')"><span>🔁 ${esc(t(x.swap_kind === 'cover' ? 'kind_cover' : 'kind_swap'))}</span>${statusBadge(x.status)}</li>`;
  return `<li class="row between clickable" onclick="go('#/requests?tab=time')"><span>🕒 ${esc(t('correction_form'))} <span class="muted small">${esc(fmtDate(x.work_date))}</span></span>${statusBadge(x.status)}</li>`;
}

function getLocation() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve({}), { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  });
}
async function doClock(kind, btn, extra = {}) {
  const msg = $('#clockMsg');
  msg.innerHTML = '';
  let body = { ...extra };
  if (S.boot.settings.geo_mode !== 'off' && (kind === 'in' || kind === 'out')) {
    if (store.get('geoConsent') !== 'yes') {
      const ok = await modal({ title: t('geo_title'), html: `<p>${esc(t('geo_msg'))}</p>`, actions: [{ label: t('not_allow'), value: false }, { label: t('allow'), cls: 'primary', value: true }] });
      if (ok) store.set('geoConsent', 'yes');
    }
    if (store.get('geoConsent') === 'yes') body = { ...body, ...(await getLocation()) };
  }
  const all = $$('[data-clock]'); all.forEach(b => b.disabled = true);
  const old = btn.innerHTML; btn.innerHTML = '<span class="spinner"></span>';
  try {
    const r = await api(`/clock/${kind}`, { method: 'POST', body });
    if (!r || !r.ok || !r.entry) throw { code: 'SERVER_ERROR' };
    const e = r.entry; const tz = myTz();
    const brk = e.breaks && e.breaks[e.breaks.length - 1];
    const text = kind === 'in' ? t('clocked_in_ok', { time: fmtTime(e.clock_in_utc, tz) }) : kind === 'out' ? t('clocked_out_ok', { time: fmtTime(e.clock_out_utc, tz) })
      : kind === 'break/start' ? t('break_started', { time: fmtTime(brk && brk.start_utc, tz) }) : t('break_ended', { time: fmtTime(brk && brk.end_utc, tz) });
    toast('✓ ' + text, 'ok', 5000);
    await render();
    const m2 = $('#clockMsg'); if (m2) m2.innerHTML = `<div class="alert ok">✓ ${esc(text)}</div>`;
  } catch (err) {
    all.forEach(b => b.disabled = false); btn.innerHTML = old;
    if (err.code === 'OFF_SCHEDULE_REASON_REQUIRED') {
      const reason = await modal({ title: t('off_schedule_title'), html: `<p>${esc(t('off_schedule_msg'))}</p><label class="f"><span>${esc(t('reason'))}</span><textarea id="osr"></textarea></label>`,
        actions: [{ label: t('cancel'), value: null }, { label: t('clock_in'), cls: 'ok', onClick: ctx => { const v = $('#osr', ctx.el).value.trim(); if (!v) { ctx.setError(esc(t('err.OFF_SCHEDULE_REASON_REQUIRED'))); return false; } return v; } }] });
      if (reason) return doClock(kind, btn, { ...extra, reason });
      return;
    }
    msg.innerHTML = `<div class="alert bad" role="alert"><b>✕ ${esc(err.code === 'NETWORK' ? t('clock_failed_net') : t('clock_failed'))}</b><div>${esc(errText(err))}</div></div>`;
  }
}

/* ================= SCHEDULE (employee view) ================= */
async function employeeSchedule(view, { query }) {
  const mode = query.view === 'team' ? 'team' : 'mine';
  const sel = query.date || todayStr();
  const ms = monthStart(sel), me = monthEnd(sel);
  const from = startOfWeek(ms), to = addDays(startOfWeek(me), 6);
  const head = `<div class="seg" style="margin-bottom:12px">
      <button class="${mode === 'mine' ? 'on' : ''}" onclick="go('#/schedule?mine=1&date=${sel}')">${esc(t('my_schedule'))}</button>
      <button class="${mode === 'team' ? 'on' : ''}" onclick="go('#/schedule?mine=1&view=team&date=${sel}')">${esc(t('team_schedule'))}</button></div>`;
  if (mode === 'team') {
    const ws = startOfWeek(sel);
    const { shifts } = await api(`/shifts?colleagues=1&from=${ws}&to=${addDays(ws, 6)}`);
    let html = '';
    for (let i = 0; i < 7; i++) {
      const d = addDays(ws, i); const list = shifts.filter(s => s.local_date === d);
      html += `<div class="card"><div class="card-h"><h3>${esc(fmtDate(d, { weekday: 'long', day: 'numeric', month: 'short' }))}</h3><span class="badge">${esc(t('people_n', { n: new Set(list.map(s => s.user_id)).size }))}</span></div>
        ${list.length ? `<ul class="list">${list.map(s => `<li class="row between"><span><b>${esc(s.user_name || t('open_shift'))}</b> <span class="muted small">${esc(s.position_name || '')}</span></span><span>${esc(shiftTimes(s))}</span></li>`).join('')}</ul>` : `<div class="muted small">—</div>`}</div>`;
    }
    view.innerHTML = `${head}<div class="alert info small">🔒 ${esc(t('privacy_note'))}</div>
      <div class="row between" style="margin-bottom:10px"><button class="btn sm" onclick="go('#/schedule?mine=1&view=team&date=${addDays(ws, -7)}')">‹ ${esc(t('prev'))}</button>
      <b>${esc(fmtDate(ws))} – ${esc(fmtDate(addDays(ws, 6)))}</b><button class="btn sm" onclick="go('#/schedule?mine=1&view=team&date=${addDays(ws, 7)}')">${esc(t('next'))} ›</button></div>${html}`;
    return;
  }
  const { shifts, leaves } = await api(`/shifts?mine=1&from=${from}&to=${to}`);
  const meId = S.boot.me.id;
  const today = todayStr();
  let cal = [0, 1, 2, 3, 4, 5, 6].map(i => `<div class="dow">${esc(t('weekday_' + ((i + 1) % 7)))}</div>`).join('');
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const ss = shifts.filter(s => s.local_date === d);
    const lv = leaves.filter(l => l.start_date <= d && l.end_date >= d);
    cal += `<div class="d ${d.slice(0, 7) !== sel.slice(0, 7) ? 'other' : ''} ${d === today ? 'today' : ''} ${d === sel ? 'sel' : ''}" onclick="go('#/schedule?mine=1&date=${d}')">
      <span class="num">${+d.slice(8)}</span>${ss.map(s => `<span class="mini ${s.user_id !== meId ? 'leave' : ''}">${esc(s.start_local)}</span>`).join('')}${lv.map(l => `<span class="mini leave">${esc(S.lang === 'en' ? l.name_en : l.name_th)}</span>`).join('')}</div>`;
  }
  const dayShifts = shifts.filter(s => s.local_date === sel);
  const dayLeaves = leaves.filter(l => l.start_date <= sel && l.end_date >= sel);
  const now = new Date().toISOString();
  view.innerHTML = `${head}
    <div class="row between" style="margin-bottom:10px"><button class="btn sm" onclick="go('#/schedule?mine=1&date=${addDays(ms, -1).slice(0, 8)}01')">‹</button>
      <b>${esc(fmtDate(ms, { month: 'long', year: 'numeric' }))}</b><button class="btn sm" onclick="go('#/schedule?mine=1&date=${addDays(me, 1)}')">›</button></div>
    <div class="cal" style="margin-bottom:14px">${cal}</div>
    <div class="card"><h2>${esc(fmtDate(sel, { weekday: 'long', day: 'numeric', month: 'long' }))}</h2><div style="margin-top:10px">
      ${dayLeaves.map(l => `<div class="alert warn small">🌴 ${esc(S.lang === 'en' ? l.name_en : l.name_th)} · ${statusBadge(l.status)}</div>`).join('')}
      ${dayShifts.length ? dayShifts.map(s => `<div class="shift-card" style="border-left-color:${esc(s.position_color || '#3b5bdb')}">
        <div class="row between"><span class="t">${esc(shiftTimes(s))}</span>${s.user_id === meId ? '' : `<span class="badge warn">${esc(t('needs_cover'))}</span>`}</div>
        <dl class="kv" style="margin-top:6px"><dt>${esc(t('branch'))}</dt><dd>${esc(s.branch_name)}${tzNote(s.timezone)}</dd><dt>${esc(t('position'))}</dt><dd>${esc(s.position_name || '—')}</dd>
        <dt>${esc(t('breaks'))}</dt><dd>${s.break_minutes} ${esc(t('m'))} ${s.break_paid ? `(${esc(t('paid'))})` : ''}</dd>${s.note ? `<dt>${esc(t('note'))}</dt><dd>${esc(s.note)}</dd>` : ''}</dl>
        ${s.pending_swap ? `<div class="badge info" style="margin-top:6px">⏳ ${esc(t('swap_pending_badge'))}</div>` : ''}
        <div class="row" style="margin-top:8px">${s.user_id === meId && s.start_utc > now && !s.pending_swap ? `<a class="btn sm" href="#/swap/new?shift=${s.id}">🔁 ${esc(t('q_swap'))}</a>` : ''}
        ${s.user_id === meId && s.start_utc <= now ? `<a class="btn sm" href="#/correction/new?shift=${s.id}&date=${s.local_date}">🕒 ${esc(t('q_correction'))}</a>` : ''}</div></div>`).join('') : `<div class="empty">—</div>`}</div></div>`;
}
route('/schedule', async (view, r) => (isMgr() && !r.query.mine ? managerSchedule(view, r) : employeeSchedule(view, r)));

/* ================= REQUESTS ================= */
route('/requests', async (view, { query }) => {
  const tab = query.tab || 'leave';
  const tabs = `<div class="tabs">${['leave', 'swap', 'time'].map(k => `<button class="${tab === k ? 'on' : ''}" onclick="go('#/requests?tab=${k}')">${esc(t('tab_' + k))}${k === 'swap' && S.badges.incoming ? `<span class="n">${S.badges.incoming}</span>` : ''}</button>`).join('')}</div>`;
  if (tab === 'leave') {
    const list = await api('/leave');
    view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('my_requests'))}</h1>${tabs}
      <div class="row" style="margin-bottom:12px"><a class="btn primary" href="#/leave/new">+ ${esc(t('q_leave'))}</a><a class="btn bad" href="#/emergency">🚨 ${esc(t('q_emergency'))}</a></div>
      <div class="card">${list.length ? `<ul class="list">${list.map(l => `<li class="clickable" onclick="go('#/leave/${l.id}')"><div class="row between"><b>${l.is_emergency ? '🚨 ' : ''}${esc(S.lang === 'en' ? l.name_en : l.name_th)}</b>${statusBadge(l.status)}</div>
        <div class="muted small">${esc(fmtDate(l.start_date))}${l.end_date !== l.start_date ? ' – ' + esc(fmtDate(l.end_date)) : ''} · ${l.days} ${esc(t('days'))}${l.attachment_count ? ` · 📎 ${l.attachment_count}` : ''}</div>
        ${l.status === 'info_requested' ? `<div class="alert warn small" style="margin:6px 0 0">${esc(t('info_requested_msg'))}: ${esc(l.info_request || '')}</div>` : ''}</li>`).join('')}</ul>` : `<div class="empty">${esc(t('no_requests'))}</div>`}</div>`;
    return;
  }
  if (tab === 'swap') {
    const list = await api('/swaps'); const me = S.boot.me.id;
    const card = sw => {
      const incoming = sw.target_user_id === me;
      const a = sw.requester_shift, b = sw.target_shift;
      return `<div class="card flat"><div class="row between"><b>${esc(t(sw.kind === 'cover' ? 'kind_cover' : 'kind_swap'))}</b>${statusBadge(sw.status)}</div>
        <div class="small" style="margin-top:6px">${incoming ? `${esc(t('requester'))}: <b>${esc(sw.requester_name)}</b>` : `${esc(t('colleague'))}: <b>${esc(sw.target_name)}</b>`}</div>
        <dl class="kv small" style="margin-top:6px">
          <dt>${esc(incoming ? t('you_get') : t('you_give'))}</dt><dd>${a ? esc(shiftLine(a)) + ' · ' + esc(a.position_name || '') : '—'}</dd>
          ${b ? `<dt>${esc(incoming ? t('you_give') : t('you_get'))}</dt><dd>${esc(shiftLine(b))} · ${esc(b.position_name || '')}</dd>` : ''}
          ${sw.reason ? `<dt>${esc(t('reason'))}</dt><dd>${esc(sw.reason)}</dd>` : ''}${sw.decision_note ? `<dt>${esc(t('note'))}</dt><dd>${esc(sw.decision_note)}</dd>` : ''}</dl>
        ${['pending_peer', 'pending_manager'].includes(sw.status) ? `<div class="tiny muted" style="margin-top:6px">${esc(t('current_owner'))}: ${esc(a ? a.user_name : '')}${b ? ' / ' + esc(b.user_name) : ''}</div>` : ''}
        ${sw.validation && sw.validation.length ? `<div class="alert bad small" style="margin-top:8px">${sw.validation.map(v => esc(errText(v))).join('<br>')}</div>` : ''}
        <div class="row" style="margin-top:10px">
          ${incoming && sw.status === 'pending_peer' ? `<button class="btn ok sm" data-acc="${sw.id}">${esc(t('accept'))}</button><button class="btn bad sm" data-dec="${sw.id}">${esc(t('decline'))}</button>` : ''}
          ${!incoming && ['pending_peer', 'pending_manager'].includes(sw.status) ? `<button class="btn sm" data-can="${sw.id}">${esc(t('cancel_request'))}</button>` : ''}</div></div>`;
    };
    const inc = list.filter(s => s.target_user_id === me), out = list.filter(s => s.requester_id === me);
    view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('my_requests'))}</h1>${tabs}
      <div class="row" style="margin-bottom:12px"><a class="btn primary" href="#/swap/new">+ ${esc(t('q_swap'))}</a></div>
      <div class="alert info small">${esc(t('swap_flow_note'))}</div>
      <h2 style="margin:12px 0 8px">${esc(t('incoming'))}</h2>${inc.length ? inc.map(card).join('') : `<div class="empty">—</div>`}
      <h2 style="margin:12px 0 8px">${esc(t('outgoing'))}</h2>${out.length ? out.map(card).join('') : `<div class="empty">—</div>`}`;
    $$('[data-acc]', view).forEach(b => b.onclick = async () => { await act(b, () => api(`/swaps/${b.dataset.acc}/accept`, { method: 'POST', body: {} }), t('done_ok')); refreshBadges(); render(); });
    $$('[data-dec]', view).forEach(b => b.onclick = async () => { const n = await promptBox(t('decline'), t('reason'), { required: false }); if (n === null) return; await act(b, () => api(`/swaps/${b.dataset.dec}/decline`, { method: 'POST', body: { note: n } }), t('done_ok')); refreshBadges(); render(); });
    $$('[data-can]', view).forEach(b => b.onclick = async () => { if (!(await confirmBox(t('cancel_request') + '?'))) return; await act(b, () => api(`/swaps/${b.dataset.can}/cancel`, { method: 'POST', body: {} }), t('done_ok')); render(); });
    return;
  }
  const list = await api('/corrections');
  view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('my_requests'))}</h1>${tabs}
    <div class="row" style="margin-bottom:12px"><a class="btn primary" href="#/correction/new">+ ${esc(t('q_correction'))}</a><a class="btn" href="#/history">${esc(t('time_history'))}</a></div>
    <div class="card">${list.length ? `<ul class="list">${list.map(c => correctionItem(c, false)).join('')}</ul>` : `<div class="empty">${esc(t('no_requests'))}</div>`}</div>`;
  $$('[data-ccan]', view).forEach(b => b.onclick = async () => { await act(b, () => api(`/corrections/${b.dataset.ccan}/cancel`, { method: 'POST', body: {} }), t('done_ok')); render(); });
});
function correctionItem(c, manage) {
  const tz = c.timezone || myTz();
  const old = c.old_values ? JSON.parse(c.old_values) : null, nv = JSON.parse(c.new_values || '{}');
  return `<li><div class="row between"><b>${manage ? esc(c.user_name) + ' · ' : ''}${esc(fmtDate(c.work_date))}</b>${statusBadge(c.status)}</div>
    ${c.shift ? `<div class="muted small">${esc(t('for_shift'))}: ${esc(shiftTimes(c.shift))} · ${esc(c.shift.branch_name)}</div>` : `<div class="muted small">${esc(t('no_shift_that_day'))}</div>`}
    <dl class="kv small" style="margin-top:6px"><dt>${esc(t('old_value'))}</dt><dd>${old ? `${fmtTime(old.clock_in_utc, tz)} – ${fmtTime(old.clock_out_utc, tz)}` : esc(t('none_recorded'))}</dd>
    <dt>${esc(t('new_value'))}</dt><dd><b>${fmtTime(nv.clock_in_utc, tz)} – ${fmtTime(nv.clock_out_utc, tz)}</b></dd><dt>${esc(t('reason'))}</dt><dd>${esc(c.reason)}</dd>
    ${c.decision_note ? `<dt>${esc(t('note'))}</dt><dd>${esc(c.decision_note)}</dd>` : ''}${c.decided_by_name ? `<dt>${esc(t('decided_by'))}</dt><dd>${esc(c.decided_by_name)} · ${fmtDateTime(c.decided_at, tz)}</dd>` : ''}</dl>
    <div class="row" style="margin-top:8px">${!manage && c.status === 'pending' ? `<button class="btn sm" data-ccan="${c.id}">${esc(t('cancel_request'))}</button>` : ''}
    ${manage && c.status === 'pending' ? `<button class="btn ok sm" data-capp="${c.id}">${esc(t('approve'))}</button><button class="btn bad sm" data-crej="${c.id}">${esc(t('reject'))}</button>` : ''}</div></li>`;
}

/* ================= LEAVE FORM ================= */
async function leaveForm(view, { params, query }) {
  const existing = params.id ? await api(`/leave/${params.id}`) : null;
  const L = existing || { unit: 'full', start_date: query.date || todayStr(), end_date: query.date || todayStr(), leave_type_id: S.boot.leave_types[0] && S.boot.leave_types[0].id, half: 'am' };
  const linked = new Set(existing ? existing.affected_shifts.map(s => s.id) : []);
  view.innerHTML = `<a href="#/requests" class="small">‹ ${esc(t('back'))}</a><h1 style="margin:8px 0 12px">${esc(t('leave_form'))}</h1>
    ${existing && existing.info_request ? `<div class="alert warn">${esc(t('info_requested_msg'))}: ${esc(existing.info_request)}</div>` : ''}
    <form class="card" id="lf"><div id="ferr"></div>
      <label class="f"><span>${esc(t('leave_type'))}</span><select id="lt">${S.boot.leave_types.map(x => `<option value="${x.id}" ${x.id === L.leave_type_id ? 'selected' : ''}>${esc(nameOf(x))}${x.requires_doc ? ' 📎' : ''}${x.paid ? '' : ' ($0)'}</option>`).join('')}</select></label>
      <div id="docHint"></div>
      <label class="f"><span>${esc(t('unit'))}</span><div class="seg" id="unit">${['full', 'half', 'hours'].map(u => `<button type="button" data-u="${u}" class="${L.unit === u ? 'on' : ''}">${esc(t('unit_' + u))}</button>`).join('')}</div></label>
      <div class="grid two"><label class="f"><span>${esc(t('start_date'))}</span><input type="date" id="sd" value="${L.start_date}"></label>
        <label class="f" id="edWrap"><span>${esc(t('end_date'))}</span><input type="date" id="ed" value="${L.end_date}"></label></div>
      <div id="halfWrap" class="f"><div class="seg">${['am', 'pm'].map(h => `<button type="button" data-h="${h}" class="${(L.half || 'am') === h ? 'on' : ''}">${esc(t('half_' + h))}</button>`).join('')}</div></div>
      <div class="grid two" id="hoursWrap"><label class="f"><span>${esc(t('start_time'))}</span><input type="time" id="st" value="${L.start_time || '09:00'}"></label><label class="f"><span>${esc(t('hours'))}</span><input type="number" id="hr" min="0.5" max="24" step="0.5" value="${L.hours || 2}"></label></div>
      <label class="f"><span>${esc(t('reason'))}</span><textarea id="rs">${esc(L.reason || '')}</textarea></label>
      <div class="f"><span class="small muted" style="font-weight:600">${esc(t('affected_shifts'))}</span><div id="shiftList">${loading()}</div></div>
      <label class="f"><span>${esc(t('attachments'))}</span><input type="file" id="files" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"><div class="tiny muted">${esc(t('attach_hint'))}</div>
        ${existing && existing.attachments.length ? `<div class="small" style="margin-top:6px">${existing.attachments.map(a => `📎 ${esc(a.filename)}`).join('<br>')}</div>` : ''}</label>
      <label class="f"><span>${esc(t('approver'))}</span><select id="ap">${approverOptions(L.approver_id)}</select></label>
      <div class="row"><button class="btn" type="button" id="saveDraft">${esc(t('save_draft'))}</button><button class="btn primary" type="submit" style="flex:1">${esc(existing && existing.status === 'info_requested' ? t('resubmit') : t('submit'))}</button></div>
    </form>`;
  let unit = L.unit, half = L.half || 'am';
  const sync = () => {
    $('#edWrap').classList.toggle('hidden', unit !== 'full'); $('#halfWrap').classList.toggle('hidden', unit !== 'half'); $('#hoursWrap').classList.toggle('hidden', unit !== 'hours');
    const lt = leaveTypeById(+$('#lt').value); $('#docHint').innerHTML = lt && lt.requires_doc ? `<div class="alert warn small">📎 ${esc(t('doc_required_type'))}</div>` : '';
  };
  const loadShifts = async () => {
    const sd = $('#sd').value, ed = unit === 'full' ? ($('#ed').value || sd) : sd;
    if (!sd || ed < sd) { $('#shiftList').innerHTML = ''; return; }
    const r = await quiet(api(`/shifts?mine=1&from=${sd}&to=${ed}`));
    const list = r ? r.shifts.filter(s => s.user_id === S.boot.me.id) : [];
    $('#shiftList').innerHTML = list.length ? list.map(s => `<label class="check"><input type="checkbox" name="sh" value="${s.id}" ${unit === 'full' || linked.has(s.id) ? 'checked' : ''} ${unit === 'full' ? 'disabled' : ''}> ${esc(shiftLine(s))} · ${esc(s.branch_name)}</label>`).join('')
      : `<div class="muted small">${esc(t('no_affected'))}</div>`;
  };
  $$('#unit button').forEach(b => b.onclick = () => { unit = b.dataset.u; $$('#unit button').forEach(x => x.classList.toggle('on', x === b)); sync(); loadShifts(); });
  $$('#halfWrap button').forEach(b => b.onclick = () => { half = b.dataset.h; $$('#halfWrap button').forEach(x => x.classList.toggle('on', x === b)); });
  $('#lt').onchange = sync; $('#sd').onchange = () => { if ($('#ed').value < $('#sd').value) $('#ed').value = $('#sd').value; loadShifts(); }; $('#ed').onchange = loadShifts;
  sync(); loadShifts();
  const save = async submit => {
    const body = { leave_type_id: +$('#lt').value, unit, start_date: $('#sd').value, end_date: unit === 'full' ? $('#ed').value : $('#sd').value, half, start_time: $('#st').value, hours: +$('#hr').value,
      reason: $('#rs').value, approver_id: $('#ap').value ? +$('#ap').value : null, shift_ids: $$('input[name=sh]:checked').map(x => +x.value) };
    let id = existing && existing.id;
    if (id) await api(`/leave/${id}`, { method: 'PUT', body });
    else id = (await api('/leave', { method: 'POST', body: { ...body, submit: false } })).id;
    const files = [...$('#files').files];
    try { await uploadFiles(id, files); }
    catch (e) { location.hash = `#/leave/${id}`; throw e; }
    if (submit) await api(`/leave/${id}/submit`, { method: 'POST', body: {} });
    return id;
  };
  $('#saveDraft').onclick = async e => { try { const id = await act(e.currentTarget, () => save(false), t('saved_draft')); go(`#/leave/${id}`); } catch (err) { $('#ferr').innerHTML = `<div class="alert bad">${errHtml(err)}</div>`; } };
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    try { const id = await act($('button[type=submit]', e.target), () => save(true), t('submitted_ok')); go(`#/leave/${id}`); }
    catch (err) { $('#ferr').innerHTML = `<div class="alert bad">${errHtml(err)}</div>`; $('#ferr').scrollIntoView(); }
  };
}
route('/leave/new', leaveForm);
route('/leave/:id/edit', leaveForm);

/* ================= EMERGENCY ================= */
route('/emergency', async (view) => {
  const today = todayStr();
  const { shifts } = await api(`/shifts?mine=1&from=${today}&to=${addDays(today, 1)}`);
  const now = new Date().toISOString();
  const mine = shifts.filter(s => s.user_id === S.boot.me.id && s.end_utc > now);
  const sick = S.boot.leave_types.find(x => /sick/i.test(x.name_en)) || S.boot.leave_types[0];
  view.innerHTML = `<a href="#/" class="small">‹ ${esc(t('back'))}</a><h1 style="margin:8px 0 12px;color:var(--bad)">🚨 ${esc(t('emergency_title'))}</h1>
    <div class="alert warn small">${esc(t('emergency_intro'))}</div>
    <form class="card" id="ef"><div id="ferr"></div>
      <div class="f"><span class="small muted" style="font-weight:600">${esc(t('affected_shifts'))}</span>
        ${mine.length ? mine.map((s, i) => `<label class="check"><input type="checkbox" name="sh" value="${s.id}" data-date="${s.local_date}" ${i === 0 ? 'checked' : ''}> <b>${esc(shiftLine(s))}</b> · ${esc(s.branch_name)}</label>`).join('') : `<div class="muted small">${esc(t('no_affected'))}</div>`}</div>
      <label class="f"><span>${esc(t('leave_type'))}</span><select id="lt">${S.boot.leave_types.map(x => `<option value="${x.id}" ${x.id === (sick && sick.id) ? 'selected' : ''}>${esc(nameOf(x))}</option>`).join('')}</select></label>
      <label class="f"><span>${esc(t('reason'))}</span><textarea id="rs" required></textarea></label>
      <label class="f"><span>${esc(t('expected_duration'))}</span><input type="text" id="du" list="durs"><datalist id="durs">${(S.lang === 'en' ? ['Today only', 'Half day', '1–2 days', 'Not sure yet'] : ['วันนี้วันเดียว', 'ครึ่งวัน', '1–2 วัน', 'ยังไม่แน่ใจ']).map(x => `<option value="${x}">`).join('')}</datalist></label>
      <label class="f"><span>${esc(t('attachments'))}</span><input type="file" id="files" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"><div class="tiny muted">${esc(t('attach_later', { n: S.boot.settings.emergency_doc_days }))}</div></label>
      <label class="f"><span>${esc(t('approver'))}</span><select id="ap">${approverOptions(null)}</select></label>
      <button class="btn bad block" type="submit">🚨 ${esc(t('submit'))}</button></form>`;
  $('#ef').onsubmit = async e => {
    e.preventDefault();
    const sel = $$('input[name=sh]:checked');
    const dates = sel.map(x => x.dataset.date).sort();
    const body = { is_emergency: true, leave_type_id: +$('#lt').value, unit: 'full', start_date: dates[0] || today, end_date: dates[dates.length - 1] || today,
      reason: $('#rs').value, expected_duration: $('#du').value, approver_id: $('#ap').value ? +$('#ap').value : null, shift_ids: sel.map(x => +x.value) };
    try {
      const r = await act($('button[type=submit]', e.target), () => api('/leave', { method: 'POST', body }));
      let upErr = null;
      try { await uploadFiles(r.id, [...$('#files').files]); } catch (x) { upErr = x; }
      view.innerHTML = `<div class="card" style="text-align:center"><div style="font-size:3rem">🚨</div><h1>${esc(t('emergency_sent'))}</h1>
        <p><span class="badge urgent">${esc(t('urgent'))}</span> ${statusBadge('pending')}</p>
        ${upErr ? `<div class="alert bad">${esc(errText(upErr))}</div>` : ''}
        <p class="muted small">${esc(t('attach_later', { n: S.boot.settings.emergency_doc_days }))}</p>
        <div class="row" style="justify-content:center"><a class="btn primary" href="#/leave/${r.id}">${esc(t('details'))}</a><a class="btn" href="#/">${esc(t('nav_home'))}</a></div></div>`;
    } catch (err) { $('#ferr').innerHTML = `<div class="alert bad">${errHtml(err)}</div>`; }
  };
});

/* ================= LEAVE DETAIL (employee + manager) ================= */
route('/leave/:id', async (view, { params }) => {
  const l = await api(`/leave/${params.id}`);
  const mine = l.user_id === S.boot.me.id;
  const canManage = !mine && isMgr();
  const tz = tzOfBranch(l.branch_id);
  const range = l.start_date === l.end_date ? fmtDate(l.start_date) : `${fmtDate(l.start_date)} – ${fmtDate(l.end_date)}`;
  const unitTxt = l.unit === 'half' ? `${t('unit_half')} (${t('half_' + (l.half || 'am'))})` : l.unit === 'hours' ? `${l.start_time || ''} · ${l.hours} ${t('h')}` : t('unit_full');
  const bal = l.balances;
  view.innerHTML = `<a href="${canManage ? '#/approvals?tab=leave' : '#/requests'}" class="small">‹ ${esc(t('back'))}</a>
    <div class="card" style="margin-top:8px"><div class="row between"><h1>${l.is_emergency ? '🚨 ' : ''}${esc(S.lang === 'en' ? l.name_en : l.name_th)}</h1><span class="row">${l.is_emergency ? `<span class="badge urgent">${esc(t('urgent'))}</span>` : ''}${statusBadge(l.status)}</span></div>
      ${l.is_emergency && l.status === 'pending' ? `<div class="alert warn" style="margin-top:10px">${esc(t('emergency_sent'))}</div>` : ''}
      ${l.status === 'info_requested' ? `<div class="alert warn" style="margin-top:10px">${esc(t('info_requested_msg'))}: <b>${esc(l.info_request)}</b></div>` : ''}
      <dl class="kv" style="margin-top:12px">
        <dt>${esc(t('employee'))}</dt><dd>${esc(l.user_name)}</dd><dt>${esc(t('date'))}</dt><dd>${esc(range)}</dd><dt>${esc(t('unit'))}</dt><dd>${esc(unitTxt)}</dd>
        <dt>${esc(t('amount'))}</dt><dd>${l.days} ${esc(t('days'))}</dd><dt>${esc(t('reason'))}</dt><dd>${esc(l.reason || '—')}</dd>
        ${l.expected_duration ? `<dt>${esc(t('expected_duration'))}</dt><dd>${esc(l.expected_duration)}</dd>` : ''}
        <dt>${esc(t('approver'))}</dt><dd>${esc(l.approver_name || t('any_approver'))}</dd>
        ${l.decided_by_name ? `<dt>${esc(t('decided_by'))}</dt><dd>${esc(l.decided_by_name)} · ${fmtDateTime(l.decided_at, tz)}</dd>` : ''}
        ${l.decision_note ? `<dt>${esc(t('note'))}</dt><dd>${esc(l.decision_note)}</dd>` : ''}${l.cancel_reason ? `<dt>${esc(t('cancel_reason'))}</dt><dd>${esc(l.cancel_reason)}</dd>` : ''}</dl></div>
    <div class="card"><h2>${esc(t('attachments'))}</h2><div style="margin-top:8px">${l.attachments.length ? l.attachments.map(a => `<div class="row between" style="padding:6px 0"><a href="/api/attachments/${a.id}" target="_blank" rel="noopener">📎 ${esc(a.filename)}</a><span class="row"><span class="muted tiny">${Math.ceil(a.size / 1024)} KB</span>${mine && ['draft', 'info_requested'].includes(l.status) ? `<button class="btn sm" data-rm="${a.id}">✕</button>` : ''}</span></div>`).join('') : `<div class="muted small">—</div>`}</div>
      ${mine && !['rejected', 'cancelled'].includes(l.status) ? `<label class="btn sm" style="margin-top:8px">📎 ${esc(t('attach_more'))}<input type="file" id="more" class="hidden" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"></label>` : ''}</div>
    <div class="card"><h2>${esc(t('impact'))}</h2><div style="margin-top:8px">
      ${l.affected_shifts.length ? l.affected_shifts.map(s => `<div class="row between small" style="padding:4px 0"><span>${esc(shiftLine(s))} · ${esc(s.branch_name)}</span>${s.needs_cover ? `<span class="badge bad">${esc(t('needs_cover'))}</span>` : ''}</div>`).join('') : `<div class="muted small">${esc(t('no_affected'))}</div>`}
      ${canManage && l.status === 'pending' && l.affected_shifts.length ? `<div class="alert info small" style="margin-top:8px">${esc(t('will_unassign'))}</div>` : ''}
      ${canManage && l.others_off && l.others_off.length ? `<div class="small" style="margin-top:8px">${esc(t('others_off'))}: <b>${esc(l.others_off.join(', '))}</b></div>` : ''}
      ${bal ? `<div class="small" style="margin-top:8px">${esc(t('leave_balance'))}: ${bal.quota == null ? esc(t('unlimited')) : `${esc(t('used'))} ${bal.used} / ${bal.quota} · ${esc(t('remaining'))} <b>${bal.remaining}</b>${canManage && l.status === 'pending' ? ` → ${esc(t('balance_after'))}: <b style="color:${bal.remaining - l.days < 0 ? 'var(--bad)' : 'inherit'}">${Math.round((bal.remaining - l.days) * 100) / 100}</b>` : ''}`}</div>` : ''}</div></div>
    <div class="card" id="actions"><div class="row">
      ${mine && l.status === 'draft' ? `<a class="btn" href="#/leave/${l.id}/edit">✏️ ${esc(t('edit'))}</a><button class="btn primary" data-a="submit">${esc(t('submit'))}</button>` : ''}
      ${mine && l.status === 'info_requested' ? `<a class="btn" href="#/leave/${l.id}/edit">✏️ ${esc(t('edit'))}</a><button class="btn primary" data-a="submit">${esc(t('resubmit'))}</button>` : ''}
      ${mine && ['draft', 'pending', 'info_requested'].includes(l.status) ? `<button class="btn" data-a="cancel">${esc(t('cancel_request'))}</button>` : ''}
      ${mine && l.status === 'approved' ? `<button class="btn" data-a="reqcancel">${esc(t('request_cancel_leave'))}</button>` : ''}
      ${canManage && l.status === 'pending' ? `<button class="btn ok" data-a="approve">${esc(t('approve'))}</button><button class="btn bad" data-a="reject">${esc(t('reject'))}</button><button class="btn" data-a="info">${esc(t('request_info'))}</button>` : ''}
      ${canManage && l.status === 'info_requested' ? `<button class="btn bad" data-a="reject">${esc(t('reject'))}</button>` : ''}
      ${canManage && l.status === 'cancel_requested' ? `<button class="btn ok" data-a="approve_cancel">${esc(t('approve_cancel'))}</button><button class="btn bad" data-a="reject_cancel">${esc(t('reject_cancel'))}</button>` : ''}
      <a class="btn" href="/api/leave/${l.id}/summary?lang=${S.lang}" target="_blank" rel="noopener">⬇️ ${esc(t('download_summary'))}</a></div></div>
    <div class="card"><h2>${esc(t('history'))}</h2><ul class="list small" style="margin-top:6px">${l.history.map(h => `<li class="row between"><span>${esc(h.actor_name || 'system')} · ${esc(h.action)}${h.note ? ' · ' + esc(h.note) : ''}</span><span class="muted">${fmtDateTime(h.created_at, tz)}</span></li>`).join('')}</ul></div>`;
  const post = (path, body) => api(`/leave/${l.id}/${path}`, { method: 'POST', body: body || {} });
  $$('[data-a]', view).forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    try {
      if (a === 'submit') await act(b, () => post('submit'), t('submitted_ok'));
      if (a === 'cancel') { if (!(await confirmBox(t('cancel_request') + '?'))) return; await act(b, () => post('cancel'), t('done_ok')); }
      if (a === 'reqcancel') { const r = await promptBox(t('request_cancel_leave'), t('cancel_reason')); if (r === null) return; await act(b, () => post('cancel', { reason: r }), t('done_ok')); }
      if (a === 'approve') { if (!(await confirmBox(`${t('approve')}: ${l.user_name} · ${range}?`))) return; await act(b, () => post('approve'), t('done_ok')); }
      if (a === 'reject') { const r = await promptBox(t('reject'), t('reject_reason')); if (r === null) return; await act(b, () => post('reject', { note: r }), t('done_ok')); }
      if (a === 'info') { const r = await promptBox(t('request_info'), t('info_what')); if (r === null) return; await act(b, () => post('request-info', { note: r }), t('done_ok')); }
      if (a === 'approve_cancel') await act(b, () => post('approve-cancel'), t('done_ok'));
      if (a === 'reject_cancel') { const r = await promptBox(t('reject_cancel'), t('reject_reason')); if (r === null) return; await act(b, () => post('reject-cancel', { note: r }), t('done_ok')); }
      refreshBadges(); render();
    } catch (_) { /* toast shown */ }
  });
  const more = $('#more');
  if (more) more.onchange = async () => { try { await act(null, () => uploadFiles(l.id, [...more.files]), t('done_ok')); } catch (_) { } render(); };
  $$('[data-rm]', view).forEach(b => b.onclick = async () => { await act(b, () => api(`/attachments/${b.dataset.rm}`, { method: 'DELETE', body: {} }), t('done_ok')); render(); });
}, { nav: '/requests' });

/* ================= SWAP FORM ================= */
route('/swap/new', async (view, { query }) => {
  const today = todayStr();
  const { shifts } = await api(`/shifts?mine=1&from=${today}&to=${addDays(today, 45)}`);
  const now = new Date().toISOString();
  const mine = shifts.filter(s => s.user_id === S.boot.me.id && s.start_utc > now && !s.pending_swap);
  const st = { shift: mine.find(s => s.id === +query.shift) || null, kind: 'swap', peer: null, theirs: null, options: null };
  const draw = async () => {
    const step = !st.shift ? 1 : !st.peer || (st.kind === 'swap' && !st.theirs) ? 2 : 3;
    let body = '';
    if (step === 1) {
      body = mine.length ? `<h2 style="margin-bottom:8px">${esc(t('choose_shift'))}</h2>${mine.map(s => `<button class="btn block" style="justify-content:space-between;margin-bottom:8px" data-s="${s.id}"><span>${esc(shiftLine(s))}</span><span class="muted small">${esc(s.position_name || '')}</span></button>`).join('')}`
        : `<div class="empty">${esc(t('no_shifts_to_swap'))}</div>`;
    } else {
      if (!st.options) st.options = await api(`/swap-options?shift_id=${st.shift.id}`);
      body = `<div class="alert info small">${esc(t('you_give'))}: <b>${esc(shiftLine(st.shift))}</b> · ${esc(st.shift.position_name || '')} <button class="btn sm" data-reset style="margin-left:6px">✎</button></div>
        <div class="seg" style="margin-bottom:12px">${['swap', 'cover'].map(k => `<button data-k="${k}" class="${st.kind === k ? 'on' : ''}">${esc(t('kind_' + k))}</button>`).join('')}</div>`;
      if (step === 2) {
        body += `<h2 style="margin-bottom:8px">${esc(st.kind === 'cover' ? t('choose_colleague') : t('their_shift'))}</h2>`;
        for (const c of st.options) {
          if (st.kind === 'cover') {
            body += `<button class="btn block" style="justify-content:space-between;margin-bottom:8px" data-p="${c.id}" ${c.can_cover ? '' : 'disabled'}><span>${esc(c.name)}</span>
              <span class="small ${c.can_cover ? '' : 'muted'}">${c.can_cover ? '✓ ' + esc(t('can_cover')) : esc(c.cover_issues.map(errText).join(', '))}</span></button>`;
          } else {
            const ok = c.shifts.filter(s => s.swap_ok);
            body += `<div class="card flat" style="padding:10px;margin-bottom:8px"><b>${esc(c.name)}</b>${ok.length ? ok.map(s => `<button class="btn block sm" style="justify-content:space-between;margin-top:6px" data-p="${c.id}" data-ts="${s.id}"><span>${esc(shiftLine(s))}</span><span class="muted tiny">${esc(s.position_name || '')}</span></button>`).join('') : `<div class="muted small">${esc(t('no_eligible'))}</div>`}</div>`;
          }
        }
      } else {
        const peer = st.options.find(c => c.id === st.peer); const theirs = st.theirs && peer.shifts.find(s => s.id === st.theirs);
        body += `<div class="card flat"><dl class="kv"><dt>${esc(t('colleague'))}</dt><dd>${esc(peer.name)}</dd><dt>${esc(t('you_give'))}</dt><dd>${esc(shiftLine(st.shift))}</dd>
          ${theirs ? `<dt>${esc(t('you_get'))}</dt><dd>${esc(shiftLine(theirs))}</dd>` : ''}</dl></div>
          <div id="ferr"></div><label class="f"><span>${esc(t('reason'))}</span><textarea id="rs"></textarea></label>
          <div class="alert info small">${esc(t('swap_flow_note'))}</div>
          <div class="row"><button class="btn" data-back>‹ ${esc(t('back'))}</button><button class="btn primary" style="flex:1" id="send">${esc(t('submit'))}</button></div>`;
      }
    }
    view.innerHTML = `<a href="#/requests?tab=swap" class="small">‹ ${esc(t('back'))}</a><h1 style="margin:8px 0 12px">${esc(t('swap_form'))}</h1>
      <div class="pill-steps">${['step_shift', 'step_peer', 'step_confirm'].map((k, i) => `<span class="${step === i + 1 ? 'on' : ''}">${esc(t(k))}</span>`).join('')}</div><div class="card">${body}</div>
      <div class="alert info small">🔒 ${esc(t('privacy_note'))}</div>`;
    $$('[data-s]', view).forEach(b => b.onclick = () => { st.shift = mine.find(s => s.id === +b.dataset.s); st.options = null; draw(); });
    $$('[data-k]', view).forEach(b => b.onclick = () => { st.kind = b.dataset.k; st.peer = null; st.theirs = null; draw(); });
    $$('[data-p]', view).forEach(b => b.onclick = () => { st.peer = +b.dataset.p; st.theirs = b.dataset.ts ? +b.dataset.ts : null; draw(); });
    const rs = $('[data-reset]', view); if (rs) rs.onclick = () => { st.shift = null; st.peer = null; st.theirs = null; draw(); };
    const bk = $('[data-back]', view); if (bk) bk.onclick = () => { st.peer = null; st.theirs = null; draw(); };
    const send = $('#send'); if (send) send.onclick = async () => {
      try {
        await act(send, () => api('/swaps', { method: 'POST', body: { kind: st.kind, requester_shift_id: st.shift.id, target_user_id: st.peer, target_shift_id: st.theirs, reason: $('#rs').value } }), t('swap_sent'));
        go('#/requests?tab=swap');
      } catch (e) { $('#ferr').innerHTML = `<div class="alert bad">${errHtml(e)}</div>`; }
    };
  };
  await draw();
}, { nav: '/requests' });

/* ================= CORRECTION FORM ================= */
route('/correction/new', async (view, { query }) => {
  const date0 = query.date || addDays(todayStr(), -1);
  view.innerHTML = `<a href="#/requests?tab=time" class="small">‹ ${esc(t('back'))}</a><h1 style="margin:8px 0 12px">${esc(t('correction_form'))}</h1>
    <div class="alert info small">${esc(t('correction_note'))}</div>
    <form class="card" id="cf"><div id="ferr"></div>
      <label class="f"><span>${esc(t('date'))}</span><input type="date" id="dt" value="${date0}" max="${todayStr()}"></label>
      <div id="ctx">${loading()}</div>
      <div class="grid two"><label class="f"><span>${esc(t('correct_in'))}</span><input type="time" id="ni"></label><label class="f"><span>${esc(t('correct_out'))}</span><input type="time" id="no"></label></div>
      <label class="f"><span>${esc(t('reason'))}</span><textarea id="rs" required></textarea></label>
      <label class="f"><span>${esc(t('approver'))}</span><select id="ap">${approverOptions(null)}</select></label>
      <button class="btn primary block" type="submit">${esc(t('submit'))}</button></form>`;
  let entries = [], shifts = [];
  const load = async () => {
    const d = $('#dt').value;
    const [sh, te] = await Promise.all([api(`/shifts?mine=1&from=${d}&to=${d}`), api(`/time-entries?from=${d}&to=${d}`)]);
    shifts = sh.shifts.filter(s => s.user_id === S.boot.me.id || s.original_user_id === S.boot.me.id); entries = te;
    const pre = +query.shift;
    $('#ctx').innerHTML = `<label class="f"><span>${esc(t('for_shift'))}</span><select id="shs"><option value="">${esc(t('no_shift_that_day'))}</option>${shifts.map(s => `<option value="${s.id}" ${s.id === pre || shifts.length === 1 ? 'selected' : ''}>${esc(shiftTimes(s))} · ${esc(s.branch_name)}</option>`).join('')}</select></label><div id="rec"></div>`;
    $('#shs').onchange = showRec; showRec();
  };
  const showRec = () => {
    const sid = +$('#shs').value || null;
    const e = entries.find(x => sid ? x.shift_id === sid : !x.shift_id);
    const s = shifts.find(x => x.id === sid);
    $('#rec').innerHTML = `<div class="small" style="margin-bottom:12px">${esc(t('recorded'))}: <b>${e ? `${fmtTime(e.clock_in_utc)} – ${fmtTime(e.clock_out_utc)}` : esc(t('none_recorded'))}</b></div>`;
    $('#ni').value = e ? fmtTime(e.clock_in_utc) : s ? s.start_local : ''; $('#no').value = e && e.clock_out_utc ? fmtTime(e.clock_out_utc) : s ? s.end_local : '';
    $('#cf').dataset.entry = e ? e.id : '';
  };
  $('#dt').onchange = load; await load();
  $('#cf').onsubmit = async ev => {
    ev.preventDefault();
    const body = { work_date: $('#dt').value, shift_id: +$('#shs').value || null, time_entry_id: +$('#cf').dataset.entry || null, new_in: $('#ni').value || null, new_out: $('#no').value || null, reason: $('#rs').value, approver_id: $('#ap').value ? +$('#ap').value : null };
    try { await act($('button[type=submit]', ev.target), () => api('/corrections', { method: 'POST', body }), t('submitted_ok')); go('#/requests?tab=time'); }
    catch (e) { $('#ferr').innerHTML = `<div class="alert bad">${errHtml(e)}</div>`; }
  };
}, { nav: '/requests' });

/* ================= NOTIFICATIONS ================= */
route('/notifications', async (view) => {
  const list = await api('/notifications');
  view.innerHTML = `<div class="row between" style="margin-bottom:12px"><h1>${esc(t('notifications'))}</h1><button class="btn sm" id="ra">${esc(t('mark_all_read'))}</button></div>
    <div class="card">${list.length ? `<ul class="list">${list.map(n => `<li class="clickable notif ${n.read_at ? '' : 'unread'} ${n.urgent ? 'urgent' : ''}" data-id="${n.id}" data-link="${esc(n.link || '')}">
      <div class="row between"><b>${n.urgent ? `<span class="badge urgent">${esc(t('urgent'))}</span> ` : ''}${esc(S.lang === 'en' ? n.title_en : n.title_th)}</b>${n.read_at ? '' : '<span class="badge primary">●</span>'}</div>
      ${(S.lang === 'en' ? n.body_en : n.body_th) ? `<div class="small">${esc(S.lang === 'en' ? n.body_en : n.body_th)}</div>` : ''}<div class="tiny muted">${fmtDateTime(n.created_at)}</div></li>`).join('')}</ul>` : `<div class="empty">${esc(t('no_notifs'))}</div>`}</div>`;
  $('#ra').onclick = async () => { await api('/notifications/read', { method: 'POST', body: { all: true } }); refreshBadges(); render(); };
  $$('[data-id]', view).forEach(li => li.onclick = async () => { await quiet(api('/notifications/read', { method: 'POST', body: { ids: [+li.dataset.id] } })); refreshBadges(); if (li.dataset.link) go(li.dataset.link); else render(); });
});

/* ================= ME / PROFILE ================= */
route('/me', async (view) => {
  const me = S.boot.me;
  const [av, bal] = await Promise.all([api('/availability'), S.boot.settings.leave_enabled ? api('/leave/balances') : Promise.resolve([])]);
  const rows = [1, 2, 3, 4, 5, 6, 0].map(wd => { const a = av.find(x => x.weekday === wd); return { wd, on: a ? !!a.available : true, s: a && a.start_time || '', e: a && a.end_time || '' }; });
  view.innerHTML = `<div class="card"><h1>${esc(me.name)}</h1><div class="muted">${esc(t('role_' + me.role))} · ${esc((branchById(me.branch_id) || {}).name || '')} · ${esc((posById(me.position_id) || {}).name || '')}</div>
      <div class="row" style="margin-top:12px"><div class="seg" style="flex:1">${['th', 'en'].map(l => `<button data-l="${l}" class="${S.lang === l ? 'on' : ''}">${l === 'th' ? 'ไทย' : 'English'}</button>`).join('')}</div></div></div>
    <div class="card"><div class="card-h"><h2>${esc(t('availability'))}</h2></div><div id="avf">${rows.map(r => `<div class="row" style="margin-bottom:8px" data-wd="${r.wd}">
      <label class="check" style="min-width:86px"><input type="checkbox" ${r.on ? 'checked' : ''} class="on"> ${esc(t('weekday_' + r.wd))}</label>
      <input type="time" class="s" value="${r.s}" style="flex:1;min-width:110px"><span>–</span><input type="time" class="e" value="${r.e}" style="flex:1;min-width:110px"></div>`).join('')}
      <div class="tiny muted">${esc(t('all_day'))}: ${esc(S.lang === 'en' ? 'leave times blank' : 'เว้นเวลาว่างไว้')}</div><button class="btn primary" id="avs" style="margin-top:8px">${esc(t('save'))}</button></div></div>
    ${bal.length ? `<div class="card"><h2>${esc(t('leave_balance'))}</h2><ul class="list">${bal.map(b => `<li class="row between"><span>${esc(nameOf(b))}</span><span>${b.quota == null ? esc(t('unlimited')) : `${esc(t('used'))} ${b.used} · ${esc(t('remaining'))} <b>${b.remaining}</b>/${b.quota}`}</span></li>`).join('')}</ul></div>` : ''}
    <div class="card"><a class="btn block" href="#/history">🕒 ${esc(t('time_history'))}</a><a class="btn block" style="margin-top:8px" href="#/requests">📎 ${esc(t('my_documents'))} / ${esc(t('my_requests'))}</a></div>
    <form class="card" id="pwf"><h2 style="margin-bottom:10px">${esc(t('change_password'))}</h2>
      <label class="f"><span>${esc(t('current_password'))}</span><input type="password" id="cp" autocomplete="current-password"></label>
      <label class="f"><span>${esc(t('new_password'))}</span><input type="password" id="np" autocomplete="new-password" minlength="8"></label><button class="btn" type="submit">${esc(t('save'))}</button></form>
    <button class="btn bad block" id="lo">${esc(t('logout'))}</button>`;
  $$('[data-l]', view).forEach(b => b.onclick = async () => { S.lang = b.dataset.l; S.boot.me.lang = S.lang; await quiet(api('/me', { method: 'PUT', body: { lang: S.lang } })); render(); });
  $('#avs').onclick = e => act(e.currentTarget, () => api('/availability', { method: 'PUT', body: { rows: $$('#avf [data-wd]').map(r => ({ weekday: +r.dataset.wd, available: $('.on', r).checked, start_time: $('.s', r).value || null, end_time: $('.e', r).value || null })) } }), t('done_ok'));
  $('#pwf').onsubmit = async e => { e.preventDefault(); try { await act($('button', e.target), () => api('/me', { method: 'PUT', body: { current_password: $('#cp').value, new_password: $('#np').value } }), t('done_ok')); e.target.reset(); } catch (_) { } };
  $('#lo').onclick = async () => { await quiet(api('/logout', { method: 'POST', body: {} })); go('#/login'); };
});

/* ================= TIME HISTORY ================= */
route('/history', async (view) => {
  const list = await api('/time-entries');
  view.innerHTML = `<a href="#/me" class="small">‹ ${esc(t('back'))}</a><h1 style="margin:8px 0 12px">${esc(t('time_history'))}</h1>
    <div class="card">${list.length ? `<ul class="list">${list.map(e => {
      const tz = e.shift ? e.shift.timezone : myTz(); const s = e.stats;
      return `<li><div class="row between"><b>${esc(fmtDate(zonedDate(e.clock_in_utc, tz)))}</b><span>${fmtTime(e.clock_in_utc, tz)} – ${fmtTime(e.clock_out_utc, tz)}</span></div>
        <div class="muted small">${e.shift ? esc(t('for_shift')) + ' ' + esc(shiftTimes(e.shift)) : esc(t('off_schedule'))} · ${esc(t('worked'))} ${fmtDur(s.worked_min)}${s.unpaid_break_min ? ` · ${esc(t('breaks'))} ${fmtDur(s.unpaid_break_min)}` : ''}</div>
        <div class="row" style="margin-top:4px">${s.late_min ? `<span class="badge warn">${esc(t('late_min', { m: s.late_min }))}</span>` : ''}${s.early_min ? `<span class="badge warn">${esc(t('early_min', { m: s.early_min }))}</span>` : ''}
        ${s.over_min ? `<span class="badge ${e.review_status === 'reviewed' ? '' : 'violet'}">${esc(t('over_min', { m: s.over_min }))}${e.review_status === 'pending' ? ' · ' + esc(t('s_pending')) : ''}</span>` : ''}${e.ot_approved_min ? `<span class="badge ok">OT ${e.ot_approved_min} ${esc(t('m'))}</span>` : ''}
        ${e.source === 'correction' ? `<span class="badge info">${esc(t('correction_form'))}</span>` : ''}<a class="btn sm" href="#/correction/new?date=${zonedDate(e.clock_in_utc, tz)}${e.shift_id ? '&shift=' + e.shift_id : ''}">🕒</a></div></li>`;
    }).join('')}</ul>` : `<div class="empty">—</div>`}</div>`;
}, { nav: '/me' });
