// e2e 전용 가짜 저장소: 공유 모드(firebase)처럼 동작하지만 메모리의 가상 데이터만 사용한다.
// 실제 Firebase에 접속하지 않는다. 테스트가 window.__fake 로 계정 상태를 바꿀 수 있다.
export const vapidKey = '';
export const mode = 'firebase';
const subs = {};
const data = {
  members: [
    { id: 'm1', name: '가상성도1', kind: '농인', status: '출석', group: '1구역', comm: ['수어'] },
    { id: 'm2', name: '가상성도2', kind: '농인', status: '출석', group: '2구역', comm: ['문자'] },
    { id: 'v1', name: '가상봉사자', kind: '봉사자', status: '출석', comm: [] },
  ],
  attendance: [{ id: 'a1', date: '2026-12-13', service: '주일예배', present: ['m1'], guests: 1 }],
  visits: [{ id: 'vi1', memberId: 'm1', date: '2026-12-10', kind: '심방', content: '가상 내용' }],
  events: [], roles: [], sundays: [], courses: [], minutes: [], config: [], library: [], audit: [],
  allowed: [
    { id: 'admin@example.test', name: '가상관리자', roles: ['admin'], enabled: true },
    { id: 'viewer@example.test', name: '가상열람자' },
  ],
};
const cfg = JSON.parse(localStorage.getItem('e2e_user') || '{"email":"admin@example.test","roles":["admin"]}');
let selfCb = null;
export const log = [];
const emit = (c) => (subs[c] || []).forEach((f) => f(data[c].map((x) => ({ ...x }))));
export function newId() { return Math.random().toString(36).slice(2, 12); }
export async function init() {
  if (cfg.state === 'needLogin') return { needLogin: true };
  if (cfg.state === 'denied') return { denied: true, user: { email: cfg.email } };
  if (cfg.state === 'disabled') return { disabled: true, user: { email: cfg.email } };
  if (cfg.state === 'error') return { error: '서버에 연결할 수 없습니다', user: { email: cfg.email } };
  return { user: { email: cfg.email, uid: 'u', name: '가상 사용자', roles: cfg.roles, enabled: true, memberId: cfg.memberId || '' } };
}
export function subscribe(c, cb, onErr) {
  log.push(['subscribe', c]);
  if ((cfg.failCols || []).includes(c)) { setTimeout(() => onErr?.({ code: 'permission-denied' })); return () => {}; }
  (subs[c] ||= []).push(cb);
  cb(data[c].map((x) => ({ ...x })));
  return () => { log.push(['unsubscribe', c]); subs[c] = subs[c].filter((f) => f !== cb); };
}
export async function add(c, o) { const id = newId(); data[c].push({ ...o, id }); emit(c); return id; }
export async function set(c, id, o) { data[c] = data[c].filter((x) => x.id !== id); data[c].push({ ...o, id }); emit(c); }
export async function update(c, id, p) { const x = data[c].find((y) => y.id === id); Object.assign(x, p); emit(c); }
export async function remove(c, id) { data[c] = data[c].filter((x) => x.id !== id); emit(c); }
let txCount = 0;
let failNext = 0;
export async function transaction(c, id, fn) {
  txCount++;
  await new Promise((r) => setTimeout(r, 150)); // 서버 왕복 흉내
  if (failNext > 0) { failNext--; const e = new Error('unavailable'); e.code = 'unavailable'; throw e; }
  const cur = data[c].find((x) => x.id === id);
  const next = await fn(cur ? { ...cur } : null);
  if (next) await set(c, id, next);
  return next;
}
export function watchSelf(cb) { selfCb = cb; return () => { selfCb = null; }; }
export async function audit(type, col, docId, fields = []) { data.audit.push({ type, col, docId: String(docId), fields }); }
export async function signIn() {}
export async function signOut() { location.reload(); }
export const pushToken = () => Promise.reject(new Error('테스트'));
export const dropPushToken = () => {};
window.__fake = {
  data, log, setSelf: (acct) => selfCb?.(acct),
  get txCount() { return txCount; }, failOnce() { failNext = 1; },
  /** 다른 기기에서 바꾼 것처럼: 화면에는 알리지 않고 서버 값만 바꿈 */
  patchSilently(c, id, patch) { const x = data[c].find((y) => y.id === id); if (x) Object.assign(x, patch); else data[c].push({ ...patch, id }); },
  emit,
};
export async function recentAudit(n = 100) { return [...data.audit].reverse().slice(0, n).map((a) => ({ ...a, by: cfg.email, at: Date.now() })); }
