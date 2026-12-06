'use strict';
// Timezone helpers built on Intl (handles DST, e.g. Australia/Sydney).
const dtfCache = new Map();
function dtf(tz) {
  if (!dtfCache.has(tz)) {
    dtfCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return dtfCache.get(tz);
}
function parts(ms, tz) {
  const p = {};
  for (const x of dtf(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}
function offsetMs(ms, tz) {
  const p = parts(ms, tz);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}
function isValidTz(tz) { try { dtf(tz); return true; } catch { return false; } }

/** Local wall-clock date+time in tz -> UTC ISO string. */
function zonedToUtc(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const o1 = offsetMs(guess, tz);
  let t = guess - o1;
  const o2 = offsetMs(t, tz);
  if (o2 !== o1) t = guess - o2;
  return new Date(t).toISOString();
}
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
/** UTC ISO -> { date, time, weekday } in tz */
function utcToZoned(iso, tz) {
  const p = parts(new Date(iso).getTime(), tz);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: WD[p.weekday] };
}
function todayIn(tz, now = Date.now()) { return utcToZoned(new Date(now).toISOString(), tz).date; }
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function weekday(date) { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
function startOfWeek(date) { const wd = weekday(date); return addDays(date, -((wd + 6) % 7)); } // Monday
function daysBetween(a, b) { // inclusive count
  const [y1, m1, d1] = a.split('-').map(Number); const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000) + 1;
}
/** Build UTC range for a shift; end <= start means it crosses midnight. */
function shiftRange(date, start, end, tz) {
  const start_utc = zonedToUtc(date, start, tz);
  const endDate = end <= start ? addDays(date, 1) : date;
  const end_utc = zonedToUtc(endDate, end, tz);
  return { start_utc, end_utc };
}
const minutes = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);
const nowIso = () => new Date().toISOString();
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

module.exports = { zonedToUtc, utcToZoned, todayIn, addDays, weekday, startOfWeek, daysBetween, shiftRange, minutes, nowIso, isDate, isTime, isValidTz };
