export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
export const today = () => ymd(new Date());
export const addDays = (s, n) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};

const WD = '일월화수목금토';
export const weekday = (s) => WD[parse(s).getDay()];

/** 오늘이거나 그 이전의 가장 가까운 주일 */
export const lastSunday = (s = today()) => addDays(s, -parse(s).getDay());
/** 오늘이거나 그 이후의 가장 가까운 주일 */
export const nextSunday = (s = today()) => addDays(s, (7 - parse(s).getDay()) % 7);

export const fmt = (s) => {
  if (!s) return '';
  const d = parse(s);
  return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`;
};
export const fmtLong = (s) => {
  if (!s) return '';
  const d = parse(s);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
};

export const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || '');
export const byName = (a, b) => (a.name || '').localeCompare(b.name || '', 'ko');

export function sundaysOfMonth(y, m) {
  const out = [];
  const d = new Date(y, m - 1, 1);
  d.setDate(1 + ((7 - d.getDay()) % 7));
  while (d.getMonth() === m - 1) {
    out.push(ymd(d));
    d.setDate(d.getDate() + 7);
  }
  return out;
}

/** 이벤트가 특정 날짜에 걸쳐 있는지 */
export const onDay = (ev, day) => (ev.endDate && ev.endDate > ev.date ? ev.date <= day && day <= ev.endDate : ev.date === day);
