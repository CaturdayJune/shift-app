/* Manager / employer views */
'use strict';

function branchSelect(id, selected, { all = true } = {}) {
  const ids = S.boot.me.managed_branch_ids;
  const list = S.boot.branches.filter(b => ids.includes(b.id));
  return `<select id="${id}">${all ? `<option value="">${esc(t('all_branches'))}</option>` : ''}${list.map(b => `<option value="${b.id}" ${b.id === selected ? 'selected' : ''}>${esc(b.name)} (${esc(b.timezone)})</option>`).join('')}</select>`;
}

/* ================= DASHBOARD ================= */
route('/dashboard', async (view, { query }) => {
  const bid = +query.branch || null;
  const d = await api(`/dashboard${bid ? '?branch_id=' + bid : ''}`);
  const rows = d.branches.flatMap(b => b.rows.map(r => ({ ...r, tz: b.branch.timezone })));
  const cnt = st => rows.filter(r => r.state === st).length;
  const lateList = rows.filter(r => r.state === 'not_clocked_in' || r.state === 'absent' || (r.late && ['working', 'on_break', 'done'].includes(r.state)));
  const offs = d.branches.flatMap(b => b.off_schedule.map(e => ({ ...e, tz: b.branch.timezone })));
  const leaves = d.branches.flatMap(b => b.leaves);
  const open = d.branches.flatMap(b => b.open_shifts);
  const pendingTotal = d.pending.leave + d.pending.swap + d.pending.correction + d.pending.review + (d.pending.signup || 0);
  const STC = { scheduled: '', working: 'ok', on_break: 'warn', done: 'info', not_clocked_in: 'bad', absent: 'bad', open: 'bad' };
  const stat = (n, label, cls, href) => `<div class="stat ${cls} ${href ? 'link' : ''}" ${href ? `onclick="go('${href}')"` : ''}><div class="n">${n}</div><div class="small muted">${esc(label)}</div></div>`;
  view.innerHTML = `<div class="row between" style="margin-bottom:12px"><h1>${esc(t('dashboard'))}</h1><div class="row">${branchSelect('bsel', bid)}<button class="btn sm" id="rf">↻</button></div></div>
    <div class="grid stats" style="margin-bottom:14px">
      ${stat(rows.filter(r => r.shift.user_id).length, t('scheduled_today'), 'info')}${stat(cnt('working'), t('working_now'), 'ok')}${stat(cnt('on_break'), t('on_break_now'), 'warn')}
      ${stat(cnt('done'), t('finished'), 'info')}${stat(lateList.length, t('late_or_missing'), 'bad')}${stat(leaves.length, t('on_leave_today'), 'violet')}
      ${stat(open.length, t('open_shifts'), 'bad', '#/schedule?open=1')}${stat(pendingTotal, t('pending_total'), 'warn', '#/approvals')}</div>
    ${d.pending.emergency ? `<a class="alert bad" style="display:block" href="#/approvals?tab=leave">🚨 <b>${esc(t('urgent'))}</b>: ${esc(t('q_emergency'))} × ${d.pending.emergency} → ${esc(t('view'))}</a>` : ''}
    <div class="grid two">
      <div class="card"><div class="card-h"><h2>⚠️ ${esc(t('to_review'))}</h2></div>${lateList.length || offs.length ? `<ul class="list">
        ${lateList.map(r => `<li class="row between"><span><b>${esc(r.shift.user_name)}</b><br><span class="muted small">${esc(shiftTimes(r.shift))} · ${esc(r.shift.branch_name)}</span></span>
          <span>${r.late ? `<span class="badge warn">${esc(t('late_min', { m: r.late }))}</span>` : ''} <span class="badge ${STC[r.state]}">${esc(t('ds_' + r.state))}</span></span></li>`).join('')}
        ${offs.map(e => `<li class="row between"><span><b>${esc(e.user_name)}</b><br><span class="muted small">${esc(t('off_schedule_now'))}: ${fmtTime(e.clock_in_utc, e.tz)}${e.clock_out_utc ? '–' + fmtTime(e.clock_out_utc, e.tz) : ''} · ${esc(e.off_schedule_reason || '')}</span></span><span class="badge violet">${esc(t('off_schedule'))}</span></li>`).join('')}</ul>` : `<div class="empty">✓</div>`}</div>
      <div class="card"><div class="card-h"><h2>🌴 ${esc(t('on_leave_today'))}</h2></div>${leaves.length ? `<ul class="list">${leaves.map(l => `<li class="row between clickable" onclick="go('#/leave/${l.id}')"><span>${l.is_emergency ? `<span class="badge urgent">${esc(t('urgent'))}</span> ` : ''}<b>${esc(l.user_name)}</b> <span class="muted small">${esc(S.lang === 'en' ? l.name_en : l.name_th)}</span></span>${statusBadge(l.status)}</li>`).join('')}</ul>` : `<div class="empty">—</div>`}</div>
    </div>
    <div class="card"><div class="card-h"><h2>🆘 ${esc(t('open_shifts'))}</h2></div>${open.length ? `<ul class="list">${open.map(s => `<li class="row between"><span><b>${esc(shiftLine(s))}</b><br><span class="muted small">${esc(s.branch_name)} · ${esc(s.position_name || '')}${s.original_user_name ? ' · ' + esc(t('original_owner', { name: s.original_user_name })) : ''}</span></span>
      <a class="btn sm primary" href="#/schedule?branch=${s.branch_id}&date=${s.local_date}&edit=${s.id}">${esc(t('assign'))}</a></li>`).join('')}</ul>` : `<div class="empty">✓</div>`}</div>
    <div class="card"><div class="card-h"><h2>✅ ${esc(t('pending_total'))}</h2><a class="small" href="#/approvals">${esc(t('approvals'))} →</a></div><div class="row">
      <a class="btn" href="#/approvals?tab=leave">${esc(t('tab_leave'))} <span class="badge ${d.pending.leave ? 'warn' : ''}">${d.pending.leave}</span></a>
      <a class="btn" href="#/approvals?tab=swap">${esc(t('tab_swap'))} <span class="badge ${d.pending.swap ? 'warn' : ''}">${d.pending.swap}</span></a>
      <a class="btn" href="#/approvals?tab=time">${esc(t('tab_time'))} <span class="badge ${d.pending.correction ? 'warn' : ''}">${d.pending.correction}</span></a>
      <a class="btn" href="#/approvals?tab=review">${esc(t('tab_review'))} <span class="badge ${d.pending.review ? 'warn' : ''}">${d.pending.review}</span></a>
      <a class="btn" href="#/approvals?tab=signup">${esc(t('tab_signup'))} <span class="badge ${d.pending.signup ? 'warn' : ''}">${d.pending.signup || 0}</span></a></div></div>
    ${d.branches.map(b => `<div class="card"><div class="card-h"><h2>${esc(t('roster'))} · ${esc(b.branch.name)}</h2><span class="muted small">${esc(fmtDate(b.date))} · ${esc(b.branch.timezone)}</span></div>
      ${b.rows.length ? `<ul class="list">${b.rows.map(r => `<li class="row between"><span><b>${esc(r.shift.user_name || t('open_shift'))}</b> <span class="muted small">${esc(shiftTimes(r.shift))} · ${esc(r.shift.position_name || '')}</span>
        ${r.entry ? `<br><span class="tiny muted">${esc(t('clock_in_at'))} ${fmtTime(r.entry.clock_in_utc, b.branch.timezone)}${r.entry.clock_out_utc ? ` · ${esc(t('clock_out_at'))} ${fmtTime(r.entry.clock_out_utc, b.branch.timezone)}` : ''}</span>` : ''}</span>
        <span class="badge ${STC[r.state]}">${esc(t('ds_' + r.state))}</span></li>`).join('')}</ul>` : `<div class="empty">—</div>`}
      <div class="sep"></div><h3 style="margin-bottom:6px">${esc(t('sched_vs_actual'))}</h3><div class="table-wrap"><table class="data"><thead><tr><th>${esc(t('employee'))}</th><th>${esc(t('scheduled'))}</th><th>${esc(t('actual'))}</th><th>±</th></tr></thead>
      <tbody>${b.week.people.map(p => `<tr><td>${esc(p.name)}</td><td>${fmtHours(p.scheduled_min)}</td><td>${fmtHours(p.worked_min)}</td><td style="color:${p.worked_min - p.scheduled_min < 0 ? 'var(--warn)' : 'var(--ok)'}">${fmtHours(p.worked_min - p.scheduled_min)}</td></tr>`).join('')}</tbody></table></div></div>`).join('')}`;
  $('#bsel').onchange = e => go(`#/dashboard${e.target.value ? '?branch=' + e.target.value : ''}`);
  $('#rf').onclick = () => render();
  S.timers.push(setInterval(() => { if (S.route.path === '/dashboard' && !document.querySelector('.modal-bg')) render(); }, 60000));
}, { manager: true });

/* ================= SCHEDULE BUILDER ================= */
async function managerSchedule(view, { query }) {
  const managed = S.boot.me.managed_branch_ids;
  const saved = +store.get('schedBranch');
  const bid = +query.branch || (managed.includes(saved) ? saved : managed[0]);
  if (!managed.includes(bid)) return view.innerHTML = `<div class="empty">—</div>`;
  store.set('schedBranch', bid);
  const mode = query.view || store.get('schedView') || 'week';
  store.set('schedView', mode);
  const tz = tzOfBranch(bid);
  const anchor = query.date || todayStr(tz);
  let from, to;
  if (mode === 'day') { from = to = anchor; }
  else if (mode === 'week') { from = startOfWeek(anchor); to = addDays(from, 6); }
  else { from = startOfWeek(monthStart(anchor)); to = addDays(startOfWeek(monthEnd(anchor)), 6); }
  const data = await api(`/shifts?branch_id=${bid}&from=${from}&to=${to}`);
  const { shifts, leaves, availability } = data;
  const drafts = shifts.filter(s => s.status === 'draft' && s.local_date >= (mode === 'month' ? monthStart(anchor) : from) && s.local_date <= (mode === 'month' ? monthEnd(anchor) : to));
  const step = mode === 'day' ? 1 : mode === 'week' ? 7 : null;
  const prev = step ? addDays(anchor, -step) : addDays(monthStart(anchor), -1);
  const next = step ? addDays(anchor, step) : addDays(monthEnd(anchor), 1);
  const link = (o = {}) => `#/schedule?branch=${o.branch || bid}&view=${o.view || mode}&date=${o.date || anchor}`;
  const title = mode === 'day' ? fmtDate(anchor, { weekday: 'long', day: 'numeric', month: 'long' }) : mode === 'week' ? `${fmtDate(from)} – ${fmtDate(to)}` : fmtDate(anchor, { month: 'long', year: 'numeric' });
  const today = todayStr(tz);
  const people = S.boot.users.filter(u => u.active && (u.branch_id === bid || shifts.some(s => s.user_id === u.id)) && (u.role !== 'admin' || shifts.some(s => s.user_id === u.id)));
  const chip = s => `<span class="chip ${s.status === 'draft' ? 'draft' : ''} ${!s.user_id ? 'open' : ''} ${s.conflicts && s.conflicts.errors.length ? 'conflict' : ''}" data-shift="${s.id}" style="border-left-color:${esc(s.user_id ? (s.position_color || '#3b5bdb') : '#c92a2a')}">
    ${esc(shiftTimes(s))}<span class="pos">${esc(s.position_name || '')}${s.status === 'draft' ? ' · ' + esc(t('draft')) : ''}</span>${!s.user_id && s.original_user_name ? `<span class="pos">${esc(t('original_owner', { name: s.original_user_name }))}</span>` : ''}
    ${s.pending_swap ? `<span class="pos">⏳ ${esc(t('tab_swap'))}</span>` : ''}${s.conflicts && (s.conflicts.errors.length || s.conflicts.warnings.length) ? `<span class="pos">⚠️ ${esc([...s.conflicts.errors, ...s.conflicts.warnings].map(errText).join('; '))}</span>` : ''}</span>`;
  let body = '';
  if (mode === 'week') {
    const days = [...Array(7)].map((_, i) => addDays(from, i));
    const openRow = `<tr><td class="name">🆘 ${esc(t('show_open'))}</td>${days.map(d => `<td class="cell" data-add="${d}" data-user="">${shifts.filter(s => !s.user_id && s.local_date === d).map(chip).join('')}</td>`).join('')}</tr>`;
    const rowsHtml = people.map(u => `<tr><td class="name">${esc(u.name)}<div class="tiny muted">${esc((posById(u.position_id) || {}).name || '')}</div><div class="tiny muted">${fmtHours(shifts.filter(s => s.user_id === u.id).reduce((a, s) => a + (new Date(s.end_utc) - new Date(s.start_utc)) / 60000 - (s.break_paid ? 0 : s.break_minutes), 0))} ${esc(t('h'))}</div></td>
      ${days.map(d => {
        const lv = leaves.find(l => l.user_id === u.id && l.start_date <= d && l.end_date >= d);
        const av = availability.filter(a => a.user_id === u.id && a.weekday === weekdayOf(d));
        const unavailable = av.length && av.every(a => !a.available);
        return `<td class="cell ${lv ? 'leave' : ''} ${unavailable ? 'unavail' : ''}" data-add="${d}" data-user="${u.id}">${lv ? `<span class="leave-tag">🌴 ${esc(t('on_leave'))}${lv.status !== 'approved' ? ' (' + esc(t('s_' + lv.status)) + ')' : ''}</span>` : ''}${unavailable ? `<span class="tiny muted">${esc(t('unavailable'))}</span>` : ''}
          ${shifts.filter(s => s.user_id === u.id && s.local_date === d).map(chip).join('')}</td>`;
      }).join('')}</tr>`).join('');
    const foot = `<tr class="foot"><td class="name">${esc(t('headcount'))}</td>${days.map(d => { const ss = shifts.filter(s => s.local_date === d && s.user_id); return `<td>${esc(t('people_n', { n: new Set(ss.map(s => s.user_id)).size }))}<br><span class="muted">${esc(t('shifts_n', { n: ss.length }))}</span>${shifts.some(s => s.local_date === d && !s.user_id) ? `<br><span style="color:var(--bad)">🆘 ${shifts.filter(s => s.local_date === d && !s.user_id).length}</span>` : ''}</td>`; }).join('')}</tr>`;
    body = `<div class="grid-wrap"><table class="sched"><thead><tr><th>${esc(t('employee'))}</th>${days.map(d => `<th class="${d === today ? 'today' : ''}"><a href="${link({ view: 'day', date: d })}">${esc(fmtDate(d))}</a></th>`).join('')}</tr></thead><tbody>${openRow}${rowsHtml}${foot}</tbody></table></div>`;
  } else if (mode === 'day') {
    const ss = shifts.filter(s => s.local_date === anchor);
    const slots = [...new Set(ss.map(s => `${s.start_local}–${s.end_local}`))].sort();
    body = `<div class="card"><div class="card-h"><h2>${esc(t('headcount'))}: ${esc(t('people_n', { n: new Set(ss.filter(s => s.user_id).map(s => s.user_id)).size }))}</h2><button class="btn sm primary" data-add="${anchor}" data-user="">+ ${esc(t('add_shift'))}</button></div>
      ${slots.length ? slots.map(sl => { const g = ss.filter(s => `${s.start_local}–${s.end_local}` === sl); return `<div style="margin-bottom:12px"><div class="row between"><b>🕘 ${esc(sl)}</b><span class="badge info">${esc(t('people_n', { n: g.filter(s => s.user_id).length }))}${g.some(s => !s.user_id) ? ` · 🆘 ${g.filter(s => !s.user_id).length}` : ''}</span></div>
        ${g.map(s => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--line)"><span>${esc(s.user_name || t('open_shift'))} <span class="muted small">${esc(s.position_name || '')}</span></span>${chip(s).replace('class="chip', 'style="display:inline-block;margin:0" class="chip')}</div>`).join('')}</div>`; }).join('') : `<div class="empty">—</div>`}
      ${leaves.filter(l => l.start_date <= anchor && l.end_date >= anchor).map(l => `<div class="alert warn small">🌴 ${esc(userName(l.user_id))} · ${esc(S.lang === 'en' ? l.name_en : l.name_th)} · ${esc(t('s_' + l.status))}</div>`).join('')}</div>`;
  } else {
    let cal = [0, 1, 2, 3, 4, 5, 6].map(i => `<div class="dow">${esc(t('weekday_' + ((i + 1) % 7)))}</div>`).join('');
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const ss = shifts.filter(s => s.local_date === d);
      const pub = ss.filter(s => s.status === 'published' && s.user_id).length, dr = ss.filter(s => s.status === 'draft').length, op = ss.filter(s => !s.user_id).length;
      cal += `<div class="d ${d.slice(0, 7) !== anchor.slice(0, 7) ? 'other' : ''} ${d === today ? 'today' : ''}" onclick="go('${link({ view: 'day', date: d })}')"><span class="num">${+d.slice(8)}</span>
        ${pub ? `<span class="mini">${esc(t('people_n', { n: new Set(ss.filter(s => s.user_id).map(s => s.user_id)).size }))}</span>` : ''}${dr ? `<span class="mini draft">${esc(t('draft'))} ${dr}</span>` : ''}${op ? `<span class="mini open">🆘 ${op}</span>` : ''}
        ${leaves.some(l => l.start_date <= d && l.end_date >= d) ? `<span class="mini leave">🌴 ${leaves.filter(l => l.start_date <= d && l.end_date >= d).length}</span>` : ''}</div>`;
    }
    body = `<div class="cal">${cal}</div>`;
  }
  view.innerHTML = `<div class="row between" style="margin-bottom:10px"><h1>${esc(t('schedule'))}</h1><a class="btn sm" href="#/schedule?mine=1">${esc(t('my_schedule'))}</a></div>
    <div class="toolbar">${branchSelect('bsel', bid, { all: false })}<div class="seg">${['day', 'week', 'month'].map(m => `<button class="${mode === m ? 'on' : ''}" onclick="go('${link({ view: m })}')">${esc(t(m))}</button>`).join('')}</div></div>
    <div class="toolbar"><a class="btn sm" href="${link({ date: prev })}">‹</a><b style="flex:1;text-align:center">${esc(title)}</b><a class="btn sm" href="${link({ date: next })}">›</a><a class="btn sm" href="${link({ date: today })}">${esc(t('today'))}</a></div>
    <div class="toolbar"><button class="btn primary" id="addBtn">+ ${esc(t('add_shift'))}</button>${mode === 'week' ? `<button class="btn" id="copyWeek">⧉ ${esc(t('copy_last_week'))}</button>` : ''}
      <button class="btn ${drafts.length ? 'warn' : ''}" id="pubBtn" ${drafts.length ? '' : 'disabled'}>📢 ${esc(t('publish_n', { n: drafts.length }))}</button></div>
    <div class="tiny muted" style="margin-bottom:8px">${esc(t('tap_to_add'))} · ${esc(t('timezone'))}: ${esc(tz)}</div>${body}`;
  $('#bsel').onchange = e => go(link({ branch: +e.target.value }));
  const byId = id => shifts.find(s => s.id === id);
  $$('[data-shift]', view).forEach(c => c.onclick = ev => { ev.stopPropagation(); shiftModal(byId(+c.dataset.shift), { bid }); });
  $$('[data-add]', view).forEach(c => c.onclick = () => shiftModal(null, { bid, date: c.dataset.add, user_id: c.dataset.user ? +c.dataset.user : null }));
  $('#addBtn').onclick = () => shiftModal(null, { bid, date: mode === 'week' && anchor < from ? from : anchor });
  const cw = $('#copyWeek'); if (cw) cw.onclick = async () => {
    if (!(await confirmBox(t('copy_week_confirm')))) return;
    const r = await act(cw, () => api('/shifts/copy-week', { method: 'POST', body: { branch_id: bid, from_week: addDays(from, -7), to_week: from } }));
    toast(t('copy_done', { n: r.created }) + (r.unassigned.length ? ' · ' + t('skipped_conflicts', { n: r.unassigned.length }) : ''), r.unassigned.length ? 'info' : 'ok', 6000); render();
  };
  $('#pubBtn').onclick = async e => {
    const pf = mode === 'month' ? monthStart(anchor) : from, pt = mode === 'month' ? monthEnd(anchor) : to;
    if (!(await confirmBox(t('publish_confirm', { n: drafts.length })))) return;
    const r = await act(e.currentTarget, () => api('/shifts/publish', { method: 'POST', body: { branch_id: bid, from: pf, to: pt } }));
    toast(t('published_ok', { n: r.published, m: r.notified }), 'ok'); render();
  };
  if (query.edit) { const s = byId(+query.edit); if (s) shiftModal(s, { bid }); }
  if (query.open && !query.edit) { const s = shifts.find(x => !x.user_id); if (s) toast(`🆘 ${t('open_shifts')}: ${shifts.filter(x => !x.user_id).length}`, 'info'); }
}

function shiftModal(s, { bid, date, user_id }) {
  const isNew = !s;
  const st = S.boot.settings;
  const v = s || { branch_id: bid, local_date: date || todayStr(tzOfBranch(bid)), start_local: '09:00', end_local: '17:00', break_minutes: st.default_break_minutes, break_paid: st.default_break_paid ? 1 : 0, user_id: user_id || null, position_id: user_id ? (S.boot.users.find(u => u.id === user_id) || {}).position_id : null, note: '' };
  const users = S.boot.users.filter(u => u.active && u.role !== 'admin');
  const form = () => ({ branch_id: +$('#mb').value, date: $('#md').value, start: $('#ms').value, end: $('#me').value, break_minutes: +$('#mbr').value || 0, break_paid: $('#mbp').checked, position_id: +$('#mp').value || null, user_id: +$('#mu').value || null, note: $('#mn').value });
  const days = [...Array(14)].map((_, i) => addDays(v.local_date, i + 1));
  const html = `<div class="alert info small hidden" id="chk"></div>
    <div class="grid two"><label class="f"><span>${esc(t('date'))}</span><input type="date" id="md" value="${v.local_date}"></label><label class="f"><span>${esc(t('branch'))}</span>${branchSelect('mb', v.branch_id, { all: false })}</label></div>
    <div class="grid two"><label class="f"><span>${esc(t('start'))}</span><input type="time" id="ms" value="${v.start_local}"></label><label class="f"><span>${esc(t('end'))} <span class="tiny" id="ovn"></span></span><input type="time" id="me" value="${v.end_local}"></label></div>
    <div class="grid two"><label class="f"><span>${esc(t('break_min'))}</span><input type="number" id="mbr" min="0" step="5" value="${v.break_minutes}"></label><label class="check"><input type="checkbox" id="mbp" ${v.break_paid ? 'checked' : ''}> ${esc(t('break_paid'))}</label></div>
    <label class="f"><span>${esc(t('position'))}</span><select id="mp"><option value="">—</option>${S.boot.positions.map(p => `<option value="${p.id}" ${p.id === v.position_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label class="f"><span>${esc(t('employee'))}</span><select id="mu"><option value="">${esc(t('unassigned'))}</option>${users.map(u => `<option value="${u.id}" ${u.id === v.user_id ? 'selected' : ''}>${esc(u.name)}${u.branch_id !== v.branch_id ? ' · ' + esc((branchById(u.branch_id) || {}).name || '') : ''}</option>`).join('')}</select></label>
    <label class="f"><span>${esc(t('note'))}</span><input type="text" id="mn" value="${esc(v.note || '')}"></label>
    ${!isNew ? `<details><summary class="small" style="cursor:pointer;margin-bottom:8px">⧉ ${esc(t('copy_to_days'))}</summary><div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:4px">${days.map(d => `<label class="check small"><input type="checkbox" name="cp" value="${d}"> ${esc(fmtDate(d))}</label>`).join('')}</div>
      <button class="btn sm" id="doCopy" type="button" style="margin-top:6px">${esc(t('copy'))}</button></details>
      <div class="tiny muted" style="margin-top:8px">${esc(t(s.status === 'draft' ? 'draft' : 'published'))}${s.pending_swap ? ' · ⏳ ' + esc(t('swap_pending_badge')) : ''}</div>` : ''}`;
  let force = false;
  const save = publish => async ctx => {
    const body = { ...form(), force, publish };
    try {
      if (isNew) await api('/shifts', { method: 'POST', body }); else await api(`/shifts/${s.id}`, { method: 'PUT', body });
      toast(t('done_ok'), 'ok'); setTimeout(render, 0); return true;
    } catch (e) {
      if (e.code === 'SHIFT_CONFLICT') {
        const p = e.params; const onlyWarn = !p.errors.length;
        ctx.setError(`${errHtml(e)}${onlyWarn ? `<button class="btn warn sm" id="forceBtn" style="margin-top:8px">${esc(t('save_anyway'))}</button>` : ''}`);
        const fb = $('#forceBtn', ctx.el); if (fb) fb.onclick = async () => { force = true; const r = await save(publish)(ctx).catch(er => { ctx.setError(errHtml(er)); return false; }); if (r) ctx.close(true); };
        return false;
      }
      throw e;
    }
  };
  const actions = [];
  if (!isNew) actions.push({ label: '🗑 ' + t('delete'), cls: 'ghost', onClick: async () => { if (!(await confirmBox(t('delete_confirm'), { danger: true }))) return false; await api(`/shifts/${s.id}`, { method: 'DELETE', body: {} }); toast(t('done_ok'), 'ok'); setTimeout(render, 0); } });
  if (isNew) actions.push({ label: t('save_draft'), onClick: save(false) }, { label: t('save_publish'), cls: 'primary', onClick: save(true) });
  else actions.push({ label: t('save'), cls: 'primary', onClick: save(false) });
  modal({
    title: isNew ? t('add_shift') : t('edit_shift'), html, actions,
    onMount: ctx => {
      const check = async () => {
        const f = form();
        $('#ovn', ctx.el).textContent = f.end && f.start && f.end <= f.start ? `🌙 ${t('overnight')}` : '';
        const box = $('#chk', ctx.el);
        if (!f.user_id || !f.date || !f.start || !f.end) { box.classList.add('hidden'); return; }
        const r = await quiet(api('/shifts/check', { method: 'POST', body: { ...f, id: s ? s.id : null } }));
        if (!r || (!r.errors.length && !r.warnings.length)) { box.className = 'alert ok small'; box.textContent = '✓ ' + t('recheck_ok'); return; }
        box.className = `alert ${r.errors.length ? 'bad' : 'warn'} small`;
        box.innerHTML = [...r.errors, ...r.warnings].map(x => '⚠️ ' + esc(errText(x))).join('<br>');
      };
      ['#md', '#ms', '#me', '#mu', '#mp', '#mb'].forEach(id => $(id, ctx.el).addEventListener('change', check));
      $('#mu', ctx.el).addEventListener('change', () => { const u = S.boot.users.find(x => x.id === +$('#mu', ctx.el).value); if (u && !$('#mp', ctx.el).value && u.position_id) $('#mp', ctx.el).value = u.position_id; });
      check();
      const cp = $('#doCopy', ctx.el);
      if (cp) cp.onclick = async () => {
        const dates = $$('input[name=cp]:checked', ctx.el).map(x => x.value); if (!dates.length) return;
        try { const r = await act(cp, () => api(`/shifts/${s.id}/copy`, { method: 'POST', body: { dates } })); toast(t('copy_done', { n: r.created }) + (r.skipped.length ? ' · ' + t('skipped_conflicts', { n: r.skipped.length }) : ''), 'ok', 6000); ctx.close(true); render(); } catch (_) { }
      };
    },
  });
}

/* ================= APPROVALS ================= */
route('/approvals', async (view, { query }) => {
  const tab = query.tab || 'leave';
  const showAll = query.all === '1';
  const [leaves, swaps, corr, review, signups] = await Promise.all([api('/leave?scope=team'), api('/swaps?scope=team'), api('/corrections?scope=team'), api(`/review${showAll ? '?status=reviewed' : ''}`), api(`/signups${showAll && tab === 'signup' ? '?all=1' : ''}`)]);
  const me = S.boot.me.id;
  const pLeaves = leaves.filter(l => ['pending', 'cancel_requested', 'info_requested'].includes(l.status));
  const pSwaps = swaps.filter(s => s.status === 'pending_manager' && s.requester_id !== me && s.target_user_id !== me);
  const pCorr = corr.filter(c => c.status === 'pending');
  const pRev = review.filter(e => e.clock_out_utc);
  const counts = { leave: pLeaves.filter(l => l.status !== 'info_requested').length, swap: pSwaps.length, time: pCorr.length, review: showAll ? 0 : pRev.length, signup: signups.filter(x => x.signup_status === 'pending').length };
  const tabs = `<div class="tabs">${['leave', 'swap', 'time', 'review', 'signup'].map(k => `<button class="${tab === k ? 'on' : ''}" onclick="go('#/approvals?tab=${k}')">${esc(t('tab_' + k))}${counts[k] ? `<span class="n">${counts[k]}</span>` : ''}</button>`).join('')}</div>`;
  const filt = `<div class="seg" style="margin-bottom:12px;max-width:320px"><button class="${showAll ? '' : 'on'}" onclick="go('#/approvals?tab=${tab}')">${esc(t('pending_only'))}</button><button class="${showAll ? 'on' : ''}" onclick="go('#/approvals?tab=${tab}&all=1')">${esc(tab === 'review' ? t('reviewed') : t('all'))}</button></div>`;
  let body = '';
  if (tab === 'leave') {
    const list = showAll ? leaves : pLeaves;
    body = list.length ? list.map(l => `<div class="card flat clickable" style="cursor:pointer" onclick="go('#/leave/${l.id}')"><div class="row between"><b>${l.is_emergency ? `<span class="badge urgent">🚨 ${esc(t('urgent'))}</span> ` : ''}${esc(l.user_name)}</b>${statusBadge(l.status)}</div>
      <div class="small">${esc(S.lang === 'en' ? l.name_en : l.name_th)} · ${esc(fmtDate(l.start_date))}${l.end_date !== l.start_date ? ' – ' + esc(fmtDate(l.end_date)) : ''} · ${l.days} ${esc(t('days'))}${l.attachment_count ? ` · 📎 ${l.attachment_count}` : ''}</div>
      ${l.reason ? `<div class="muted small">${esc(l.reason)}</div>` : ''}<div class="row" style="margin-top:8px"><span class="btn sm primary">${esc(t('details'))} / ${esc(t('impact'))} →</span></div></div>`).join('') : `<div class="empty">${esc(t('nothing_pending'))}</div>`;
  } else if (tab === 'swap') {
    const list = showAll ? swaps : pSwaps;
    body = list.length ? list.map(sw => {
      const a = sw.requester_shift, b = sw.target_shift; const ok = !sw.validation || !sw.validation.length;
      return `<div class="card flat"><div class="row between"><b>${esc(t(sw.kind === 'cover' ? 'kind_cover' : 'kind_swap'))}</b>${statusBadge(sw.status)}</div>
        <dl class="kv small" style="margin-top:8px"><dt>${esc(sw.requester_name)}</dt><dd>${a ? esc(shiftLine(a)) + ' · ' + esc(a.position_name || '') : '—'} → <b>${esc(sw.target_name)}</b></dd>
        ${b ? `<dt>${esc(sw.target_name)}</dt><dd>${esc(shiftLine(b))} · ${esc(b.position_name || '')} → <b>${esc(sw.requester_name)}</b></dd>` : ''}
        ${sw.reason ? `<dt>${esc(t('reason'))}</dt><dd>${esc(sw.reason)}</dd>` : ''}<dt>${esc(t('current_owner'))}</dt><dd>${esc(a ? a.user_name : '')}${b ? ' / ' + esc(b.user_name) : ''}</dd>
        ${sw.decision_note ? `<dt>${esc(t('note'))}</dt><dd>${esc(sw.decision_note)}</dd>` : ''}</dl>
        ${sw.status === 'pending_manager' ? `<div class="alert ${ok ? 'ok' : 'bad'} small" style="margin-top:8px">${ok ? '✓ ' + esc(t('recheck_ok')) : esc(t('recheck_bad')) + ':<br>' + sw.validation.map(v => esc(errText(v))).join('<br>')}</div>
        <div class="row"><button class="btn ok" data-sa="${sw.id}" ${ok ? '' : 'disabled'}>${esc(t('approve'))}</button><button class="btn bad" data-sr="${sw.id}">${esc(t('reject'))}</button></div>` : ''}</div>`;
    }).join('') : `<div class="empty">${esc(t('nothing_pending'))}</div>`;
  } else if (tab === 'time') {
    const list = showAll ? corr : pCorr;
    body = list.length ? `<div class="card"><ul class="list">${list.map(c => correctionItem(c, true)).join('')}</ul></div>` : `<div class="empty">${esc(t('nothing_pending'))}</div>`;
  } else if (tab === 'signup') {
    body = signups.length ? signups.map(x => `<div class="card flat"><div class="row between"><b>${esc(x.name)}</b>${x.signup_status === 'pending' ? `<span class="badge warn">${esc(t('awaiting_approval'))}</span>` : `<span class="badge bad">${esc(t('s_rejected_signup'))}</span>`}</div>
      <div class="small">${esc(x.email)}${x.phone ? ' · ' + esc(x.phone) : ''}</div>
      <div class="small muted">${esc(t('branch'))}: ${esc((branchById(x.branch_id) || {}).name || '—')} · ${esc(t('signup_applied'))} ${esc(fmtDateTime(x.created_at))}</div>
      ${x.signup_status === 'pending' ? `<div class="row" style="margin-top:8px"><button class="btn ok" data-ua="${x.id}">${esc(t('approve'))}</button><button class="btn bad" data-ur="${x.id}">${esc(t('reject'))}</button></div>` : ''}</div>`).join('')
      : `<div class="empty">${esc(t('nothing_pending'))}</div>`;
  } else {
    body = `<div class="alert info small">${esc(t('ot_note'))}</div>` + (review.length ? review.map(e => {
      const tz = e.timezone || myTz(); const s = e.stats;
      const reasons = (e.review_reasons || '').split(',').filter(Boolean).map(r => r === 'over' ? t('over_shift') : r === 'off_schedule' ? t('off_schedule') : t('geo_flag'));
      return `<div class="card flat"><div class="row between"><b>${esc(e.user_name)}</b><span>${reasons.map(r => `<span class="badge violet">${esc(r)}</span>`).join(' ')}</span></div>
        <div class="small">${esc(fmtDate(zonedDate(e.clock_in_utc, tz)))} · ${fmtTime(e.clock_in_utc, tz)} – ${fmtTime(e.clock_out_utc, tz)} · ${e.shift ? esc(t('for_shift')) + ' ' + esc(shiftTimes(e.shift)) : esc(t('off_schedule'))}</div>
        <div class="small muted">${esc(t('worked'))} ${fmtDur(s.worked_min)}${s.over_min ? ' · ' + esc(t('over_min', { m: s.over_min })) : ''}${s.late_min ? ' · ' + esc(t('late_min', { m: s.late_min })) : ''}${e.geo_flag ? ' · 📍 ' + esc(e.geo_flag) : ''}</div>
        ${e.off_schedule_reason ? `<div class="small">${esc(t('reason'))}: ${esc(e.off_schedule_reason)}</div>` : ''}
        ${e.review_status === 'pending' ? (e.clock_out_utc ? `<div class="row" style="margin-top:8px"><input type="number" min="0" step="5" value="0" data-ot="${e.id}" style="max-width:120px" aria-label="${esc(t('ot_approve_min'))}"><input type="text" data-otn="${e.id}" placeholder="${esc(t('note'))}" style="flex:1;min-width:140px">
          <button class="btn primary" data-rev="${e.id}">${esc(t('mark_reviewed'))}</button></div><div class="tiny muted">${esc(t('ot_approve_min'))} (max ${e.shift ? s.over_min : s.worked_min})</div>` : `<div class="tiny muted">${esc(t('err.ENTRY_OPEN'))}</div>`)
        : `<div class="small" style="margin-top:6px"><span class="badge ok">OT ${e.ot_approved_min} ${esc(t('m'))}</span> · ${esc(e.reviewed_by_name || '')} ${e.review_note ? '· ' + esc(e.review_note) : ''}</div>`}</div>`;
    }).join('') : `<div class="empty">${esc(t('nothing_pending'))}</div>`);
  }
  view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('approvals'))}</h1>${tabs}${filt}${body}`;
  const reload = () => { refreshBadges(); render(); };
  $$('[data-sa]', view).forEach(b => b.onclick = async () => { try { await act(b, () => api(`/swaps/${b.dataset.sa}/approve`, { method: 'POST', body: {} }), t('done_ok')); } catch (_) { } reload(); });
  $$('[data-sr]', view).forEach(b => b.onclick = async () => { const n = await promptBox(t('reject'), t('reject_reason')); if (n === null) return; try { await act(b, () => api(`/swaps/${b.dataset.sr}/reject`, { method: 'POST', body: { note: n } }), t('done_ok')); } catch (_) { } reload(); });
  $$('[data-capp]', view).forEach(b => b.onclick = async () => { if (!(await confirmBox(t('approve') + '?'))) return; try { await act(b, () => api(`/corrections/${b.dataset.capp}/approve`, { method: 'POST', body: {} }), t('done_ok')); } catch (_) { } reload(); });
  $$('[data-crej]', view).forEach(b => b.onclick = async () => { const n = await promptBox(t('reject'), t('reject_reason')); if (n === null) return; try { await act(b, () => api(`/corrections/${b.dataset.crej}/reject`, { method: 'POST', body: { note: n } }), t('done_ok')); } catch (_) { } reload(); });
  $$('[data-ua]', view).forEach(b => b.onclick = () => signupApproveModal(signups.find(x => x.id === +b.dataset.ua), reload));
  $$('[data-ur]', view).forEach(b => b.onclick = async () => { const n = await promptBox(t('reject'), t('reject_reason_optional'), { required: false }); if (n === null) return; try { await act(b, () => api(`/signups/${b.dataset.ur}/reject`, { method: 'POST', body: { note: n } }), t('done_ok')); } catch (_) { } reload(); });
  $$('[data-rev]', view).forEach(b => b.onclick = async () => { const id = b.dataset.rev; try { await act(b, () => api(`/time-entries/${id}/review`, { method: 'POST', body: { ot_approved_min: +$(`[data-ot="${id}"]`).value || 0, note: $(`[data-otn="${id}"]`).value } }), t('done_ok')); } catch (_) { } reload(); });
}, { manager: true });

function signupApproveModal(x, done) {
  const ids = S.boot.me.managed_branch_ids;
  modal({
    title: t('approve_signup'),
    html: `<p><b>${esc(x.name)}</b><br><span class="small muted">${esc(x.email)}${x.phone ? ' · ' + esc(x.phone) : ''}</span></p>
      <div class="grid two"><label class="f"><span>${esc(t('branch'))}</span><select id="ab">${S.boot.branches.filter(b => ids.includes(b.id)).map(b => `<option value="${b.id}" ${b.id === x.branch_id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <label class="f"><span>${esc(t('position'))}</span><select id="apo"><option value="">—</option>${S.boot.positions.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label></div>
      <label class="f"><span>${esc(t('code'))}</span><input type="text" id="ac" maxlength="40"></label>
      <div class="small muted">${esc(t('role'))}: ${esc(t('role_employee'))}</div>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('approve'), cls: 'ok', onClick: async ctx => {
      await api(`/signups/${x.id}/approve`, { method: 'POST', body: { branch_id: +$('#ab', ctx.el).value, position_id: +$('#apo', ctx.el).value || null, employee_code: $('#ac', ctx.el).value } });
      toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(done, 0);
    } }],
  });
}

/* ================= REPORTS ================= */
route('/reports', async (view, { query }) => {
  const kind = query.kind || 'timesheet';
  const period = query.period || 'week';
  const today = todayStr();
  let from = query.from, to = query.to;
  if (period === 'day') { from = from || today; to = from; }
  else if (period === 'week') { from = startOfWeek(query.from || today); to = addDays(from, 6); }
  else if (period === 'month') { from = monthStart(query.from || today); to = monthEnd(from); }
  else { from = from || addDays(today, -13); to = to || today; }
  const bid = query.branch || '';
  const qs = `from=${from}&to=${to}${bid ? '&branch_id=' + bid : ''}&lang=${S.lang}`;
  const rep = await api(`/reports/${kind}?${qs}`);
  const link = o => `#/reports?${new URLSearchParams({ kind, period, from, to, branch: bid, ...o }).toString()}`;
  const shift = n => period === 'day' ? addDays(from, n) : period === 'week' ? addDays(from, 7 * n) : period === 'month' ? (n < 0 ? monthStart(addDays(from, -1)) : addDays(to, 1)) : from;
  view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('reports'))}</h1>
    <div class="card"><div class="grid two"><label class="f"><span>${esc(t('report_kind'))}</span><select id="rk">${['timesheet', 'attendance', 'overtime', 'leave', 'swaps'].map(k => `<option value="${k}" ${k === kind ? 'selected' : ''}>${esc(t('r_' + k))}</option>`).join('')}</select></label>
      <label class="f"><span>${esc(t('branch'))}</span>${branchSelect('rb', +bid || null)}</label></div>
      <div class="seg" style="margin-bottom:12px">${['day', 'week', 'month', 'custom'].map(p => `<button class="${period === p ? 'on' : ''}" onclick="go('${link({ period: p })}')">${esc(t('p_' + p))}</button>`).join('')}</div>
      ${period === 'custom' ? `<div class="grid two"><label class="f"><span>${esc(t('from'))}</span><input type="date" id="rf" value="${from}"></label><label class="f"><span>${esc(t('to'))}</span><input type="date" id="rt" value="${to}"></label></div>`
        : `<div class="row between"><a class="btn sm" href="${link({ from: shift(-1) })}">‹</a><b>${esc(fmtDate(from))}${from !== to ? ' – ' + esc(fmtDate(to)) : ''}</b><a class="btn sm" href="${link({ from: shift(1) })}">›</a></div>`}
      <div class="row" style="margin-top:12px"><a class="btn" href="/api/reports/${kind}?${qs}&format=csv" download>⬇️ ${esc(t('export_csv'))}</a><a class="btn primary" href="/api/reports/${kind}?${qs}&format=xlsx" download>⬇️ ${esc(t('export_xlsx'))}</a></div>
      <div class="tiny muted" style="margin-top:8px">${esc(t('ot_separate_note'))}</div></div>
    <div class="row between" style="margin-bottom:6px"><h2>${esc(t('r_' + kind))}</h2><span class="muted small">${esc(t('rows_n', { n: rep.data.length }))}</span></div>
    <div class="table-wrap"><table class="data"><thead><tr>${rep.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rep.data.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${rep.cols.length}" class="empty">—</td></tr>`}</tbody></table></div>`;
  $('#rk').onchange = e => go(link({ kind: e.target.value }));
  $('#rb').onchange = e => go(link({ branch: e.target.value }));
  if (period === 'custom') { const upd = () => go(link({ from: $('#rf').value, to: $('#rt').value })); $('#rf').onchange = upd; $('#rt').onchange = upd; }
}, { manager: true, nav: '/more' });

/* ================= MORE ================= */
route('/more', async (view) => {
  const items = [['#/reports', '📈', t('reports')], ['#/team', '👥', t('team')], ['#/schedule?mine=1', '🗓️', t('my_schedule')], ['#/requests', '📝', t('my_requests')], ['#/notifications', '🔔', t('notifications')], ['#/me', '👤', t('profile')]];
  if (isAdmin()) items.push(['#/settings', '⚙️', t('settings')]);
  view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('more'))}</h1><div class="quick">${items.map(([h, i, l]) => `<a href="${h}"><span class="ico">${i}</span>${esc(l)}</a>`).join('')}</div>`;
}, { manager: true });

/* ================= TEAM ================= */
route('/team', async (view) => {
  const users = isAdmin() ? await api('/admin/users') : S.boot.users.filter(u => u.id !== S.boot.me.id);
  view.innerHTML = `<div class="row between" style="margin-bottom:12px"><h1>${esc(t('team'))}</h1>${isAdmin() ? `<button class="btn primary" id="addU">+ ${esc(t('add_user'))}</button>` : ''}</div>
    <div class="card"><ul class="list">${users.map(u => `<li class="row between ${isAdmin() ? 'clickable' : ''}" data-u="${u.id}"><span><b>${esc(u.name)}</b> ${u.signup_status === 'pending' ? `<span class="badge warn">${esc(t('awaiting_approval'))}</span>` : u.active ? '' : `<span class="badge">${esc(t('inactive'))}</span>`}<br>
      <span class="muted small">${esc(t('role_' + u.role))} · ${esc((branchById(u.branch_id) || {}).name || '—')} · ${esc((posById(u.position_id) || {}).name || '—')}${u.employee_code ? ' · ' + esc(u.employee_code) : ''}</span></span>
      ${isAdmin() ? `<span class="row"><button class="btn sm" data-q="${u.id}">${esc(t('quotas'))}</button><span>›</span></span>` : `<span class="muted small">${esc(u.email || '')}</span>`}</li>`).join('')}</ul></div>`;
  if (!isAdmin()) return;
  $('#addU').onclick = () => userModal(null);
  $$('[data-u]', view).forEach(li => li.onclick = e => { if (e.target.closest('[data-q]')) return; userModal(users.find(u => u.id === +li.dataset.u)); });
  $$('[data-q]', view).forEach(b => b.onclick = () => quotaModal(users.find(u => u.id === +b.dataset.q)));
}, { manager: true, nav: '/more' });

function userModal(u) {
  const v = u || { role: 'employee', active: 1, position_ids: [], managed_branch_ids: [], branch_id: (S.boot.branches[0] || {}).id };
  const chk = (name, list, sel) => list.map(x => `<label class="check small"><input type="checkbox" name="${name}" value="${x.id}" ${sel.includes(x.id) ? 'checked' : ''}> ${esc(x.name)}</label>`).join('');
  modal({
    title: u ? t('edit_user') : t('add_user'),
    html: `<label class="f"><span>${esc(t('name'))}</span><input type="text" id="un" value="${esc(v.name || '')}"></label>
      <div class="grid two"><label class="f"><span>${esc(t('email'))}</span><input type="email" id="ue" value="${esc(v.email || '')}"></label><label class="f"><span>${esc(t('phone'))}</span><input type="text" id="up" value="${esc(v.phone || '')}"></label></div>
      <div class="grid two"><label class="f"><span>${esc(t('role'))}</span><select id="ur">${['employee', 'manager', 'admin'].map(r => `<option value="${r}" ${v.role === r ? 'selected' : ''}>${esc(t('role_' + r))}</option>`).join('')}</select></label>
      <label class="f"><span>${esc(t('code'))}</span><input type="text" id="uc" value="${esc(v.employee_code || '')}"></label></div>
      <div class="grid two"><label class="f"><span>${esc(t('branch'))}</span><select id="ub">${S.boot.branches.map(b => `<option value="${b.id}" ${b.id === v.branch_id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <label class="f"><span>${esc(t('position'))}</span><select id="upo"><option value="">—</option>${S.boot.positions.map(p => `<option value="${p.id}" ${p.id === v.position_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></div>
      <div class="f"><span class="small muted" style="font-weight:600">${esc(t('qualified_positions'))}</span>${chk('qp', S.boot.positions, v.position_ids)}</div>
      <div class="f" id="mbw"><span class="small muted" style="font-weight:600">${esc(t('managed_branches'))}</span>${chk('mbr', S.boot.branches, v.managed_branch_ids)}</div>
      <label class="f"><span>${esc(u ? t('new_password') : t('password'))}</span><input type="password" id="upw" autocomplete="new-password"><span class="tiny muted">${esc(t('password_hint'))}</span></label>
      <label class="check"><input type="checkbox" id="ua" ${v.active ? 'checked' : ''}> ${esc(t('active'))}</label>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('save'), cls: 'primary', onClick: async ctx => {
      const body = { name: $('#un', ctx.el).value, email: $('#ue', ctx.el).value, phone: $('#up', ctx.el).value, role: $('#ur', ctx.el).value, employee_code: $('#uc', ctx.el).value, branch_id: +$('#ub', ctx.el).value,
        position_id: +$('#upo', ctx.el).value || null, position_ids: $$('input[name=qp]:checked', ctx.el).map(x => +x.value), managed_branch_ids: $$('input[name=mbr]:checked', ctx.el).map(x => +x.value), active: $('#ua', ctx.el).checked };
      if ($('#upw', ctx.el).value) body.password = $('#upw', ctx.el).value;
      if (u) await api(`/admin/users/${u.id}`, { method: 'PUT', body }); else await api('/admin/users', { method: 'POST', body });
      toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(render, 0);
    } }, ...(u && u.id !== S.boot.me.id ? [{ label: '🗑 ' + t('delete'), cls: 'ghost', onClick: async () => {
      const n = await api(`/admin/users/${u.id}/usage`);
      if (!(await confirmBox(t('delete_user_confirm', { name: u.name, shifts: n.shifts, entries: n.time_entries, leaves: n.leave_requests }), { danger: true }))) return false;
      await api(`/admin/users/${u.id}`, { method: 'DELETE', body: {} }); toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(render, 0);
    } }] : [])],
    onMount: ctx => { const sync = () => $('#mbw', ctx.el).classList.toggle('hidden', $('#ur', ctx.el).value !== 'manager'); $('#ur', ctx.el).onchange = sync; sync(); },
  });
}
async function quotaModal(u) {
  const year = +todayStr().slice(0, 4);
  const q = await api(`/admin/users/${u.id}/quotas?year=${year}`);
  modal({
    title: `${t('quotas')} · ${u.name} · ${year}`,
    html: `<div class="alert info small">${esc(t('quota_note'))}</div>${q.map(x => `<label class="f"><span>${esc(nameOf(x))} (${esc(t('default'))}: ${x.default_quota_days ?? '—'})</span><input type="number" step="0.5" min="0" data-lt="${x.leave_type_id}" value="${x.has_override ? x.quota_days ?? '' : ''}"></label>`).join('')}`,
    actions: [{ label: t('cancel'), value: null }, { label: t('save'), cls: 'primary', onClick: async ctx => { await api(`/admin/users/${u.id}/quotas`, { method: 'PUT', body: { year, quotas: $$('[data-lt]', ctx.el).map(i => ({ leave_type_id: +i.dataset.lt, quota_days: i.value === '' ? null : +i.value })) } }); toast(t('done_ok'), 'ok'); } }],
  });
}

/* ================= SETTINGS (admin) ================= */
const TZ_LIST = ['Asia/Bangkok', 'Asia/Ho_Chi_Minh', 'Asia/Singapore', 'Asia/Kuala_Lumpur', 'Asia/Jakarta', 'Asia/Tokyo', 'Asia/Hong_Kong', 'Australia/Sydney', 'Australia/Melbourne', 'Australia/Brisbane', 'Australia/Perth', 'Pacific/Auckland', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'UTC'];
route('/settings', async (view) => {
  const [branches, positions, lts, audit] = await Promise.all([api('/admin/branches'), api('/admin/positions'), api('/admin/leave-types'), api('/audit?limit=60')]);
  const s = S.boot.settings.full;
  const num = (k, label) => `<label class="f"><span>${esc(t(label))}</span><input type="number" min="0" data-s="${k}" value="${s[k]}"></label>`;
  const bool = (k, label) => `<label class="check"><input type="checkbox" data-s="${k}" ${s[k] ? 'checked' : ''}> ${esc(t(label))}</label>`;
  view.innerHTML = `<h1 style="margin-bottom:12px">${esc(t('settings'))}</h1>
    <div class="card"><h2 style="margin-bottom:10px">${esc(t('company'))} & ${esc(t('policies'))}</h2>
      <label class="f"><span>${esc(t('company_name'))}</span><input type="text" data-s="company_name" value="${esc(s.company_name)}"></label>
      <div class="grid two">${num('late_grace_min', 'late_grace')}${num('early_grace_min', 'early_grace')}${num('over_grace_min', 'over_grace')}${num('clock_in_early_min', 'clock_early')}
        ${num('default_break_minutes', 'default_break')}${num('hours_per_day', 'hours_per_day')}${num('emergency_doc_days', 'emergency_doc_days')}${num('forgot_clockout_min', 'forgot_min')}${num('shift_reminder_min', 'reminder_min')}
        <label class="f"><span>${esc(t('geo_mode'))}</span><select data-s="geo_mode">${[['off', 'geo_off'], ['flag', 'geo_flag_opt'], ['require', 'geo_require']].map(([v, l]) => `<option value="${v}" ${s.geo_mode === v ? 'selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label></div>
      ${bool('leave_enabled', 'leave_enabled')}${bool('default_break_paid', 'default_break_paid')}${bool('unassign_on_leave', 'unassign_on_leave')}${bool('allow_off_schedule_clock', 'allow_off_schedule')}${bool('allow_signup', 'allow_signup')}
      <button class="btn primary" id="saveS" style="margin-top:8px">${esc(t('save'))}</button></div>
    <div class="card"><div class="card-h"><h2>${esc(t('branches'))}</h2><button class="btn sm" data-addb>+ ${esc(t('add'))}</button></div><ul class="list">${branches.map(b => `<li class="row between clickable" data-b="${b.id}"><span><b>${esc(b.name)}</b> ${b.active ? '' : `<span class="badge">${esc(t('inactive'))}</span>`}<br><span class="muted small">${esc(b.timezone)} · ${b.lat ?? '—'}, ${b.lng ?? '—'} · ${b.radius_m} m</span></span><span>›</span></li>`).join('')}</ul></div>
    <div class="card"><div class="card-h"><h2>${esc(t('positions'))}</h2><button class="btn sm" data-addp>+ ${esc(t('add'))}</button></div><ul class="list">${positions.map(p => `<li class="row between clickable" data-p="${p.id}"><span><span class="badge" style="background:${esc(p.color)};color:#fff">●</span> ${esc(p.name)} ${p.active ? '' : `<span class="badge">${esc(t('inactive'))}</span>`}</span><span>›</span></li>`).join('')}</ul></div>
    <div class="card"><div class="card-h"><h2>${esc(t('leave_types'))}</h2><button class="btn sm" data-addl>+ ${esc(t('add'))}</button></div><div class="tiny muted" style="margin-bottom:6px">${esc(t('quota_note'))}</div><ul class="list">${lts.map(l => `<li class="row between clickable" data-l="${l.id}"><span><span class="badge" style="background:${esc(l.color)};color:#fff">●</span> ${esc(l.name_th)} / ${esc(l.name_en)}<br><span class="muted small">${esc(t('default_quota'))}: ${l.default_quota_days ?? '—'} · ${l.paid ? esc(t('paid')) : '$0'}${l.requires_doc ? ' · 📎' : ''}${l.active ? '' : ' · ' + esc(t('inactive'))}</span></span><span>›</span></li>`).join('')}</ul></div>
    <div class="card"><h2 style="margin-bottom:8px">${esc(t('audit'))}</h2><div class="table-wrap" style="max-height:360px"><table class="data"><thead><tr><th>${esc(t('when'))}</th><th>${esc(t('actor'))}</th><th>${esc(t('action'))}</th><th>${esc(t('type'))}</th><th>#</th></tr></thead>
      <tbody>${audit.map(a => `<tr><td>${fmtDateTime(a.created_at)}</td><td>${esc(a.actor_name || 'system')}</td><td>${esc(a.action)}</td><td>${esc(a.entity)}</td><td>${a.entity_id ?? ''}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><h2 style="margin-bottom:8px">🗂️ ${esc(t('data_mgmt'))}</h2>
      <p class="small">${esc(t('clear_data_desc'))}</p><button class="btn bad" id="clearD">🧹 ${esc(t('clear_data'))}</button>
      ${S.boot.settings.demo_reset ? `<p class="small muted" style="margin-top:14px">${esc(t('reset_demo_desc'))}</p><button class="btn" id="reset">↺ ${esc(t('reset_demo'))}</button>` : ''}</div>`;
  $('#saveS').onclick = async e => {
    const body = {}; $$('[data-s]', view).forEach(i => { body[i.dataset.s] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? +i.value : i.value; });
    await act(e.currentTarget, () => api('/admin/settings', { method: 'PUT', body }), t('done_ok')); S.boot = null; render();
  };
  const field = (id, label, val, type = 'text') => `<label class="f"><span>${esc(t(label))}</span><input type="${type}" id="${id}" value="${esc(val ?? '')}" ${type === 'number' ? 'step="any"' : ''}></label>`;
  const branchModal = b => modal({ title: t('branch'), html: `${field('bn', 'name', b && b.name)}<label class="f"><span>${esc(t('timezone'))}</span><input type="text" id="btz" list="tzl" value="${esc((b && b.timezone) || 'Asia/Bangkok')}"><datalist id="tzl">${TZ_LIST.map(z => `<option value="${z}">`).join('')}</datalist></label>
      ${field('ba', 'address', b && b.address)}<div class="grid two">${field('blat', 'lat', b && b.lat, 'number')}${field('blng', 'lng', b && b.lng, 'number')}</div>${field('br', 'radius', (b && b.radius_m) || 200, 'number')}
      <label class="check"><input type="checkbox" id="bac" ${!b || b.active ? 'checked' : ''}> ${esc(t('active'))}</label>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('save'), cls: 'primary', onClick: async ctx => { const body = { name: $('#bn', ctx.el).value, timezone: $('#btz', ctx.el).value, address: $('#ba', ctx.el).value, lat: $('#blat', ctx.el).value, lng: $('#blng', ctx.el).value, radius_m: +$('#br', ctx.el).value, active: $('#bac', ctx.el).checked };
      if (b) await api(`/admin/branches/${b.id}`, { method: 'PUT', body }); else await api('/admin/branches', { method: 'POST', body }); S.boot = null; setTimeout(render, 0); } }, ...(b ? [{ label: '🗑 ' + t('delete'), cls: 'ghost', onClick: async () => { if (!(await confirmBox(t('delete_confirm'), { danger: true }))) return false; await api(`/admin/branches/${b.id}`, { method: 'DELETE', body: {} }); toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(render, 0); } }] : [])] });
  const posModal = p => modal({ title: t('position'), html: `${field('pn', 'name', p && p.name)}${field('pc', 'color', (p && p.color) || '#4f6bed', 'color')}<label class="check"><input type="checkbox" id="pac" ${!p || p.active ? 'checked' : ''}> ${esc(t('active'))}</label>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('save'), cls: 'primary', onClick: async ctx => { const body = { name: $('#pn', ctx.el).value, color: $('#pc', ctx.el).value, active: $('#pac', ctx.el).checked };
      if (p) await api(`/admin/positions/${p.id}`, { method: 'PUT', body }); else await api('/admin/positions', { method: 'POST', body }); S.boot = null; setTimeout(render, 0); } }, ...(p ? [{ label: '🗑 ' + t('delete'), cls: 'ghost', onClick: async () => { if (!(await confirmBox(t('delete_confirm'), { danger: true }))) return false; await api(`/admin/positions/${p.id}`, { method: 'DELETE', body: {} }); toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(render, 0); } }] : [])] });
  const ltModal = l => modal({ title: t('leave_type'), html: `<div class="grid two">${field('lth', 'name_th', l && l.name_th)}${field('len', 'name_en', l && l.name_en)}</div>${field('lq', 'default_quota', l && l.default_quota_days, 'number')}${field('lc', 'color', (l && l.color) || '#22a06b', 'color')}
      <label class="check"><input type="checkbox" id="lp" ${!l || l.paid ? 'checked' : ''}> ${esc(t('paid'))}</label><label class="check"><input type="checkbox" id="ld" ${l && l.requires_doc ? 'checked' : ''}> ${esc(t('requires_doc'))}</label><label class="check"><input type="checkbox" id="la" ${!l || l.active ? 'checked' : ''}> ${esc(t('active'))}</label>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('save'), cls: 'primary', onClick: async ctx => { const body = { name_th: $('#lth', ctx.el).value, name_en: $('#len', ctx.el).value, default_quota_days: $('#lq', ctx.el).value, color: $('#lc', ctx.el).value, paid: $('#lp', ctx.el).checked, requires_doc: $('#ld', ctx.el).checked, active: $('#la', ctx.el).checked };
      if (l) await api(`/admin/leave-types/${l.id}`, { method: 'PUT', body }); else await api('/admin/leave-types', { method: 'POST', body }); S.boot = null; setTimeout(render, 0); } }, ...(l ? [{ label: '🗑 ' + t('delete'), cls: 'ghost', onClick: async () => { if (!(await confirmBox(t('delete_confirm'), { danger: true }))) return false; await api(`/admin/leave-types/${l.id}`, { method: 'DELETE', body: {} }); toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(render, 0); } }] : [])] });
  $('[data-addb]', view).onclick = () => branchModal(null); $('[data-addp]', view).onclick = () => posModal(null); $('[data-addl]', view).onclick = () => ltModal(null);
  $$('[data-b]', view).forEach(li => li.onclick = () => branchModal(branches.find(b => b.id === +li.dataset.b)));
  $$('[data-p]', view).forEach(li => li.onclick = () => posModal(positions.find(p => p.id === +li.dataset.p)));
  $$('[data-l]', view).forEach(li => li.onclick = () => ltModal(lts.find(l => l.id === +li.dataset.l)));
  $('#clearD').onclick = () => modal({
    title: t('clear_data'),
    html: `<div class="alert bad small">${esc(t('clear_data_warn', { name: S.boot.me.name }))}</div>
      <label class="check"><input type="checkbox" id="cks" checked> ${esc(t('keep_setup'))}</label>
      <label class="f" style="margin-top:10px"><span>${esc(t('type_delete'))}</span><input type="text" id="cdc" autocomplete="off" placeholder="DELETE"></label>`,
    actions: [{ label: t('cancel'), value: null }, { label: t('clear_data'), cls: 'bad', onClick: async ctx => {
      await api('/admin/clear-data', { method: 'POST', body: { confirm: $('#cdc', ctx.el).value, keep_setup: $('#cks', ctx.el).checked } });
      toast(t('done_ok'), 'ok'); S.boot = null; setTimeout(() => go('#/settings'), 0);
    } }],
  });
  if ($('#reset')) $('#reset').onclick = async e => { if (!(await confirmBox(t('reset_confirm'), { danger: true }))) return; await act(e.currentTarget, () => api('/admin/reset-demo', { method: 'POST', body: {} }), t('done_ok')); S.boot = null; go('#/login'); };
}, { admin: true, nav: '/more' });
