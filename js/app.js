import * as store from './store.js';
import { ROLES, ROLE_LABEL, rolesOf, isEnabled, can, readableCols, canView, keepsAdmin } from './permissions.js';
import { serviceKey, findSession, mergeAttendance, duplicateReport } from './attendance.js';
import { splitNames, labelOf, resolveMany, displayNames, isMine, doubleBooked, linkReport, readiness } from './people.js';
import { makeBackup, readBackup, previewImport, writesFor, BACKUP_COLS } from './backup.js';
import { PRESET_2027 } from './presets/2027.js';
import { checkBulkFiles } from './files.js';
import { normEvent, normCats } from './categories.js';
import { weeklyItems, exKey, WED_ROLES, isWedRole, dutyText } from './weekly.js';
import { ABSENCE_DEFAULT, sundaySessions, absenceStreak, effectiveStatus } from './absence.js';
import { PRAISE_KINDS, verseRef, itemText, itemLabel, matchItem, usageList, usageStats, safeUrl } from './praise.js';
const PRESETS = [PRESET_2027];
import {
  esc, today, fmt, fmtLong, parse, addDays, lastSunday, nextSunday, byDate, byName,
  sundaysOfMonth, onDay, pad, weekday, ymd,
} from './util.js';

/* ================= 상수 ================= */
const MEMBER_STATUS = ['출석', '새가족', '장기결석', '이사·전출', '기타'];
const CLUBS = ['봉사회', '어머니회', '은장회', '청년회'];
const KINDS = ['농인', '봉사자'];
const isDeaf = (m) => (m.kind || '농인') === '농인';
const COMM = ['수어', '구화', '필담', '문자', '영상통화'];
const VISIT_KINDS = ['심방', '상담', '전화', '문자·영상', '기타'];
const EVENT_CATS = ['농인선교부', '농인선교부 정기', '수어교육', '교회', '총회', '교회집회', '전국 농선부', '예배', '행사', '교육', '회의', '공지', '기타'];
/** 예전 이름 → 새 이름 (예전 출석 기록도 새 이름으로 보임) */
const OLD_SERVICE = { 주일예배: '주일 말씀', 오후예배: '오후 교제' };
const SERVICES = ['주일 말씀', '오후 교제', '수요말씀', '봉사자 교제', '수어교육', '기타'];
const DEFAULT_ROLES = ['통역', '찬송', '암송', '설교', '광고'];
const COLS = ['members', 'attendance', 'visits', 'events', 'roles', 'sundays', 'courses', 'minutes', 'config', 'library'];

/* ================= 상태 ================= */
const S = { members: [], attendance: [], visits: [], events: [], roles: [], sundays: [], courses: [], minutes: [], config: [], library: [], allowed: [] };
let user = null;
/** 서버에서 받은 그대로(삭제 표시 포함) — 백업용 */
const RAW = {};
/** 휴지통(논리 삭제) — 성도·출석 */
const TRASH = { members: [], attendance: [] };
/** 저장 + 변경 이력(종류·문서 ID·바뀐 항목 이름만, 내용은 남기지 않음) */
/** 이력을 남기지 않는 컬렉션: 알림 등록(문서 ID가 기기 토큰) */
const NO_AUDIT = new Set(['pushSubs']);
const db = {
  async add(c, obj) { const id = await store.add(c, obj); if (!NO_AUDIT.has(c)) store.audit(`${c}.create`, c, id, Object.keys(obj)); return id; },
  async set(c, id, obj) { await store.set(c, id, obj); if (!NO_AUDIT.has(c)) store.audit(`${c}.set`, c, id, Object.keys(obj)); },
  async update(c, id, patch, type) { await store.update(c, id, patch); if (!NO_AUDIT.has(c)) store.audit(type || `${c}.update`, c, id, Object.keys(patch)); },
  async remove(c, id) { await store.remove(c, id); if (!NO_AUDIT.has(c)) store.audit(`${c}.delete`, c, id); },
};
const ui = {
  memberSearch: '',
  memberStatus: '전체',
  memberKind: '전체',
  att: null, // { date, service, present:Set, guests, note, id }
  sched: { catOpen: (() => { try { return !!localStorage.getItem('dm_ui_catopen'); } catch { return false; } })(), only: loadCats(), view: 'month', y: new Date().getFullYear(), m: new Date().getMonth() + 1, sel: today() },
  roles: { y: parse(nextSunday()).getFullYear(), m: parse(nextSunday()).getMonth() + 1 }, // 다음 주일이 있는 달 (월말엔 다음 달)
  stats: { weeks: 12, service: '주일 말씀' },
  home: { next: false },
  praise: { kind: '찬송', q: '', ry: 0 },
};

function loadCats() {
  try { return new Set(normCats(JSON.parse(localStorage.getItem('dm_ui_cats') || '[]'))); } catch { return new Set(); }
}
function saveCats() {
  try { localStorage.setItem('dm_ui_cats', JSON.stringify([...ui.sched.only])); } catch { /* 저장 못 해도 동작 */ }
}

const $main = document.getElementById('main');
const $modal = document.getElementById('modal');
/* 큰 글씨 모드: 기기별 설정(개인정보 아님) */
const LARGE_KEY = 'dm.largeText';
const largeText = () => { try { return localStorage.getItem(LARGE_KEY) === '1'; } catch { return false; } };
function setLargeText(on) {
  try { on ? localStorage.setItem(LARGE_KEY, '1') : localStorage.removeItem(LARGE_KEY); } catch { /* 저장 불가 기기 */ }
  document.documentElement.classList.toggle('large', on);
}
document.documentElement.classList.toggle('large', largeText());
const $title = document.getElementById('title');

const memberById = (id) => S.members.find((m) => m.id === id) || TRASH.members.find((m) => m.id === id);
const memberName = (id) => memberById(id)?.name || '(삭제된 성도)';
/** 삭제된 성도 포함 (ID → 현재 이름) */
const allMembers = () => [...S.members, ...TRASH.members];
/** 담당자 입력 목록: 동명이인은 "이름 · 구역"으로 구별 */
const memberOptions = () => [...S.members].sort(byName).map((m) => labelOf(m, S.members));
/** 저장된 이름·ID → 입력란에 보여 줄 값 (ID가 있으면 구별 가능한 표시 이름) */
const toInput = (names, ids) => (names || []).map((n, i) => { const m = ids?.[i] && memberById(ids[i]); return m ? labelOf(m, S.members) : n; }).join(', ');
const shown = (text, ids) => displayNames(splitNames(text), ids, allMembers());
const cancelled = () => Object.assign(new Error('취소'), { cancel: true });
/** 동명이인이 있으면 확인 */
async function confirmPeople(rm) {
  if (rm.ambiguous.length && !await ask(`동명이인이 있습니다: ${rm.ambiguous.join(', ')}\n목록에서 '이름 · 구역'으로 고르면 정확히 연결됩니다.\n이대로(연결 미확정) 저장할까요?`, '그대로 저장')) throw cancelled();
}
/** 내 성도 명단 항목 (관리자가 계정에 연결) */
const me = () => (user?.memberId ? memberById(user.memberId) : null);
const roleTypes = () => {
  const c = S.config.find((x) => x.key === 'roleTypes');
  return c?.value?.length ? c.value : DEFAULT_ROLES;
};
/* 맡는 봉사 분야: 봉사자 프로필에 체크 → 사람 고를 때 그 분야 사람을 먼저 */
const SERVE_EXTRA = ['통역', '말씀준비', '수송 운전'];
const serveAreas = () => [...new Set([...roleTypes(), ...(tpl().worshipOrder || []), ...SERVE_EXTRA])].filter(Boolean);
const servesOf = (m) => (Array.isArray(m?.serves) ? m.serves : []);
/** 사람 고르기 목록(datalist): 그 분야를 맡는 사람 먼저, 표시 '★ 분야' */
function peopleFor(area, valueOf = (m) => labelOf(m, S.members)) {
  const ms = [...S.members].sort(byName);
  const fits = (m) => servesOf(m).includes(area) || (area === '통역' && (m.position || '').includes('통역'));
  return [...ms.filter(fits).map((m) => ({ value: valueOf(m), label: `★ ${area}` })), ...ms.filter((m) => !fits(m)).map((m) => ({ value: valueOf(m) }))];
}
const dlOptions = (opts) => opts.map((o) => (typeof o === 'string' ? `<option value="${esc(o)}">` : `<option value="${esc(o.value)}"${o.label ? ` label="${esc(o.label)}"` : ''}>`)).join('');
/* ---- 장기결석 자동 표시: 저장된 상태는 그대로, 화면에서만 (config 'absence': { weeks }) ---- */
const absenceWeeks = () => { const v = S.config.find((x) => x.key === 'absence')?.value?.weeks; return v == null ? ABSENCE_DEFAULT : Number(v) || 0; };
let absCache = null;
function absenceInfo(m) {
  if (!absCache || absCache.att !== S.attendance || absCache.cfg !== S.config || absCache.day !== today()) {
    absCache = { att: S.attendance, cfg: S.config, day: today(), ss: sundaySessions(S.attendance, today()), map: new Map() };
  }
  const key = `${m.id}|${m.status === '새가족' ? m.registered || '' : ''}|${m.status || ''}`;
  if (!absCache.map.has(key)) {
    const streak = absenceStreak(m, absCache.ss);
    absCache.map.set(key, { ...streak, ...effectiveStatus(m, streak, absenceWeeks()) });
  }
  return absCache.map.get(key);
}
/** 화면에 보일 상태 (자동 장기결석 포함) */
const statusOf = (m) => absenceInfo(m).status;
const statusChip = (m, hideNormal = false) => {
  const a = absenceInfo(m);
  if (hideNormal && a.status === '출석') return '';
  return a.auto ? `<span class="chip st-장기결석" title="최근 주일 ${a.n}주 연속 결석 (자동)">장기결석 · 자동</span>` : chip(a.status, 'st-' + a.status);
};
/** 홈: 장기결석 성도 명단 (자동 + 직접 정한 장기결석) */
function longAbsenceCard() {
  if (!can(user, 'attendance.read')) return '';
  const w = absenceWeeks();
  const sessions = absenceInfo({ id: '' }) && absCache.ss.length;
  const list = S.members.filter((m) => m.status !== '이사·전출' && statusOf(m) === '장기결석')
    .map((m) => ({ m, a: absenceInfo(m) })).sort((x, y) => y.a.n - x.a.n || byName(x.m, y.m));
  const note = w && sessions < w ? `<p class="small muted">주일 출석 기록이 아직 ${sessions}번뿐이라, ${w}번 이상 쌓이면 자동으로 찾습니다.</p>` : '';
  if (!list.length && !note) return '';
  return `<section class="card">
    <div class="card-head"><h2>🚨 장기결석 ${list.length}명</h2><a href="#/members" class="more" data-act="showLongAbsent">성도 목록</a></div>
    ${list.length ? `<ul class="list compact">${list.slice(0, 15).map(({ m, a }) => `<li class="row tap"><a href="#/member/${m.id}" class="grow">
      <b>${esc(m.name)}</b> ${isDeaf(m) ? '' : chip('봉사자', 'vol')}
      <span class="small muted">${a.auto ? `${a.n}주 연속 결석${a.last ? ` · 마지막 출석 ${fmt(a.last)}` : ' · 출석 기록 없음'}` : '직접 지정'}</span></a></li>`).join('')}</ul>
      ${list.length > 15 ? `<p class="small muted">외 ${list.length - 15}명</p>` : ''}` : ''}
    ${note}
    ${w ? '' : '<p class="small muted">자동 찾기가 꺼져 있습니다 (설정 → 장기결석 기준).</p>'}
  </section>`;
}
const activeMembers = () =>
  S.members.filter((m) => !['이사·전출'].includes(m.status)).sort(byName);

/* ================= 시작 ================= */
async function boot() {
  let r;
  try {
    r = await store.init();
  } catch (e) {
    $main.innerHTML = `<div class="card"><h2>연결 오류</h2><p>${esc(e.message)}</p></div>`;
    return;
  }
  if (r.needLogin) return renderLogin();
  if (r.denied) return renderDenied(r.user);
  if (r.disabled) return renderDisabled(r.user);
  if (r.error) return renderConnError(r.error);
  user = r.user;
  startSubs();
  // 내 계정 문서가 바뀌면(권한 회수·중지·역할 변경) 즉시 반영
  store.watchSelf((acct) => {
    if (!user || user.local) return;
    if (!acct || !isEnabled(acct)) return revoke(acct ? 'disabled' : 'denied');
    const next = rolesOf(acct);
    if ((acct.memberId || '') !== (user.memberId || '')) { user = { ...user, memberId: acct.memberId || '' }; scheduleRender(); }
    if (next.join() !== rolesOf(user).join()) {
      user = { ...user, roles: next, name: acct.name || user.name };
      stopSubs();
      startSubs();
      toast('권한이 바뀌어 화면을 새로 불러왔습니다');
    }
  });
  window.addEventListener('hashchange', () => { closeModal(); render(); window.scrollTo(0, 0); });
  document.body.classList.remove('loading');
  render();
  if (window.DEMO && store.mode === 'local' && !S.members.length) {
    await sampleData(true);
    for (const e of PRESET_2027.events) await db.set('events', e.id, e);
  }
}

/* ---- 구독: 권한상 읽을 수 있는 컬렉션만 ---- */
let unsubs = [];
const loadState = { failed: new Set() };
function startSubs() {
  const cols = readableCols(user, store.mode === 'firebase' ? [...COLS, 'allowed'] : COLS);
  loadState.failed.clear();
  unsubs = cols.map((c) => store.subscribe(c, (rows) => {
    loadState.failed.delete(c);
    RAW[c] = rows;
    if (c === 'attendance') rows = rows.map((a) => (OLD_SERVICE[a.service] ? { ...a, service: OLD_SERVICE[a.service] } : a));
    if (c === 'events') rows = rows.map(normEvent); // 예전 분류 → 총회 / 교회집회 (js/categories.js)
    if (TRASH[c]) { TRASH[c] = rows.filter((x) => x.deleted); rows = rows.filter((x) => !x.deleted); }
    S[c] = rows;
    scheduleRender();
  }, (err) => {
    loadState.failed.add(c);
    console.warn('구독 실패', c, err?.code || '');
    scheduleRender();
  }));
}
function stopSubs() {
  unsubs.forEach((u) => { try { if (typeof u === 'function') u(); } catch { /* 무시 */ } });
  unsubs = [];
  Object.keys(S).forEach((k) => { S[k] = []; });
  Object.keys(RAW).forEach((k) => { delete RAW[k]; });
  TRASH.members = []; TRASH.attendance = [];
}
/** 접근 회수: 구독 해제, 메모리의 데이터 지움, 안내 화면 */
function revoke(kind) {
  stopSubs();
  ui.att = null;
  ui.bulk = null;
  closeModal();
  const u = user;
  user = null;
  document.body.classList.add('bare');
  if (kind === 'disabled') renderDisabled(u); else renderDenied(u);
}

function renderLogin() {
  document.body.classList.add('bare');
  $main.innerHTML = `
    <div class="login">
      <div class="logo">🤟</div>
      <h1>대구교회 농인선교부</h1>
      <p>등록된 봉사자만 사용할 수 있습니다.</p>
      <button class="primary big" data-act="signin">Google 계정으로 로그인</button>
      <p class="help">로그인이 안 되면 선교부 담당자에게 문의하세요.</p>
    </div>`;
}
function renderDenied(u) {
  document.body.classList.add('bare');
  $main.innerHTML = `
    <div class="login">
      <div class="logo">🔒</div>
      <h1>아직 등록되지 않은 계정입니다</h1>
      <p><b>${esc(u?.email)}</b></p>
      <p>선교부 담당자에게 이 이메일을 봉사자로 등록해 달라고 요청하세요.</p>
      <button class="ghost" data-act="signout">다른 계정으로 로그인</button>
    </div>`;
}

function renderDisabled(u) {
  document.body.classList.add('bare');
  $main.innerHTML = `
    <div class="login">
      <div class="logo">⏸️</div>
      <h1>사용이 중지된 계정입니다</h1>
      <p><b>${esc(u?.email || '')}</b></p>
      <p>다시 사용하려면 선교부 관리자에게 문의하세요.</p>
      <button class="ghost" data-act="signout">로그아웃</button>
    </div>`;
}
function renderConnError(msg) {
  document.body.classList.add('bare');
  $main.innerHTML = `
    <div class="login">
      <div class="logo">📡</div>
      <h1>연결할 수 없습니다</h1>
      <p>${esc(msg)}</p>
      <button class="primary big" onclick="location.reload()">다시 시도</button>
      <button class="ghost" data-act="signout">로그아웃</button>
    </div>`;
}

let pending = false;
function scheduleRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; render(); });
}

/* ================= 라우터 ================= */
const VIEWS = {
  home: ['홈', viewHome],
  members: ['성도', viewMembers],
  member: ['성도 정보', viewMember],
  zones: ['구역편성', viewZones],
  visits: ['심방·상담', viewVisits],
  attendance: ['출석', viewAttendance],
  stats: ['출석 통계', viewStats],
  edu: ['수어교육', viewEdu],
  schedule: ['일정', viewSchedule],
  sunday: ['주일 순서', viewSunday],
  roles: ['역할표', viewRoles],
  transport: ['수송', viewTransport],
  praise: ['찬송·암송', viewPraise],
  settings: ['설정', viewSettings],
  notify: ['알림', viewNotify],
  minutes: ['회의록', viewMinutes],
  minute: ['회의록', viewMinute],
  photos: ['사진 넣기', viewPhotos],
};
const NAV_OF = { photos: 'members', minutes: 'schedule', minute: 'schedule', edu: 'schedule', zones: 'members', member: 'members', visits: 'members', stats: 'attendance', roles: 'sunday', transport: 'sunday', praise: 'sunday' };

function render() {
  if (!user) return;
  const [page = 'home', ...args] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  let [title, view] = VIEWS[page] || VIEWS.home;
  if (!canView(user, page)) [title, view] = ['권한 없음', viewNoAccess];
  $title.textContent = title;
  document.body.dataset.page = VIEWS[page] ? page : 'home';
  // 다시 그려도 가로로 밀어 둔 버튼 줄의 위치는 그대로
  const keep = Object.fromEntries([...$main.querySelectorAll('.filters')].map((f) => [f.getAttribute('aria-label'), f.scrollLeft]));
  $main.innerHTML = (store.mode === 'local' && page === 'home' ? localBanner() : '') + loadBanner() + view(...args.map(decodeURIComponent));
  $main.querySelectorAll('.filters').forEach((f) => { const x = keep[f.getAttribute('aria-label')]; if (x) f.scrollLeft = x; });
  document.querySelectorAll('nav.tabs a').forEach((a) =>
    a.classList.toggle('on', a.dataset.page === (NAV_OF[page] || page) || (!VIEWS[page] && a.dataset.page === 'home')));
  afterRender(page);
}

/** 분류 버튼이 한 줄을 넘을 때만 '더보기' 표시 */
function fitCats() {
  const w = document.querySelector('.catwrap');
  if (!w) return;
  const f = w.querySelector('.catf');
  w.classList.add('measure');
  const over = f.scrollWidth > f.clientWidth + 1;
  w.classList.remove('measure');
  w.classList.toggle('fits', !over && !w.classList.contains('open'));
  if (w.classList.contains('open')) w.classList.toggle('fits', [...f.children].every((c) => c.offsetTop === f.firstElementChild.offsetTop));
}
window.addEventListener('resize', () => fitCats());
const viewNoAccess = () => `<section class="card"><h2>🔒 권한이 없습니다</h2>
  <p>이 화면을 볼 권한이 없습니다. 필요하면 선교부 관리자에게 요청하세요.</p><a href="#/home" class="ghost">홈으로</a></section>`;
const loadBanner = () => (loadState.failed.size
  ? `<div class="banner warn" role="alert">일부 자료를 불러오지 못했습니다. 연결 상태를 확인하고 <button class="ghost small" onclick="location.reload()">다시 불러오기</button></div>` : '');

/** 버튼(data-act) → 필요한 권한. 화면 숨김은 편의일 뿐이며 실제 보호는 firestore.rules */
const ACT_PERM = {
  addMember: 'members.write', editMember: 'members.write',
  addVisit: 'visits.write', editVisit: 'visits.write', visitDone: 'visits.write',
  attToggle: 'attendance.write', attAll: 'attendance.write', attNone: 'attendance.write', attSave: 'attendance.write', attDelete: 'attendance.delete',
  addEvent: 'schedule.write', editEvent: 'schedule.write', addNotice: 'schedule.write', importPreset: 'schedule.write', removePreset: 'schedule.write',
  bulkCancel: 'schedule.write', bulkSave: 'members.write', absenceWeeks: 'members.write', restoreWeekly: 'schedule.write', addLibrary: 'schedule.write', editLibrary: 'schedule.write', addFromUsage: 'schedule.write', editRotation: 'schedule.write', applyRotation: 'schedule.write',
  addCourse: 'schedule.write', editCourse: 'schedule.write', editSession: 'schedule.write', reschedCourse: 'schedule.write', courseLearners: 'schedule.write',
  editWeekly: 'schedule.write', addMinute: 'schedule.write', editMinute: 'schedule.write', toggleTodo: 'minutes.todo',
  addRole: 'schedule.write', editRoleCell: 'schedule.write', editSunday: 'schedule.write', editTemplate: 'schedule.write',
  editOrg: 'schedule.write', editRoleTypes: 'schedule.write',
  editTransport: 'transport.write', editTransportCfg: 'transport.write',
  addAllowed: 'accounts.manage', removeAllowed: 'accounts.manage', editAccount: 'accounts.manage', toggleAccount: 'accounts.manage',
  exportData: 'backup', showAudit: 'audit.read', restoreMember: 'members.write', restoreAtt: 'attendance.delete', linkPeople: 'schedule.write',
};
const actAllowed = (act) => !ACT_PERM[act] || can(user, ACT_PERM[act]);
/** 권한 없는 버튼 숨기기, 권한 없는 화면 링크 숨기기 */
function applyPerms(root = document) {
  root.querySelectorAll('[data-act]').forEach((el) => {
    if (actAllowed(el.dataset.act)) return;
    if (el.tagName === 'BUTTON') el.hidden = true;
    else { el.removeAttribute('data-act'); el.classList.remove('tap'); }
  });
  root.querySelectorAll('[data-perm]').forEach((el) => { el.hidden = !can(user, el.dataset.perm); });
  // 키보드 이동: 버튼이 아닌 누르는 칸(카드·표 칸 등)도 Tab으로 가고 Enter/스페이스로 누름
  root.querySelectorAll('[data-act]:not(button):not(a[href]):not(input):not(select)').forEach((el) => {
    if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
    if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
  });
  root.querySelectorAll('label.btnlike').forEach((el) => { if (!el.hasAttribute('tabindex')) el.tabIndex = 0; });
  root.querySelectorAll('a[href^="#/"]').forEach((a) => {
    const pg = a.getAttribute('href').replace(/^#\/?/, '').split('/')[0];
    if (!canView(user, pg)) a.hidden = true;
  });
}
function afterRender(page) {
  applyPerms();
  if (page === 'schedule') fitCats();
  if (page === 'members') applyMemberFilter();
  if (page === 'praise') applyPraiseFilter();
  if (page === 'notify') { markNotifySeen(); loadDevId(); } else updateBell();
}

const localBanner = () => `
  <div class="banner">
    <b>체험 모드</b> · 데이터가 이 기기에만 저장됩니다.
    봉사자들과 함께 쓰려면 Firebase를 연결하세요 (설정 → 안내).
  </div>`;

/* ================= 공통 UI ================= */
const empty = (msg) => `<p class="empty">${esc(msg)}</p>`;
const chip = (t, cls = '') => `<span class="chip ${cls}">${esc(t)}</span>`;
const fab = (act, label = '추가') => `<button class="fab" data-act="${act}" aria-label="${label}">＋</button>`;

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

function fieldHtml(f, v) {
  const id = 'f_' + f.name;
  const req = f.required ? 'required' : '';
  const lab = `<label for="${id}">${esc(f.label)}${f.required ? ' <i>*</i>' : ''}</label>`;
  const val = v ?? f.default ?? '';
  switch (f.type) {
    case 'textarea':
      return `<div class="field full">${lab}<textarea id="${id}" name="${f.name}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(val)}</textarea></div>`;
    case 'select': {
      const opts = f.options.map((o) => (typeof o === 'string' ? { value: o, label: o || '선택 안 함' } : o));
      return `<div class="field">${lab}<select id="${id}" name="${f.name}" ${req}>${opts
        .map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(val) ? 'selected' : ''}>${esc(o.label)}</option>`)
        .join('')}</select></div>`;
    }
    case 'checks': {
      const arr = Array.isArray(val) ? val : [];
      const opts = f.options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
      return `<div class="field full"><span class="lab">${esc(f.label)}</span><div class="checks">${opts
        .map((o) => `<label class="check"><input type="checkbox" name="${f.name}" value="${esc(o.value)}" ${arr.includes(o.value) ? 'checked' : ''}><span>${esc(o.label)}</span></label>`)
        .join('')}</div>${f.help ? `<p class="muted small">${f.help}</p>` : ''}</div>`;
    }
    case 'datalist': {
      const lid = id + '_list';
      return `<div class="field">${lab}<input id="${id}" name="${f.name}" list="${lid}" value="${esc(val)}" ${req} autocomplete="off" placeholder="${esc(f.placeholder || '')}"><datalist id="${lid}">${dlOptions(f.options)}</datalist></div>`;
    }
    case 'photo':
      return `<div class="field full photo-field"><span class="lab">${esc(f.label)}</span>
        <div class="photo-edit">
          <div class="photo-prev">${val ? `<img src="${esc(val)}" alt="">` : '<span>사진 없음</span>'}</div>
          <div class="photo-btns">
            <label class="ghost small btnlike">📷 사진 고르기·찍기<input type="file" accept="image/*" data-photo hidden></label>
            <button type="button" class="ghost small" data-photo-del ${val ? '' : 'hidden'}>사진 지우기</button>
          </div>
        </div>
        <input type="hidden" name="${f.name}" value="${esc(val)}"></div>`;
    default:
      return `<div class="field">${lab}<input id="${id}" type="${f.type || 'text'}" name="${f.name}" value="${esc(val)}" ${req} placeholder="${esc(f.placeholder || '')}" ${f.type === 'tel' ? 'inputmode="tel"' : ''}></div>`;
  }
}

function openForm({ title, fields, values = {}, submitLabel = '저장', onSubmit, onDelete, deleteLabel = '삭제', deleteAsk = '정말 삭제할까요?', extra = null }) {
  $modal.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header><h2>${esc(title)}</h2><button type="button" class="icon" data-close aria-label="닫기">✕</button></header>
      <form novalidate>
        ${fields.map((f) => fieldHtml(f, values[f.name])).join('')}
        <div class="form-actions">
          ${onDelete ? `<button type="button" class="danger" data-del>${esc(deleteLabel)}</button>` : ''}
          ${extra ? `<button type="button" class="ghost" data-extra>${esc(extra.label)}</button>` : ''}
          <button type="submit" class="primary">${esc(submitLabel)}</button>
        </div>
      </form>
    </div>`;
  showModal();
  document.body.classList.add('modal-open');
  const form = $modal.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = {};
    for (const f of fields) {
      if (f.type === 'checks') data[f.name] = [...form.querySelectorAll(`[name="${f.name}"]:checked`)].map((x) => x.value);
      else data[f.name] = (form.elements[f.name]?.value ?? '').trim();
      if (f.required && !data[f.name]) {
        toast(`'${f.label}'을(를) 입력하세요`);
        form.elements[f.name]?.focus();
        return;
      }
    }
    try {
      await onSubmit(data);
      closeModal();
      toast('저장했습니다');
    } catch (err) {
      if (err?.cancel) return; // 사용자가 확인 창에서 취소 → 입력 화면 유지
      console.error(err);
      toast('저장 실패: ' + err.message);
    }
  });
  if (extra) $modal.querySelector('[data-extra]').addEventListener('click', async () => {
    if (extra.ask && !await ask(extra.ask)) return;
    try { await extra.run(); closeModal(); toast(`${extra.label} 했습니다`); } catch (err) { toast('실패: ' + err.message); }
  });
  if (onDelete) {
    $modal.querySelector('[data-del]').addEventListener('click', async () => {
      if (!await ask(deleteAsk)) return;
      try { await onDelete(); closeModal(); toast(deleteLabel.includes('삭제') ? '삭제했습니다' : `${deleteLabel} 했습니다`); } catch (err) { toast('삭제 실패: ' + err.message); }
    });
  }
  form.querySelectorAll('.photo-field').forEach(bindPhotoField);
  const first = form.querySelector('input:not([type=file]):not([type=hidden]),select,textarea');
  if (first && !('ontouchstart' in window)) first.focus();
}
/** 확인 창 (브라우저 confirm 대신: 앱 안에서도 동작) */
function ask(msg, okLabel = '확인') {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'ask';
    box.innerHTML = `<div class="ask-box" role="alertdialog" aria-modal="true"><p></p>
      <div class="form-actions"><button type="button" class="ghost" data-no>취소</button><button type="button" class="primary" data-yes></button></div></div>`;
    box.querySelector('p').textContent = msg;
    box.querySelector('[data-yes]').textContent = okLabel;
    const done = (v) => { box.remove(); resolve(v); };
    box.addEventListener('click', (e) => {
      if (e.target.closest('[data-yes]')) done(true);
      else if (e.target.closest('[data-no]') || e.target === box) done(false);
    });
    document.body.appendChild(box);
    box.querySelector('[data-yes]').focus();
  });
}

/** 성도 사진: 이름 첫 글자 대신 사진 */
function avatar(m, size = '') {
  const cls = `avatar ${size} ${isDeaf(m) ? '' : 'vol'}`;
  return m.photo ? `<div class="${cls} has-photo"><img src="${esc(m.photo)}" alt="${esc(m.name)} 사진" loading="lazy"></div>`
    : `<div class="${cls}">${esc((m.name || '?').slice(0, 1))}</div>`;
}
/** 사진을 정사각형 320px JPEG로 줄여서 저장 (약 20~40KB) */
function shrinkPhoto(file, size = 320) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = c.height = Math.min(size, s);
      c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 읽을 수 없습니다')); };
    img.src = url;
  });
}
function bindPhotoField(box) {
  const hidden = box.querySelector('input[type=hidden]');
  const prev = box.querySelector('.photo-prev');
  const del = box.querySelector('[data-photo-del]');
  const show = (v) => { hidden.value = v; prev.innerHTML = v ? `<img src="${v}" alt="">` : '<span>사진 없음</span>'; del.hidden = !v; };
  box.querySelector('[data-photo]').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try { show(await shrinkPhoto(f)); } catch (err) { toast(err.message); }
    e.target.value = '';
  });
  del.addEventListener('click', () => show(''));
}

let modalOpener = null; // 창을 연 버튼 → 닫으면 그 자리로 포커스 되돌림
function showModal() {
  if ($modal.hidden) { const a = document.activeElement; modalOpener = a && a !== document.body && !$modal.contains(a) ? a : null; }
  $modal.hidden = false;
}
function closeModal() {
  const back = modalOpener; modalOpener = null;
  if (!$modal.hidden && back?.isConnected) setTimeout(() => back.focus?.(), 0);
  $modal.hidden = true;
  $modal.innerHTML = '';
  document.body.classList.remove('modal-open');
}
$modal.addEventListener('click', (e) => {
  if (e.target === $modal || e.target.closest('[data-close]')) closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$modal.hidden) return closeModal();
  if ((e.key === 'Enter' || e.key === ' ') && !e.isComposing) {
    const t = e.target;
    if (t.matches?.('[role="button"][data-act]')) { e.preventDefault(); t.click(); }
    else if (t.matches?.('label.btnlike')) { e.preventDefault(); t.querySelector('input')?.click(); }
  }
});

/* ================= 홈 ================= */
/** 선택한 주일의 준비 상태 — 실제 기록으로만 계산 */
function sundayReadiness(date) {
  const T = tpl();
  const p = sundayPlan(date);
  const persons = Object.fromEntries(T.worshipOrder.map((o) => [o, splitNames(personsFor(date, o))]));
  const transport = ['pickup', 'dropoff'].flatMap((kind) => (transportCfg()[kind] || []).filter((pt) => !skipped(date, kind, pt)).map((pt) => ({ label: `${TKIND[kind][1]} ${pt.name}`, driver: driverFor(date, kind, pt).name })));
  return readiness({ off: p.off, order: T.worshipOrder, persons, entries: roleEntries(date), transport, todos: openTodos(), today: today() });
}

/** 나의 할 일: 앞으로 4주 역할·운전, 내 회의 할 일 (계정에 성도 명단 연결 필요) */
function myWork() {
  const m = me();
  if (!m) return null;
  const t = today();
  const until = addDays(t, 28);
  const roles = rolesView().filter((r) => r.date >= t && r.date <= until && isMine(splitNames(r.person), r.personIds, m))
    .sort(byDate).map((r) => ({ date: r.date, text: `${r.role}${r.note ? ` · ${r.note}` : ''}`, link: '#/roles' }));
  const drives = [0, 7, 14, 21].map((n) => addDays(nextSunday(), n)).flatMap((date) => ['pickup', 'dropoff'].flatMap((kind) =>
    (transportCfg()[kind] || []).filter((pt) => { if (skipped(date, kind, pt)) return false; const d = driverFor(date, kind, pt); return isMine(d.names, d.ids, m); })
      .map((pt) => ({ date, text: `🚐 ${TKIND[kind][1]} ${pt.name}${timeFor(date, kind, pt).time ? ` ${timeFor(date, kind, pt).time}` : ''}`, link: '#/transport' }))));
  const todos = openTodos().filter((x) => isMine(splitNames(x.who), x.whoIds, m));
  return { items: [...roles, ...drives].sort(byDate), todos };
}

function viewHome() {
  const t = today();
  const sun = addDays(nextSunday(), ui.home.next ? 7 : 0);
  const notices = S.events.filter((e) => e.category === '공지').sort(byDate).reverse().slice(0, 3);
  const week = [0, 1, 2, 3, 4, 5, 6].flatMap((i) => [...sundayDigest(addDays(t, i)), ...weeklyOn(addDays(t, i))]);
  const upcoming = [...allEvents().filter((e) => e.category !== '공지' && (e.endDate || e.date) >= t && e.date <= addDays(t, 6)), ...week].sort(byDate);
  const lastAtt = [...S.attendance].sort(byDate).reverse()[0];
  const recentVisits = [...S.visits].sort(byDate).reverse().slice(0, 3);
  const ready = sundayReadiness(sun);
  const mine = myWork();
  const todos = openTodos();
  const isToday = sun === t;

  return `
    <div class="home-top">
      <div><b>${fmtLong(t)}</b>${isToday ? ' · <span class="ok-text">오늘은 주일입니다</span>' : ''}</div>
      <div class="seg" role="group" aria-label="주일 고르기">
        <button class="${ui.home.next ? '' : 'on'}" data-act="homeSun" data-v="0" aria-pressed="${!ui.home.next}">${isToday && !ui.home.next ? '오늘' : '이번 주일'} ${fmt(addDays(nextSunday(), 0))}</button>
        <button class="${ui.home.next ? 'on' : ''}" data-act="homeSun" data-v="1" aria-pressed="${!!ui.home.next}">다음 주일 ${fmt(addDays(nextSunday(), 7))}</button>
      </div>
    </div>

    ${sundayCard(sun, true)}

    <section class="card">
      <div class="card-head"><h2>🧭 ${fmt(sun)} 준비 상태</h2></div>
      ${ready.length ? `<ul class="list ready">${ready.map((r) => `<li class="row ${r.level}"><span aria-hidden="true">${r.level === 'warn' ? '⚠️' : 'ℹ️'}</span>
        <div class="grow">${esc(r.text)}</div><a href="${r.link}" class="ghost small btnlike" data-act="homeGo" data-to="${r.link.slice(2)}" data-date="${sun}">확인</a></li>`).join('')}</ul>`
        : '<p class="ok-text">✔ 담당·운전자가 모두 정해졌고, 기한 지난 할 일이 없습니다.</p>'}
      <div class="go-row">
        <button class="ghost" data-act="homeGo" data-to="attendance" data-date="${sun}" data-perm="attendance.read">✅ 출석 체크</button>
        <button class="ghost" data-act="homeGo" data-to="roles" data-date="${sun}">📋 역할표</button>
        <button class="ghost" data-act="homeGo" data-to="transport" data-date="${sun}">🚐 수송</button>
        <button class="ghost" data-act="homeGo" data-to="minutes" data-date="${sun}">📝 회의록</button>
      </div>
    </section>

    ${mine ? `<section class="card">
      <div class="card-head"><h2>🙋 나의 할 일 <span class="muted small">앞으로 4주</span></h2></div>
      ${mine.items.length || mine.todos.length ? `<ul class="list">
        ${mine.items.map((x) => `<li class="row"><div class="date-badge">${fmt(x.date)}</div><div class="grow">${esc(x.text)}</div><a class="more" href="${x.link}">보기</a></li>`).join('')}
        ${mine.todos.map((x) => todoLi(x, true)).join('')}</ul>` : '<p class="small muted">맡은 역할·운전·할 일이 없습니다.</p>'}
    </section>` : store.mode === 'firebase' ? `<p class="small muted center">계정이 성도 명단과 연결되면 '나의 할 일'가 여기에 표시됩니다 (관리자에게 요청).</p>` : ''}

    <section class="card">
      <div class="card-head"><h2>📢 공지</h2><a href="#/schedule" class="more">전체</a></div>
      ${notices.length ? notices.map((n) => `
        <div class="notice" data-act="editEvent" data-id="${n.id}">
          <div class="n-title">${esc(n.title)}</div>
          ${n.note ? `<div class="n-body">${esc(n.note)}</div>` : ''}
          <div class="muted small">${fmt(n.date)}</div>
        </div>`).join('') : empty('공지가 없습니다')}
      <button class="ghost small" data-act="addNotice">＋ 공지 쓰기</button>
    </section>

    <section class="card">
      <div class="card-head"><h2>📅 앞으로 7일</h2><a href="#/schedule" class="more">달력</a></div>
      ${upcoming.length ? `<ul class="list">${upcoming.map(eventLi).join('')}</ul>` : empty('7일 안에 예정된 일정이 없습니다')}
    </section>

    ${todos.length ? `<section class="card">
      <div class="card-head"><h2>📌 회의 할 일 ${todos.length}</h2><a href="#/minutes" class="more">회의록</a></div>
      <ul class="list">${todos.slice(0, 4).map((x) => todoLi(x, true)).join('')}</ul>
    </section>` : ''}

    ${longAbsenceCard()}

    <section class="card" data-perm="attendance.read">
      <div class="card-head"><h2>✅ 최근 출석</h2><a href="#/stats" class="more">통계</a></div>
      ${lastAtt ? `<p><b>${fmt(lastAtt.date)} ${esc(lastAtt.service)}</b> · 성도 ${(lastAtt.present || []).length}명${lastAtt.guests ? ` + 방문 ${lastAtt.guests}명` : ''}</p>` : empty('출석 기록이 없습니다')}
    </section>

    <section class="card" data-perm="visits.read">
      <div class="card-head"><h2>🏠 최근 심방·상담</h2><a href="#/visits" class="more">전체</a></div>
      ${recentVisits.length ? `<ul class="list">${recentVisits.map((v) => visitLi(v)).join('')}</ul>` : empty('기록이 없습니다')}
    </section>`;
}

/* ================= 성도 ================= */
function memberSubTabs(on) {
  return `<div class="seg">
    <a href="#/members" class="${on === 'members' ? 'on' : ''}">명단</a>
    <a href="#/zones" class="${on === 'zones' ? 'on' : ''}">구역편성</a>
    <a href="#/visits" class="${on === 'visits' ? 'on' : ''}">심방·상담</a>
  </div>`;
}

const zoneNames = () => [...new Set(S.members.map((m) => m.group).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }));
const orgInfo = () => S.config.find((x) => x.key === 'org')?.value || {};

function viewZones() {
  const list = activeMembers().filter(isDeaf);
  const vols = activeMembers().filter((m) => !isDeaf(m));
  const zones = [...new Set([...list.map((m) => m.group || '미배정'), ...vols.filter((m) => m.group).map((m) => m.group)])].sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }));
  const volsIn = (z) => vols.filter((m) => m.group === z).sort((a, b) => (b.position ? 1 : 0) - (a.position ? 1 : 0) || byName(a, b));
  const noZoneVols = vols.filter((m) => !m.group);
  const clubsOf = (arr) => [...CLUBS, ...(arr.some((m) => !CLUBS.includes(m.club)) ? ['기타'] : [])];
  const inClub = (arr, c) => arr.filter((m) => (c === '기타' ? !CLUBS.includes(m.club) : m.club === c));
  const org = orgInfo();
  const lead = (arr, word) => arr.filter((m) => (m.position || '').includes(word)).map((m) => m.name).join(', ');
  const allClubs = clubsOf(list);
  return `
    ${memberSubTabs('zones')}
    <h1 class="print-only">${new Date().getFullYear()}년 농인선교부 구역편성</h1>
    <section class="card wide no-print">
      <div class="card-head"><h2>농인선교부</h2>
        <span><button class="ghost small" data-act="editOrg">임원 수정</button> <button class="ghost small" data-act="print">🖨</button></span></div>
      <div class="kv"><span>농인선교부장</span><b>${esc(org.head || '-')}</b></div>
      <div class="kv"><span>총무</span><b>${esc(org.staff || lead(vols, '총무') || '-')}</b></div>
      <div class="kv"><span>농인회장</span><b>${esc(org.deafHead || lead(list, '농인회장') || '-')}</b></div>
      <div class="table-wrap flat">
        <table class="roles zt">
          <thead><tr><th></th>${zones.map((z) => `<th>${esc(z)}</th>`).join('')}<th>합계</th></tr></thead>
          <tbody>
            ${allClubs.map((c) => `<tr><th>${c}</th>${zones.map((z) => `<td>${inClub(list.filter((m) => (m.group || '미배정') === z), c).length}</td>`).join('')}<td><b>${inClub(list, c).length}</b></td></tr>`).join('')}
            <tr class="cur"><th>농인 합계</th>${zones.map((z) => `<td><b>${list.filter((m) => (m.group || '미배정') === z).length}</b></td>`).join('')}<td><b>${list.length}</b></td></tr>
            ${vols.length ? `<tr><th>봉사자</th>${zones.map((z) => `<td>${volsIn(z).length}</td>`).join('')}<td><b>${vols.length - noZoneVols.length}</b>${noZoneVols.length ? `<span class="muted tiny-t"> (미배정 ${noZoneVols.length})</span>` : ''}</td></tr>` : ''}
          </tbody>
        </table>
      </div>
    </section>
    ${zones.map((z) => {
      const zm = list.filter((m) => (m.group || '미배정') === z);
      const zv = z === '미배정' ? [] : volsIn(z);
      const cl = clubsOf(zm);
      return `<section class="card zone">
        <div class="card-head"><h2>${esc(z)} <span class="muted small">${zm.length}명${zv.length ? ` · 봉사자 ${zv.length}명` : ''}</span></h2></div>
        <div class="small">구역장 <b>${esc(lead(zm, '구역장') || '-')}</b> · 조장 <b>${esc(lead(zm, '조장') || '-')}</b></div>
        <div class="zgrid" style="grid-template-columns:repeat(${cl.length + (zv.length ? 1 : 0)},1fr)">
          ${cl.map((c) => {
            const ms = inClub(zm, c).sort(byName);
            return `<div class="zcol"><div class="zh club-${c}">${c} <span>${ms.length}</span></div>
              ${ms.map((m) => `<a href="#/member/${m.id}" class="zn">${esc(m.name)}</a>`).join('') || '<span class="muted small zn">-</span>'}</div>`;
          }).join('')}
          ${zv.length ? `<div class="zcol zvcol"><div class="zh club-vol">봉사자 <span>${zv.length}</span></div>
            ${zv.map((m) => `<a href="#/member/${m.id}" class="zn">${esc(m.name)}${m.position ? `<span class="zpos"> ${esc(m.position)}</span>` : ''}</a>`).join('')}</div>` : ''}
        </div>
      </section>`;
    }).join('') || empty('성도를 등록하면 구역편성이 나옵니다')}
    ${vols.length ? `<section class="card wide vols ${noZoneVols.length ? '' : 'all-zoned'}">
      <div class="card-head"><h2>농선부 봉사자 (청인) <span class="muted small">${vols.length}명</span></h2></div>
      <div class="vgrid">${vols.sort((a, b) => (b.position ? 1 : 0) - (a.position ? 1 : 0) || byName(a, b)).map((m) => `
        <a href="#/member/${m.id}" class="vcell ${m.group ? 'zoned' : ''}"><b>${esc(m.name)}</b>${m.position ? `<span class="${m.position.includes('통역') ? 'interp' : ''}">${esc(m.position)}</span>` : ''}<span class="${m.group ? '' : 'warn-t'}">${m.group ? esc(m.group) : '구역 미배정'}</span></a>`).join('')}</div>
      <p class="small muted">통역 ${vols.filter((m) => (m.position || '').includes('통역')).length}명${noZoneVols.length ? ` · 구역 미배정 ${noZoneVols.length}명 (성도 정보 → 구역에서 편성)` : ''}</p>
    </section>` : ''}
    <p class="muted small center">구역·회·직분(구역장, 조장)은 성도 정보에서 바꿉니다.</p>`;
}

function viewMembers() {
  const list = [...S.members].sort(byName);
  const counts = Object.fromEntries(MEMBER_STATUS.map((s) => [s, list.filter((m) => statusOf(m) === s).length]));
  return `
    ${memberSubTabs('members')}
    <div class="searchbar">
      <input type="search" id="memberSearch" placeholder="이름·구역·연락처 검색" value="${esc(ui.memberSearch)}" aria-label="성도 검색">
    </div>
    <div class="filters" role="group" aria-label="구분 필터">
      ${['전체', ...KINDS].map((k) => `<button class="fchip kind ${ui.memberKind === k ? 'on' : ''}" data-act="memberKind" data-v="${k}" aria-pressed="${ui.memberKind === k}">${k === '봉사자' ? '봉사자(청인)' : k} ${k === '전체' ? list.length : list.filter((m) => (m.kind || '농인') === k).length}</button>`).join('')}
    </div>
    <div class="filters" role="group" aria-label="상태 필터">
      ${['전체', ...MEMBER_STATUS].map((s) => `<button class="fchip ${ui.memberStatus === s ? 'on' : ''}" data-act="memberStatus" data-v="${s}" aria-pressed="${ui.memberStatus === s}">${s}${s === '전체' ? ` ${list.length}` : counts[s] ? ` ${counts[s]}` : ''}</button>`).join('')}
    </div>
    ${list.length ? `<ul class="list members">${list.map((m) => `
      <li class="member-item" data-kind="${esc(m.kind || '농인')}" data-status="${esc(statusOf(m))}" data-search="${esc([m.name, m.group, m.club, m.position, m.team, m.phone, m.note, m.pickup, m.dropoff].join(' ').toLowerCase())}">
        <a href="#/member/${m.id}" class="row">
          ${avatar(m)}
          <div class="grow">
            <div class="name">${esc(m.name)} ${isDeaf(m) ? '' : chip('봉사자', 'vol')} ${statusChip(m, true)}</div>
            <div class="muted small">${esc([m.group, m.club, m.position].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="comm">${(m.comm || []).slice(0, 2).map((c) => chip(c, 'tiny')).join('')}</div>
        </a>
      </li>`).join('')}</ul><p class="empty" id="noMatch" hidden>검색 결과가 없습니다</p>` : empty('아직 등록된 성도가 없습니다. ＋ 버튼으로 추가하세요.')}
    ${fab('addMember', '성도 추가')}`;
}

function applyMemberFilter() {
  const q = ui.memberSearch.trim().toLowerCase();
  let shown = 0;
  document.querySelectorAll('.member-item').forEach((li) => {
    const ok = (!q || li.dataset.search.includes(q)) && (ui.memberStatus === '전체' || li.dataset.status === ui.memberStatus)
      && (ui.memberKind === '전체' || li.dataset.kind === ui.memberKind);
    li.hidden = !ok;
    if (ok) shown++;
  });
  const nm = document.getElementById('noMatch');
  if (nm) nm.hidden = shown > 0;
}

const MEMBER_FIELDS = () => [
  { name: 'photo', label: '사진', type: 'photo' },
  { name: 'name', label: '이름', required: true },
  { name: 'kind', label: '구분', type: 'select', options: [{ value: '농인', label: '농인' }, { value: '봉사자', label: '봉사자 (청인)' }], default: '농인' },
  { name: 'status', label: '상태', type: 'select', options: MEMBER_STATUS, default: '출석' },
  { name: 'group', label: '구역', type: 'datalist', options: zoneNames(), placeholder: '예: 1구역' },
  { name: 'club', label: '회', type: 'select', options: ['', ...CLUBS] },
  { name: 'position', label: '직분·임원', placeholder: '예: 구역장, 조장, 농인회장' },
  { name: 'serves', label: '맡는 봉사 분야 (봉사자)', type: 'checks', options: serveAreas(), help: '역할표·주일 순서·수송에서 사람을 고를 때 이 분야 사람이 ★로 먼저 나옵니다.' },
  { name: 'team', label: '팀 (팀별교제)', placeholder: '예: 1팀' },
  { name: 'gender', label: '성별', type: 'select', options: ['', '남', '여'] },
  { name: 'salvation', label: '구원일', type: 'date' },
  { name: 'birth', label: '생년월일', type: 'date' },
  { name: 'phone', label: '연락처 (문자·영상통화)', type: 'tel', placeholder: '010-0000-0000' },
  { name: 'comm', label: '의사소통 방법', type: 'checks', options: COMM },
  { name: 'family', label: '가족·보호자 연락처', placeholder: '예: 딸 김OO 010-...' },
  { name: 'pickup', label: '🌅 수송 타는 곳 (아침)', type: 'select', options: ['', ...(transportCfg().pickup || []).map((p) => p.name)] },
  { name: 'dropoff', label: '🌇 수송 내리는 곳 (오후)', type: 'select', options: ['', ...(transportCfg().dropoff || []).map((p) => p.name)] },
  { name: 'address', label: '주소' },
  { name: 'registered', label: '등록일', type: 'date' },
  { name: 'note', label: '메모', type: 'textarea' },
];

function memberForm(m) {
  const oldSalv = m?.salvation && !/^\d{4}-\d{2}-\d{2}$/.test(m.salvation) ? m.salvation : '';
  openForm({
    title: m ? '성도 정보 수정' : '성도 추가',
    fields: MEMBER_FIELDS().map((f) => (f.name === 'salvation' && oldSalv ? { ...f, label: `구원일 (기존 기록: ${oldSalv})` } : f)),
    values: m || { registered: today() },
    onSubmit: async (d) => {
      if (d.kind !== '봉사자') delete d.serves; // 농인은 이 칸을 쓰지 않음(기존 값 유지)
      if (oldSalv && !d.salvation) delete d.salvation; // 날짜가 아닌 예전 기록은 날짜를 넣을 때까지 그대로 둠
      if (m) await db.update('members', m.id, d);
      else {
        const id = await db.add('members', d);
        location.hash = `#/member/${id}`;
      }
    },
    // 논리 삭제: 출석·심방 기록의 이름은 그대로 보이고, 설정 → 휴지통에서 되살릴 수 있음
    onDelete: m ? async () => { await db.update('members', m.id, { deleted: true, deletedAt: Date.now(), deletedBy: user.email }, 'members.softDelete'); location.hash = '#/members'; } : null,
  });
  const kind = $modal.querySelector('#f_kind');
  const box = $modal.querySelector('input[name="serves"]')?.closest('.field');
  const sync = () => { if (box) box.hidden = kind?.value !== '봉사자'; };
  kind?.addEventListener('change', sync);
  sync();
}

/** 올해 주일 출석: 분모 = 올해 1월 1일부터 오늘까지 지난 주일 수(달력 기준), 분자 = 그중 주일 말씀에 출석 체크된 날 수.
 *  예배 이름이 예전 이름('주일예배', '말씀 예배')이어도 같은 주일 예배로 셈 */
function attendanceRate(memberId) {
  const t = today();
  const y = t.slice(0, 4);
  let total = 0;
  for (let d = lastSunday(); d >= `${y}-01-01`; d = addDays(d, -7)) total++;
  const days = new Set(S.attendance
    .filter((a) => a.date >= `${y}-01-01` && a.date <= t && serviceKey(a.service) === 'sun' && (a.present || []).includes(memberId))
    .map((a) => a.date));
  return { n: Math.min(days.size, total), total, year: y };
}

function viewMember(id) {
  const m = memberById(id);
  if (!m) return empty('성도를 찾을 수 없습니다') + '<p class="center"><a href="#/members">← 명단으로</a></p>';
  const visits = S.visits.filter((v) => v.memberId === id).sort(byDate).reverse();
  const r = attendanceRate(id);
  const tel = (m.phone || '').replace(/[^0-9+]/g, '');
  const lastAtt = S.attendance.filter((a) => (a.present || []).includes(id)).sort(byDate).reverse()[0];
  const roleCount = S.roles.filter((x) => x.person && x.person.split(/[,\s]+/).includes(m.name)).length;
  const row = (k, v) => (v ? `<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>` : '');
  return `
    <a href="#/members" class="back">← 명단</a>
    <section class="card profile">
      <div class="row">
        ${m.photo ? `<button type="button" class="photo-btn" data-act="viewPhoto" data-id="${id}" aria-label="사진 크게 보기">${avatar(m, 'lg')}</button>` : avatar(m, 'lg')}
        <div class="grow">
          <h2>${esc(m.name)} ${m.status || absenceInfo(m).auto ? statusChip(m) : ''}</h2>
          ${absenceInfo(m).auto ? `<div class="small bad-t">최근 주일 ${absenceInfo(m).n}주 연속 결석${absenceInfo(m).last ? ` · 마지막 출석 ${fmt(absenceInfo(m).last)}` : ''} — 다시 출석하면 자동으로 풀립니다</div>` : ''}
          <div class="muted">${esc([m.group, m.club, m.team, m.gender].filter(Boolean).join(' · '))}</div>
          ${m.position ? `<div class="small"><b>${esc(m.position)}</b></div>` : ''}
        </div>
        <button class="ghost small" data-act="editMember" data-id="${id}">수정</button>
      </div>
      ${tel ? `<div class="contact">
        <a class="cbtn" href="sms:${tel}">💬 문자</a>
        <a class="cbtn" href="tel:${tel}">📹 영상·전화</a>
      </div>` : ''}
      ${(m.comm || []).length ? `<div class="chips">${m.comm.map((c) => chip(c)).join('')}</div>` : ''}
      ${!isDeaf(m) && servesOf(m).length ? `<div class="kv"><span>맡는 봉사 분야</span><b>${servesOf(m).map((x) => chip(x, 'role')).join(' ')}</b></div>` : ''}
      ${row('연락처', m.phone)}${row('구원일', m.salvation)}${row('생년월일', m.birth)}${row('가족·보호자', m.family)}${row('수송 타는 곳', m.pickup)}${row('수송 내리는 곳', m.dropoff)}${row('주소', m.address)}${row('등록일', m.registered)}
      ${m.note ? `<div class="note">${esc(m.note)}</div>` : ''}
    </section>

    <section class="card" data-perm="attendance.read">
      <h2>출석</h2>
      <div class="stats3">
        <div><b>${r.total ? Math.round((r.n / r.total) * 100) : 0}%</b><span>${r.year}년 주일 출석률</span></div>
        <div><b>${r.n}/${r.total}</b><span>출석/전체</span></div>
        <div><b>${lastAtt ? fmt(lastAtt.date) : '-'}</b><span>마지막 출석</span></div>
      </div>
      ${roleCount ? `<p class="muted small">역할 섬김 ${roleCount}회</p>` : ''}
    </section>

    <section class="card" data-perm="visits.read">
      <div class="card-head"><h2>심방·상담 기록 ${visits.length}</h2>
        <button class="ghost small" data-act="addVisit" data-member="${id}">＋ 기록</button></div>
      ${visits.length ? `<ul class="list">${visits.map((v) => visitLi(v, true)).join('')}</ul>` : empty('기록이 없습니다')}
    </section>`;
}

/* ================= 심방·상담 ================= */
function visitLi(v, hideName = false) {
  return `<li class="row tap" data-act="editVisit" data-id="${v.id}">
    <div class="date-badge">${fmt(v.date)}</div>
    <div class="grow">
      <div>${hideName ? '' : `<b>${esc(memberName(v.memberId))}</b> `}${chip(v.kind || '심방', 'tiny')} ${v.visitor ? `<span class="muted small">by ${esc(v.visitor)}</span>` : ''}</div>
      ${v.content ? `<div class="small clamp">${esc(v.content)}</div>` : ''}
      ${v.prayer ? `<div class="small prayer">🙏 ${esc(v.prayer)}</div>` : ''}
      ${v.followUp ? `<div class="small follow">➡ ${esc(v.followUp)}</div>` : ''}
    </div></li>`;
}

function viewVisits() {
  const list = [...S.visits].sort(byDate).reverse();
  const follow = list.filter((v) => v.followUp && !v.done);
  return `
    ${memberSubTabs('visits')}
    ${follow.length ? `<section class="card warn"><h2>후속 조치 ${follow.length}건</h2>
      <ul class="list">${follow.map((v) => `<li class="row"><div class="grow"><b>${esc(memberName(v.memberId))}</b> · ${esc(v.followUp)}</div>
        <button class="ghost small" data-act="visitDone" data-id="${v.id}">완료</button></li>`).join('')}</ul></section>` : ''}
    ${list.length ? `<ul class="list card">${list.map((v) => visitLi(v)).join('')}</ul>` : empty('심방·상담 기록이 없습니다')}
    ${fab('addVisit', '기록 추가')}`;
}

function visitForm(v, memberId) {
  if (!S.members.length) return toast('먼저 성도를 등록하세요');
  openForm({
    title: v ? '심방·상담 수정' : '심방·상담 기록',
    fields: [
      { name: 'memberId', label: '성도', type: 'select', required: true, options: [{ value: '', label: '선택하세요' }, ...[...S.members].sort(byName).map((m) => ({ value: m.id, label: m.name }))] },
      { name: 'date', label: '날짜', type: 'date', required: true },
      { name: 'kind', label: '종류', type: 'select', options: VISIT_KINDS },
      { name: 'visitor', label: '방문·상담자', placeholder: '예: 김전도사, 이집사' },
      { name: 'content', label: '내용', type: 'textarea', rows: 4 },
      { name: 'prayer', label: '기도제목', type: 'textarea' },
      { name: 'followUp', label: '후속 조치 (필요하면)', placeholder: '예: 다음 주 병원 동행' },
    ],
    values: v || { memberId: memberId || '', date: today(), kind: '심방', visitor: user?.name && store.mode === 'firebase' ? user.name : '' },
    onSubmit: (d) => (v ? db.update('visits', v.id, d) : db.add('visits', { ...d, done: false })),
    onDelete: v ? () => db.remove('visits', v.id) : null,
  });
}

/* ================= 출석 ================= */
/**
 * 출석 저장: 트랜잭션으로 서버 최신 기록을 읽고, 내가 바꾼 성도만 반영(다른 봉사자 체크 보존).
 * 새 세션은 고정 문서 ID(날짜_예배키)라 두 기기가 동시에 처음 저장해도 문서가 하나.
 * 방문자 수·메모를 둘이 다르게 바꿨으면 어느 값을 쓸지 묻는다.
 */
async function attSave(resolve = {}) {
  const A = ui.att;
  if (!A || A.saving) return;
  A.guests = Number(document.getElementById('attGuests').value) || 0;
  A.note = document.getElementById('attNote').value.trim();
  const target = A.id || A.docId;
  const mine = { present: [...A.present], guests: A.guests, note: A.note };
  A.saving = true;
  render();
  let result;
  try {
    const fromServer = await store.transaction('attendance', target, (cur) => {
      // 서버에 기록이 있으면 내가 불러온 기준(base)과 비교, 없거나 삭제됐으면 내 화면 그대로
      result = mergeAttendance(cur, cur && !cur.deleted ? A.base : null, mine, resolve);
      if (result.conflicts.length) return null; // 쓰지 않고 사용자에게 물음
      const keep = cur && !cur.deleted ? cur : {};
      const { id: _drop, ...rest } = keep;
      return {
        ...rest,
        date: A.date, service: keep.service || A.service, serviceKey: serviceKey(A.service),
        ...result.next,
        deleted: false,
        by: user?.email || '', updatedAt: Date.now(), createdAt: keep.createdAt || Date.now(),
      };
    });
    A.saving = false;
    if (result.conflicts.length) {
      const res = { ...resolve };
      for (const c of result.conflicts) {
        const label = c.field === 'guests' ? '방문자 수' : '메모';
        res[c.field] = await ask(`다른 봉사자가 ${label}를 바꿨습니다.\n· 다른 봉사자: ${c.theirs || '(비어 있음)'}\n· 내가 입력: ${c.mine || '(비어 있음)'}\n내가 입력한 값으로 저장할까요? (취소 = 다른 봉사자 값 유지)`, '내 값으로') ? 'mine' : 'theirs';
      }
      return attSave(res);
    }
    store.audit('attendance.save', 'attendance', target, ['present', 'guests', 'note']);
    // 저장 결과를 새 기준으로
    A.id = target;
    A.base = { present: [...fromServer.present], guests: fromServer.guests, note: fromServer.note };
    A.present = new Set(fromServer.present);
    A.guests = fromServer.guests;
    A.note = fromServer.note;
    A.dirty = false;
    A.status = 'ok';
    A.savedAt = fromServer.updatedAt;
    toast(`${fmt(A.date)} ${A.service} 출석 ${A.present.size}명 저장${result.othersChanged ? ` (다른 봉사자 변경 ${result.othersChanged}건 함께 반영)` : ''}`);
  } catch (e) {
    A.saving = false;
    A.status = 'fail';
    console.warn('출석 저장 실패', e?.code || '');
    toast('저장 실패: ' + (e?.code === 'permission-denied' ? '권한이 없습니다' : '연결을 확인하고 다시 저장하세요'));
  }
  render();
}

/** 출석 세션 불러오기. base = 불러온 시점의 값(저장할 때 내가 바꾼 것만 골라내는 기준) */
function loadAtt(date, service) {
  const { id, primary: rec, dups } = findSession(S.attendance, date, service);
  const base = { present: [...(rec?.present || [])], guests: rec?.guests || 0, note: rec?.note || '' };
  ui.att = {
    date, service,
    id: rec?.id || null,
    docId: id,
    dups: dups.length,
    base,
    present: new Set(base.present),
    guests: base.guests,
    note: base.note,
    dirty: false,
    saving: false,
    status: ui.att?.date === date && ui.att?.service === service ? ui.att.status : '',
  };
}
window.addEventListener('beforeunload', (e) => {
  if (ui.att?.dirty || ui.att?.saving) { e.preventDefault(); e.returnValue = ''; }
});

function attSplit() {
  const ids = [...(ui.att?.present || [])].map(memberById).filter(Boolean);
  const d = ids.filter(isDeaf).length;
  return `(농인 ${d} · 봉사자 ${ids.length - d})`;
}

function viewAttendance() {
  if (!ui.att) loadAtt(lastSunday(), '주일 말씀');
  const a = ui.att;
  // 저장된 기록이 다른 봉사자에 의해 바뀐 경우(편집 전) 다시 불러오기
  // 방금 저장한 내용이 아직 목록에 도착하지 않았으면 화면 값을 유지
  const arrived = !a.savedAt || S.attendance.some((r) => r.id === a.id && (r.updatedAt || 0) >= a.savedAt);
  if (!a.dirty && !a.saving && arrived) loadAtt(a.date, a.service);
  const A = ui.att;
  const members = activeMembers();
  const extra = [...A.present].filter((id) => !members.find((m) => m.id === id) && memberById(id)).map(memberById);
  const all = [...members, ...extra];
  const recent = [...S.attendance].sort(byDate).reverse().slice(0, 10);
  return `
    <section class="card att-head">
      <div class="row gap">
        <input type="date" id="attDate" value="${A.date}" aria-label="날짜">
        <select id="attService" aria-label="예배">${SERVICES.map((s) => `<option ${s === A.service ? 'selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      <div class="att-count"><b id="attN">${A.present.size}</b>명 출석 <span class="small muted" id="attSplit">${attSplit()}</span>
        ${A.id ? chip('저장된 기록', 'ok') : chip('새 기록', 'new')}
</div>
      <div id="attState" class="small att-state" role="status" aria-live="polite">${A.saving ? '⏳ 저장 중…' : A.dirty ? '✏️ 저장 안 된 변경 있음' : A.status === 'ok' ? '✔ 저장 완료' : A.status === 'fail' ? '⚠ 저장 실패 — 다시 저장을 눌러 주세요' : ''}</div>
      ${A.dups && can(user, 'attendance.delete') ? `<p class="small warn-text">⚠ 이 날짜·예배의 기록이 ${A.dups + 1}개 있습니다. 설정 → 출석 중복 점검에서 확인하세요.</p>` : ''}
      <div class="row gap small-btns">
        <button class="ghost small" data-act="attAll">모두 출석</button>
        <button class="ghost small" data-act="attNone">모두 해제</button>
        <a class="ghost small btnlike" href="#/stats">📊 통계</a>
      </div>
    </section>
    ${all.length ? [['농인', all.filter(isDeaf)], ['봉사자 (청인)', all.filter((m) => !isDeaf(m))]].filter(([, g]) => g.length).map(([label, g]) => `
      <h3 class="att-group">${label} <span class="muted small">${g.length}명</span></h3>
      <div class="att-grid" role="group" aria-label="${label} 출석 체크">
      ${g.map((m) => `<button class="att ${A.present.has(m.id) ? 'on' : ''}" data-act="attToggle" data-id="${m.id}" aria-pressed="${A.present.has(m.id)}">
        <span class="nm">${esc(m.name)}</span>${m.group || m.position ? `<span class="gp">${esc(m.group || m.position)}</span>` : ''}</button>`).join('')}
      </div>`).join('') : empty('성도 명단을 먼저 등록하세요')}
    <section class="card">
      <div class="row gap">
        <label class="grow">방문자·새신자 수 <input type="number" min="0" id="attGuests" value="${A.guests}" inputmode="numeric"></label>
      </div>
      <label>메모 <input id="attNote" value="${esc(A.note)}" placeholder="예: 설교 본문, 특이사항"></label>
      <div class="form-actions">
        ${A.id ? '<button class="danger" data-act="attDelete">기록 삭제</button>' : ''}
        <button class="primary big" data-act="attSave" ${A.saving ? 'disabled aria-busy="true"' : ''}>${A.saving ? '저장 중…' : '출석 저장'}</button>
      </div>
    </section>
    <section class="card">
      <h2>최근 기록</h2>
      ${recent.length ? `<ul class="list">${recent.map((r) => `
        <li class="row tap" data-act="attLoad" data-date="${r.date}" data-service="${esc(r.service)}">
          <div class="date-badge">${fmt(r.date)}</div><div class="grow">${esc(r.service)}</div>
          <b>${(r.present || []).length}${r.guests ? `+${r.guests}` : ''}명</b></li>`).join('')}</ul>` : empty('아직 기록이 없습니다')}
    </section>`;
}

function viewStats() {
  const { weeks, service } = ui.stats;
  const from = weeks === 'year' ? `${new Date().getFullYear()}-01-01` : addDays(today(), -weeks * 7);
  const recs = S.attendance.filter((a) => a.service === service && a.date >= from && a.date <= today()).sort(byDate);
  const max = Math.max(1, ...recs.map((r) => (r.present || []).length + (r.guests || 0)));
  const rows = activeMembers().map((m) => {
    const n = recs.filter((r) => (r.present || []).includes(m.id)).length;
    return { m, n, pct: recs.length ? Math.round((n / recs.length) * 100) : 0 };
  }).sort((a, b) => a.pct - b.pct || byName(a.m, b.m));
  const avg = recs.length ? (recs.reduce((s, r) => s + (r.present || []).length, 0) / recs.length).toFixed(1) : 0;
  return `
    <a href="#/attendance" class="back">← 출석 체크</a>
    <section class="card">
      <div class="row gap">
        <select id="statWeeks" aria-label="기간">${[[4, '최근 4주'], [12, '최근 12주'], [26, '최근 6개월'], ['year', '올해']]
          .map(([v, l]) => `<option value="${v}" ${String(v) === String(weeks) ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <select id="statService" aria-label="예배">${SERVICES.map((s) => `<option ${s === service ? 'selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      <div class="stats3">
        <div><b>${recs.length}</b><span>예배 수</span></div>
        <div><b>${avg}</b><span>평균 출석</span></div>
        <div><b>${rows.filter((r) => recs.length && r.n === 0).length}</b><span>한 번도 안 옴</span></div>
      </div>
    </section>
    <section class="card">
      <h2>예배별 출석 인원</h2>
      ${recs.length ? `<div class="bars">${recs.map((r) => {
        const p = (r.present || []).length, g = r.guests || 0;
        return `<div class="bar-row"><span class="bl">${fmt(r.date)}</span>
          <div class="bar"><i style="width:${(p / max) * 100}%"></i><i class="g" style="width:${(g / max) * 100}%"></i></div>
          <span class="bv">${p}${g ? `+${g}` : ''}</span></div>`;
      }).join('')}</div><p class="muted small">진한 색: 성도 · 연한 색: 방문자</p>` : empty('이 기간에 기록이 없습니다')}
    </section>
    <section class="card">
      <h2>성도별 출석률 <span class="muted small">(낮은 순)</span></h2>
      ${recs.length ? `<ul class="list">${rows.map(({ m, n, pct }) => `
        <li class="row"><a href="#/member/${m.id}" class="grow">${esc(m.name)}</a>
          <div class="mini"><i style="width:${pct}%" class="${pct < 50 ? 'low' : ''}"></i></div>
          <span class="bv">${n}/${recs.length}</span></li>`).join('')}</ul>` : ''}
    </section>`;
}

/* ================= 주중 고정 일정 ================= */
const DEFAULT_WEEKLY = [
  { dow: 3, time: '19:00', title: '수요말씀' },
  { dow: 4, time: '19:30', title: '봉사자 교제' },
];
const DOW = '일월화수목금토';
const REG = '농인선교부 정기';
const weeklyCfg = () => S.config.find((x) => x.key === 'weekly')?.value || DEFAULT_WEEKLY;
/** 그날의 주중 고정 일정 (달력 표시용 가상 일정) */
/** 대전도집회 기간에는 주중 고정 일정(수요말씀·봉사자 교제)을 쉼 */
const weeklyEx = () => S.config.find((x) => x.key === 'weeklyEx')?.value || {};
/** 날짜별로 바꾼 것(시간·이름·장소·메모) 반영, 이 날만 삭제한 것은 뺌 */
const weeklyOn = (day) => {
  if (revivalOn(day)) return [];
  const dow = parse(day).getDay();
  const who = dow === 3 ? dutyText(rolesView(), day, (r) => shown(r.person, r.personIds)) : ''; // 수요말씀 담당
  return weeklyItems(weeklyCfg(), weeklyEx(), day, dow)
    .map((w) => ({ id: `w-${w.idx}-${day}`, title: w.title, time: w.time, place: w.place, note: [who, w.note || (w.changed ? '이 날만 변경' : '')].filter(Boolean).join(' · '), who, date: day, category: REG, virtual: 'weekly' }));
};
/** 그 달 수요말씀 날짜 (대전도집회·이 날만 삭제한 날 빼고, 담당이 이미 있는 날은 포함) */
const wedDatesOf = (y, m, monthRoles) => {
  const ds = [];
  for (let d = new Date(y, m - 1, 1); d.getMonth() === m - 1; d.setDate(d.getDate() + 1)) {
    const day = ymd(d);
    if (d.getDay() === 3 && weeklyOn(day).length) ds.push(day);
  }
  return [...new Set([...ds, ...monthRoles.filter(isWedRole).map((r) => r.date)])].sort();
};

/** 주중 고정 일정 한 건 수정: 이 날만(날짜별 변경) 또는 매주(고정 일정 자체) */
function weeklyOccForm(id) {
  const mt = id.match(/^w-(\d+)-(\d{4}-\d{2}-\d{2})$/);
  if (!mt) return weeklyForm();
  const i = Number(mt[1]);
  const day = mt[2];
  const base = weeklyCfg()[i];
  if (!base) return weeklyForm();
  const key = exKey(day, base.title);
  const x = weeklyEx()[key];
  openForm({
    title: `${base.title} · ${fmtLong(day)}`,
    fields: [
      { name: 'scope', label: '바꿀 범위', type: 'select', options: ['이 날만', `매주 (${DOW[base.dow]}요일 고정 일정 자체)`] },
      { name: 'title', label: '이름', required: true },
      { name: 'time', label: '시간', type: 'time' },
      { name: 'place', label: '장소 (선택)' },
      { name: 'note', label: '메모 (선택)', placeholder: '예: 이번 주는 소예배실' },
    ],
    values: { scope: '이 날만', title: x?.title || base.title, time: x?.time ?? base.time, place: x?.place || '', note: x?.note || '' },
    onSubmit: async (d) => {
      if (d.scope !== '이 날만') {
        const value = weeklyCfg().map((w, j) => (j === i ? { ...w, title: d.title, time: d.time } : w));
        return db.set('config', 'weekly', { key: 'weekly', value });
      }
      const off = false; // 저장하면 (삭제했던 날도) 다시 모이는 날로
      const next = { ...weeklyEx() };
      const same = !off && d.title === base.title && d.time === base.time && !d.place && !d.note;
      if (same) delete next[key];
      else next[key] = { title: d.title, time: d.time, place: d.place, note: d.note, ...(off ? { off: true } : {}) };
      // 지난 날짜의 변경 기록은 정리
      const cut = addDays(today(), -60);
      for (const k of Object.keys(next)) if (k.slice(0, 10) < cut) delete next[k];
      return db.set('config', 'weeklyEx', { key: 'weeklyEx', value: next });
    },
    // 이 날만 삭제: 달력·알림·인쇄에서 빠짐. 매주 고정 일정은 그대로. 되살리기는 설정 → 주중 고정 일정
    onDelete: async () => { const next = { ...weeklyEx(), [key]: { off: true } }; await db.set('config', 'weeklyEx', { key: 'weeklyEx', value: next }); },
    deleteAsk: `${fmtLong(day)} ${base.title}을(를) 삭제할까요?\n이 날만 지워지고 매주 고정 일정은 그대로입니다.\n(되살리기: 설정 → 주중 고정 일정)`,
    extra: x ? { label: '원래대로', ask: '이 날 바꾼 내용을 지우고 고정 일정대로 되돌릴까요?',
      run: async () => { const next = { ...weeklyEx() }; delete next[key]; await db.set('config', 'weeklyEx', { key: 'weeklyEx', value: next }); } } : null,
  });
}

/** 주일 고정 일정 (봉사자 모임 · 주일 말씀 · 오후 교제) — 주일 순서 설정에서 만들어짐 */
function sundayOn(day) {
  if (parse(day).getDay() !== 0) return [];
  const T = tpl();
  const p = sundayPlan(day);
  const base = { date: day, category: REG, virtual: 'sunday' };
  if (p.off && p.revival) return [{ ...base, id: `s-0-${day}`, title: '대전도집회 주일 집회', time: '11:00', note: p.note === REVIVAL_SUN ? '11:00~12:30' : p.note }];
  if (p.off) return [{ ...base, id: `s-0-${day}`, title: '주일 특별 일정', note: p.note }];
  const who = T.worshipOrder.map((o) => [o, personsFor(day, o)]).filter(([, n]) => n).map(([o, n]) => `${o} ${n}`).join(' · ');
  const extras = p.extras.join(', ');
  return [
    { ...base, id: `s-1-${day}`, time: T.meetTime, title: T.meetTitle, note: p.meetNote },
    { ...base, id: `s-2-${day}`, time: T.worshipTime, title: T.worshipTitle, note: [who, extras && `추가: ${extras}`].filter(Boolean).join(' / ') },
    { ...base, id: `s-3-${day}`, time: T.fellowshipTime, title: `${T.fellowshipTitle}${p.fellowship ? ` · ${p.fellowship}` : ''}`, note: [p.fellowshipNote, p.felExtras.length && `추가: ${p.felExtras.join(', ')}`].filter(Boolean).join(' / ') },
  ];
}
const regularOn = (day) => [...sundayOn(day), ...weeklyOn(day)];
/** 목록용: 그 주일 고정 일정을 한 줄로 묶음 */
function sundayDigest(day) {
  const items = sundayOn(day);
  if (items.length < 2) return items;
  return [{ id: `s-0-${day}`, date: day, category: REG, virtual: 'sunday', title: '농인선교부 주일 일정', time: items[0].time,
    note: items.map((i) => `${i.time} ${i.title}`).join(' · ') }];
}

function weeklyForm() {
  const toText = (arr) => arr.map((w) => [DOW[w.dow], w.time, w.title].join(', ')).join('\n');
  openForm({
    title: '주중 고정 일정',
    fields: [{ name: 'v', label: '한 줄에 하나: 요일, 시간, 이름 (예: 수, 19:00, 수요말씀)', type: 'textarea', rows: 5 }],
    values: { v: toText(weeklyCfg()) },
    onSubmit: ({ v }) => {
      const value = v.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter((a) => a[0] && DOW.includes(a[0][0]))
        .map(([d, time = '', title = '']) => ({ dow: DOW.indexOf(d[0]), time, title: title || time }));
      return db.set('config', 'weekly', { key: 'weekly', value });
    },
  });
}

/* ================= 수어교육 ================= */
const TOPICS = {
  8: ['지문자·지숫자와 수어의 기본', '인사와 자기소개', '가족과 사람 부르기', '숫자·날짜·시간', '교회 생활 수어 (예배·기도·찬양)', '감정과 일상 대화', '성경 이야기 수어', '찬양 수어와 종합 발표'],
  16: ['수어와 농문화 이해', '지문자 (자음·모음)', '지숫자와 숫자 표현', '인사와 자기소개', '가족과 호칭', '날짜·요일·시간', '장소와 교통 (차량 안내)', '음식과 교제',
    '감정 표현', '건강과 병원 동행', '교회 생활 수어 (예배 순서)', '기도 수어', '성경 인물', '성경 이야기 수어', '찬양 수어', '종합 복습과 발표'],
};
const SLOTS = [
  { v: '수', label: '수요일 (수요말씀 직후)', dow: 3, t: 'wedTime' },
  { v: '목', label: '목요일 (봉사자 교제)', dow: 4, t: 'thuTime' },
  { v: '토', label: '토요일 (격주, 월 2회)', dow: 6, t: 'satTime' },
];
const AVOID = '대전도집회 기간 건너뛰기';

const courseStatus = (s) => s.status || (s.done ? '완료' : '예정');
const revivalOn = (day) => S.events.some((e) => /대전도집회/.test(e.title || '') && onDay(e, day));
/* 월별 암송 (config 'reciteRotation': { 'YYYY-MM': { person, ids, verse } })
   저장하면 그 달 주일(오늘 이후, 대전도집회 주일 제외)의 역할표 암송 배정과 주일 순서 암송 내용에 실제로 기록한다.
   역할표에서 직접 바꾼 주(fromRotation 아님)는 건드리지 않는다. */
const RECITE = '암송';
const rotation = () => S.config.find((x) => x.key === 'reciteRotation')?.value || {};
const rolesView = () => S.roles;
const sameIds = (a = [], b = []) => a.length === b.length && a.every((x, i) => x === b[i]);

/** 월별 암송을 역할표·주일 순서에 반영할 작업 목록 (prev: 이전 월별 값 — 이전 값 그대로인 칸만 바꿈) */
function rotationPlan(next, prev = next) {
  const t = today();
  const ops = [];
  const kept = [];
  const months = new Set([...Object.keys(next), ...Object.keys(prev)].filter((k) => /^\d{4}-\d{2}$/.test(k)));
  for (const ym of months) {
    const r = next[ym] || {};
    const o = prev[ym] || {};
    for (const date of sundaysOfMonth(Number(ym.slice(0, 4)), Number(ym.slice(5)))) {
      if (date < t || revivalOn(date)) continue;
      const ex = S.roles.filter((x) => x.date === date && x.role === RECITE);
      const auto = ex.find((x) => x.fromRotation);
      const manual = ex.filter((x) => !x.fromRotation);
      if (r.person) {
        if (manual.length) { if (!manual.some((x) => x.person === r.person)) kept.push(date); }
        else if (!auto) ops.push({ t: 'addRole', date, person: r.person, ids: r.ids || [] });
        else if (auto.person !== r.person || !sameIds(auto.personIds, r.ids)) ops.push({ t: 'setRole', id: auto.id, date, person: r.person, ids: r.ids || [] });
      } else if (auto) ops.push({ t: 'delRole', id: auto.id, date });
      const cur = (S.sundays.find((x) => x.id === date)?.details || {})[RECITE] || '';
      const want = r.verse || '';
      if (cur !== want && (!cur || cur === o.verse)) ops.push({ t: 'verse', date, verse: want });
    }
  }
  return { ops, kept };
}

async function applyRotation(plan) {
  for (const op of plan.ops) {
    if (op.t === 'addRole') await db.add('roles', { date: op.date, role: RECITE, person: op.person, personIds: op.ids, note: '', fromRotation: true });
    else if (op.t === 'setRole') await db.update('roles', op.id, { person: op.person, personIds: op.ids, fromRotation: true });
    else if (op.t === 'delRole') await db.remove('roles', op.id);
    else if (op.t === 'verse') {
      const details = { ...(S.sundays.find((x) => x.id === op.date)?.details || {}) };
      if (op.verse) details[RECITE] = op.verse; else delete details[RECITE];
      await saveSunday(op.date, { details });
    }
  }
}

function parseSkip(text, year) {
  return new Set(String(text || '').split(/[,\s]+/).filter(Boolean).map((t) => {
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(t)) { const [y, m, d] = t.split('-'); return `${y}-${pad(m)}-${pad(d)}`; }
    const m = t.match(/^(\d{1,2})[/.](\d{1,2})$/);
    return m ? `${year}-${pad(m[1])}-${pad(m[2])}` : '';
  }).filter(Boolean));
}

/** 과정 설정에 따라 from 날짜부터 count개의 교육 날짜 만들기 */
function genDates(c, count, from) {
  const out = [];
  const skip = parseSkip(c.skip, (c.start || from).slice(0, 4));
  const satW = c.satWeeks === '2·4째 주' ? [2, 4] : [1, 3];
  const avoid = (c.avoid || []).includes(AVOID);
  let d = from;
  for (let guard = 0; out.length < count && guard < 1000; guard++, d = addDays(d, 1)) {
    const dow = parse(d).getDay();
    const slot = SLOTS.find((s) => s.dow === dow && (c.slots || []).includes(s.v));
    if (!slot) continue;
    if (slot.v === '토' && !satW.includes(weekOfMonth(d))) continue;
    if (skip.has(d) || (avoid && revivalOn(d))) continue;
    out.push({ date: d, time: c[slot.t] || '' });
  }
  return out;
}

/** 완료되지 않은 회기의 날짜를 다시 잡기 (완료·취소 회기는 그대로) */
function reschedule(c, sessions) {
  const fixed = sessions.filter((s) => courseStatus(s) !== '예정');
  const lastFixed = fixed.map((s) => s.date).sort().pop();
  const from = [c.start, lastFixed ? addDays(lastFixed, 1) : ''].sort().pop() || today();
  const todo = sessions.filter((s) => courseStatus(s) === '예정');
  const dates = genDates(c, todo.length, from);
  todo.forEach((s, i) => { s.date = dates[i]?.date || ''; s.time = dates[i]?.time || ''; });
  return sessions;
}

/** 달력에 보일 수어교육 회기 (가상 일정) */
const courseEvents = () => S.courses.flatMap((c) => (c.sessions || [])
  .filter((s) => s.date && courseStatus(s) !== '취소')
  .map((s) => ({
    id: `c-${c.id}-${s.no}`, courseId: c.id, virtual: 'course', category: '수어교육', date: s.date, time: s.time,
    title: `${c.title} ${s.no}회기${courseStatus(s) === '완료' ? ' ✓' : ''}`, note: s.topic, place: c.place,
  })));

function courseForm(c) {
  openForm({
    title: c ? '수어교육 과정 수정' : '수어교육 과정 만들기',
    fields: [
      { name: 'title', label: '과정 이름', required: true },
      { name: 'total', label: '회기 수', type: 'select', options: [{ value: '8', label: '8회기' }, { value: '16', label: '16회기' }] },
      { name: 'start', label: '시작일', type: 'date', required: true },
      { name: 'target', label: '대상', placeholder: '예: 봉사자, 농인 가족, 새가족' },
      { name: 'slots', label: '교육 요일', type: 'checks', options: SLOTS.map((s) => s.v) },
      { name: 'satWeeks', label: '토요일 격주', type: 'select', options: ['1·3째 주', '2·4째 주'] },
      { name: 'wedTime', label: '수요일 시간 (수요말씀 직후)', type: 'time' },
      { name: 'thuTime', label: '목요일 시간 (봉사자 교제)', type: 'time' },
      { name: 'satTime', label: '토요일 시간', type: 'time' },
      { name: 'instructor', label: '강사', placeholder: '예: 통역 봉사자' },
      { name: 'place', label: '장소' },
      { name: 'avoid', label: '건너뛰기', type: 'checks', options: [AVOID] },
      { name: 'skip', label: '쉬는 날 (쉼표로 구분, 예: 4/15, 5/6)' },
      { name: 'note', label: '메모', type: 'textarea', rows: 2 },
    ],
    values: c ? { ...c, total: String(c.total) } : {
      total: '8', start: today(), slots: ['수', '목', '토'], satWeeks: '1·3째 주',
      wedTime: '20:30', thuTime: '19:30', satTime: '14:00', avoid: [AVOID], target: '봉사자',
    },
    onSubmit: async (d) => {
      if (!d.slots.length) throw new Error('교육 요일을 하나 이상 고르세요');
      const total = Number(d.total);
      let sessions = c ? (c.sessions || []).map((s) => ({ ...s })) : [];
      // 회기 수 맞추기
      if (sessions.length > total) sessions = sessions.slice(0, total);
      for (let i = sessions.length; i < total; i++) {
        sessions.push({ no: i + 1, topic: TOPICS[total]?.[i] || '', status: '예정', present: [], note: '' });
      }
      if (!c) sessions.forEach((s, i) => { s.topic = TOPICS[total][i]; });
      const next = { ...d, total, sessions: reschedule({ ...c, ...d }, sessions), learners: c?.learners || [] };
      if (c) await db.update('courses', c.id, next);
      else {
        const id = await db.add('courses', next);
        location.hash = `#/edu/${id}`;
      }
    },
    onDelete: c ? async () => { await db.remove('courses', c.id); location.hash = '#/edu'; } : null,
  });
}

function eduSeg() {
  return schedTabs('edu');
}

function viewEdu(id) {
  if (id) return viewCourse(id);
  const list = [...S.courses].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  return `
    ${eduSeg()}
    <section class="card wide edu-intro">
      <h2>🤟 수어교육</h2>
      <p class="small">8회기 또는 16회기 과정을 만들면 고른 요일(수요말씀 직후 · 목요일 봉사자 교제 · 토요일 격주)에 맞춰 날짜가 자동으로 잡히고, 달력에도 표시됩니다.</p>
      <button class="primary" data-act="addCourse">＋ 교육 과정 만들기</button>
    </section>
    ${list.map((c) => {
      const ss = c.sessions || [];
      const done = ss.filter((s) => courseStatus(s) === '완료').length;
      const next = ss.filter((s) => courseStatus(s) === '예정' && s.date >= today()).sort(byDate)[0];
      return `<a href="#/edu/${c.id}" class="card course">
        <div class="card-head"><h2>${esc(c.title)}</h2>${chip(`${c.total}회기`, 'cat-수어교육')}</div>
        <div class="small muted">${esc([c.target, c.instructor && `강사 ${c.instructor}`, (c.slots || []).join('·')].filter(Boolean).join(' · '))}</div>
        <div class="prog-bar"><i style="width:${ss.length ? (done / ss.length) * 100 : 0}%"></i></div>
        <div class="small">${done}/${ss.length}회기 완료 ${next ? `· 다음 <b>${fmt(next.date)} ${esc(next.time || '')}</b> ${esc(next.topic || '')}` : ''}</div>
      </a>`;
    }).join('') || ''}`;
}

function viewCourse(id) {
  const c = S.courses.find((x) => x.id === id);
  if (!c) return `${eduSeg()}${empty('과정을 찾을 수 없습니다')}`;
  const ss = c.sessions || [];
  const learners = (c.learners || []).map(memberById).filter(Boolean);
  const doneS = ss.filter((s) => courseStatus(s) === '완료');
  const rate = (mid) => doneS.filter((s) => (s.present || []).includes(mid)).length;
  return `
    ${eduSeg()}
    <a href="#/edu" class="back">← 과정 목록</a>
    <h1 class="print-only">${esc(c.title)} (${c.total}회기)</h1>
    <section class="card">
      <div class="card-head"><h2>${esc(c.title)}</h2>
        <span><button class="ghost small" data-act="editCourse" data-id="${id}">수정</button> <button class="ghost small" data-act="print">🖨</button></span></div>
      <div class="kv"><span>회기</span><b>${c.total}회기 · ${doneS.length}회 완료</b></div>
      <div class="kv"><span>요일</span><b>${esc((c.slots || []).map((v) => SLOTS.find((s) => s.v === v)?.label).join(', '))}${(c.slots || []).includes('토') ? ` · 토요일 ${esc(c.satWeeks || '1·3째 주')}` : ''}</b></div>
      ${c.target ? `<div class="kv"><span>대상</span><b>${esc(c.target)}</b></div>` : ''}
      ${c.instructor ? `<div class="kv"><span>강사</span><b>${esc(c.instructor)}</b></div>` : ''}
      ${c.place ? `<div class="kv"><span>장소</span><b>${esc(c.place)}</b></div>` : ''}
      <div class="prog-bar"><i style="width:${ss.length ? (doneS.length / ss.length) * 100 : 0}%"></i></div>
      ${c.note ? `<div class="note small">${esc(c.note)}</div>` : ''}
      <div class="row gap wrap" style="margin-top:10px"><button class="ghost small" data-act="reschedCourse" data-id="${id}">📅 남은 회기 날짜 다시 잡기</button></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>수강생 ${learners.length}명</h2><button class="ghost small" data-act="courseLearners" data-id="${id}">선택</button></div>
      ${learners.length ? `<ul class="list">${learners.sort(byName).map((m) => `<li class="row"><a href="#/member/${m.id}" class="grow">${esc(m.name)}</a>
        <span class="small muted">${rate(m.id)}/${doneS.length}회 출석</span></li>`).join('')}</ul>` : empty('수강생을 선택하세요')}
    </section>
    <section class="card wide">
      <h2>회기별 일정</h2>
      <ul class="list sessions">${ss.map((s, i) => {
        const st = courseStatus(s);
        return `<li class="row tap st-${st}" data-act="editSession" data-id="${id}" data-i="${i}">
          <div class="sno">${s.no}</div>
          <div class="date-badge">${s.date ? `${fmt(s.date)}<br><span class="muted">${esc(s.time || '')}</span>` : '<span class="miss">날짜 없음</span>'}</div>
          <div class="grow"><b>${esc(s.topic || '-')}</b>${s.note ? `<div class="small muted">${esc(s.note)}</div>` : ''}</div>
          <div class="small">${st === '완료' ? chip(`완료 · ${(s.present || []).length}명`, 'ok') : st === '취소' ? chip('취소', 'st-기타') : s.date && s.date < today() ? chip('기록 필요', 'new') : ''}</div>
        </li>`;
      }).join('')}</ul>
      <p class="small muted">회기를 누르면 주제·날짜·출석을 적을 수 있습니다. 취소한 회기는 달력에서 빠집니다.</p>
    </section>`;
}

function sessionForm(c, i) {
  const s = c.sessions[i];
  const learners = (c.learners || []).map(memberById).filter(Boolean).sort(byName);
  openForm({
    title: `${c.title} ${s.no}회기`,
    fields: [
      { name: 'topic', label: '주제' },
      { name: 'status', label: '상태', type: 'select', options: ['예정', '완료', '취소'] },
      { name: 'date', label: '날짜', type: 'date' },
      { name: 'time', label: '시간', type: 'time' },
      ...(learners.length ? [{ name: 'present', label: '출석한 수강생', type: 'checks', options: learners.map((m) => m.name) }] : []),
      { name: 'note', label: '메모 (배운 단어, 과제 등)', type: 'textarea', rows: 3 },
    ],
    values: { ...s, status: courseStatus(s), present: (s.present || []).map((mid) => memberById(mid)?.name).filter(Boolean) },
    onSubmit: (d) => {
      const sessions = c.sessions.map((x) => ({ ...x }));
      const present = (d.present || []).map((n) => learners.find((m) => m.name === n)?.id).filter(Boolean);
      sessions[i] = { ...s, ...d, present, done: d.status === '완료' };
      return db.update('courses', c.id, { sessions });
    },
  });
}
/* ================= 일정 ================= */
function eventLi(e) {
  const range = e.endDate && e.endDate > e.date ? `${fmt(e.date)}~${fmt(e.endDate)}` : fmt(e.date);
  return `<li class="row tap" data-act="editEvent" data-id="${e.id}">
    <div class="date-badge cat-${catKey(e.category)}">${range}</div>
    <div class="grow"><div><b>${esc(e.title)}</b> ${chip(e.category || '기타', 'tiny cat-' + catKey(e.category))}</div>
    <div class="muted small">${esc([e.time, e.place].filter(Boolean).join(' · '))}</div>
    ${e.note ? `<div class="small clamp">${esc(e.note)}</div>` : ''}
    ${e.id && S.minutes.length ? minutesOf(e.id).map((mn) => `<a href="#/minute/${mn.id}" class="mlink">📝 회의록${mn.title && mn.title !== e.title ? ` · ${esc(mn.title)}` : ''}</a>`).join(' ') : ''}</div></li>`;
}

function eventForm(e, preset = {}) {
  openForm({
    title: e ? '일정 수정' : preset.category === '공지' ? '공지 쓰기' : '일정 추가',
    fields: [
      { name: 'title', label: '제목', required: true },
      { name: 'category', label: '분류', type: 'select', options: EVENT_CATS },
      { name: 'date', label: '날짜 (공지는 게시일)', type: 'date', required: true },
      { name: 'endDate', label: '끝나는 날 (여러 날 행사)', type: 'date' },
      { name: 'time', label: '시간', type: 'time' },
      { name: 'place', label: '장소' },
      { name: 'note', label: '내용', type: 'textarea', rows: 4 },
    ],
    values: e || { date: ui.sched.sel || today(), category: '행사', ...preset },
    onSubmit: (d) => {
      if (d.endDate && d.endDate < d.date) d.endDate = '';
      return e ? db.update('events', e.id, d) : db.add('events', d);
    },
    onDelete: e ? () => db.remove('events', e.id) : null,
  });
}

const catKey = (c) => (c || '기타').replace(/[^가-힣a-z0-9]/gi, '');
const allEvents = () => [...S.events, ...courseEvents()];
const catOn = (c) => !ui.sched.only.size || ui.sched.only.has(c || '기타') || (c === REG && ui.sched.only.has('농인선교부'));
const schedEvents = () => allEvents().filter((e) => catOn(e.category));
/** 그날 일정 + 주중 고정 일정 */
const dayEvents = (day) => [...(catOn(REG) ? regularOn(day) : []), ...schedEvents().filter((e) => onDay(e, day))].sort(byDate);

function catFilter() {
  const evs = allEvents();
  const cats = EVENT_CATS.filter((c) => (c === REG ? true : evs.some((e) => (e.category || '기타') === c)));
  if (cats.length < 2) return '';
  const only = ui.sched.only;
  const n = (c) => (c === REG ? '매주' : evs.filter((e) => (e.category || '기타') === c).length);
  const open = ui.sched.catOpen;
  return `<div class="catwrap ${open ? 'open' : ''}"><div class="filters catf" role="group" aria-label="분류 골라 보기">
    <button class="fchip ${only.size ? '' : 'on'}" data-act="catAll" aria-pressed="${!only.size}">전체</button>
    ${cats.map((c) => `<button class="fchip pick cat-${catKey(c)} ${only.has(c) ? 'on' : ''}" data-act="toggleCat" data-v="${esc(c)}" aria-pressed="${only.has(c)}"><i class="dot"></i>${esc(c)} <span class="cnt">${n(c)}</span></button>`).join('')}
  </div><button type="button" class="catmore" data-act="catMore" aria-expanded="${!!open}">${open ? '접기 ▴' : '… 더보기'}</button></div>
  ${only.size ? `<p class="small muted catnote">${[...only].map(esc).join(', ')} 일정만 보는 중 · <a href="#" data-act="catAll">전체 보기</a></p>` : ''}`;
}

function viewSchedule() {
  const s = ui.sched;
  return `
    ${schedTabs(s.view)}
    ${catFilter()}
    ${s.view === 'month' ? monthView() : yearView()}
    ${fab('addEvent', '일정 추가')}`;
}

function monthView() {
  const { y, m, sel } = ui.sched;
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const lead = first.getDay();
  const t = today();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="cell blank"></div>');
  for (let d = 1; d <= days; d++) {
    const day = `${y}-${pad(m)}-${pad(d)}`;
    const all = dayEvents(day);
    const isReg = (e) => e.virtual === 'weekly' || e.virtual === 'sunday';
    const evs = [...all.filter((e) => !isReg(e)), ...all.filter(isReg)]; // 칸에는 특별 일정을 먼저
    const hasRole = rolesView().some((r) => r.date === day);
    const dow = (lead + d - 1) % 7;
    cells.push(`<button class="cell ${day === t ? 'today' : ''} ${day === sel ? 'sel' : ''} ${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''}" data-act="pickDay" data-date="${day}">
      <span class="dn">${d}</span>
      ${evs.slice(0, 2).map((e) => `<span class="ev cat-${catKey(e.category)}">${esc(e.title)}</span>`).join('')}
      ${evs.length > 2 ? `<span class="evmore">+${evs.length - 2}</span>` : ''}
      ${hasRole ? '<span class="rdot" title="역할 배정"></span>' : ''}
      ${minutesOn(day).length ? '<span class="mdot" title="회의록">📝</span>' : ''}
    </button>`);
  }
  const selEvents = dayEvents(sel);
  const selRoles = rolesView().filter((r) => r.date === sel);
  const inMonth = [...schedEvents().filter((e) => (e.date || '').slice(0, 7) === `${y}-${pad(m)}` || (e.endDate || '').slice(0, 7) === `${y}-${pad(m)}`),
    ...(catOn(REG) ? sundaysOfMonth(y, m).flatMap(sundayDigest) : [])].sort(byDate);
  return `
    <div class="monthnav">
      <button class="icon" data-act="schedMonth" data-d="-1" aria-label="이전 달">◀</button>
      <b>${y}년 ${m}월</b>
      <button class="icon" data-act="schedMonth" data-d="1" aria-label="다음 달">▶</button>
      <button class="ghost small" data-act="schedToday">오늘</button>
      <button class="ghost small" data-act="print">🖨 인쇄</button>
    </div>
    <h1 class="print-only">대구교회 농인선교부 ${y}년 ${m}월 일정</h1>
    ${printMonth(y, m)}
    ${printSundays(y, m)}
    <div class="cal">
      ${'일월화수목금토'.split('').map((w, i) => `<div class="wd ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('')}
      ${cells.join('')}
    </div>
    <section class="card no-print">
      <div class="card-head"><h2>${fmtLong(sel)}</h2><button class="ghost small" data-act="addEvent">＋ 일정</button></div>
      ${selEvents.length ? `<ul class="list">${selEvents.map(eventLi).join('')}</ul>` : empty('일정 없음')}
      ${selRoles.length ? `<div class="chips">${selRoles.map((r) => chip(`${r.role}: ${r.person}`, 'role')).join('')}</div>` : ''}
      ${minutesOn(sel).length ? `<h3 class="dayhead">📝 회의록</h3><ul class="list">${minutesOn(sel).map(minuteLi).join('')}</ul>` : ''}
      <div class="row small-btns">
        ${weekday(sel) === '일' ? `<button class="ghost small" data-act="gotoSunday" data-date="${sel}">🙌 이 주일 순서 보기</button>` : ''}
        <button class="ghost small" data-act="addMinute" data-date="${sel}">📝 회의록 쓰기</button>
      </div>
    </section>
    <section class="card no-print">
      <h2>${m}월 일정 ${inMonth.length}</h2>
      ${inMonth.length ? `<ul class="list">${inMonth.map(eventLi).join('')}</ul>` : empty('이 달 일정이 없습니다')}
    </section>`;
}

/** 인쇄용 달력: 칸마다 그날 일정을 모두(잘리지 않게) 적음. 화면에서는 숨김 */
function printMonth(y, m) {
  const lead = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  const cells = Array.from({ length: lead }, () => '<td class="blank"></td>');
  for (let d = 1; d <= days; d++) {
    const day = `${y}-${pad(m)}-${pad(d)}`;
    const dow = (lead + d - 1) % 7;
    const evs = dayEvents(day);
    cells.push(`<td class="${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''}"><div class="pd">${d}</div>${evs.map((e) => `<div class="pev cat-${catKey(e.category)}">${e.time ? `<span class="pt">${esc(e.time)}</span> ` : ''}${esc(e.title)}</div>`).join('')}</td>`);
  }
  while (cells.length % 7) cells.push('<td class="blank"></td>');
  const rows = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(`<tr>${cells.slice(i, i + 7).join('')}</tr>`);
  return `<table class="pcal print-only"><thead><tr>${'일월화수목금토'.split('').map((w, i) => `<th class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

/** 인쇄용 이달 역할표 (달력 아래 남는 자리에, 역할표 화면과 같은 주일 × 역할) */
function printSundays(y, m) {
  const key = `${y}-${pad(m)}`;
  const allMonth = rolesView().filter((r) => (r.date || '').slice(0, 7) === key);
  const monthRoles = allMonth.filter((r) => !isWedRole(r));
  const dates = [...new Set([...sundaysOfMonth(y, m), ...monthRoles.map((r) => r.date)])].sort();
  if (!dates.length) return '';
  const wedDates = wedDatesOf(y, m, allMonth);
  const wedT = wedDates.length ? `<table class="pwed"><thead><tr><th class="pdate">수요말씀</th>${WED_ROLES.map((t) => `<th>${esc(t)}</th>`).join('')}</tr></thead><tbody>${wedDates.map((d) => `<tr><th class="pdate">${fmt(d)}</th>${WED_ROLES.map((t) => `<td>${esc(allMonth.filter((r) => r.date === d && r.role === t).flatMap((r) => shown(r.person, r.personIds)).join(', '))}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '';
  const types = [...new Set([...roleTypes(), ...monthRoles.map((r) => r.role)])];
  const rows = dates.map((date) => {
    const p = parse(date).getDay() === 0 ? sundayPlan(date) : null;
    const off = p?.off && !monthRoles.some((r) => r.date === date);
    const head = `<th class="pdate">${fmt(date)}</th>`;
    if (off) return `<tr>${head}<td colspan="${types.length}">📌 ${esc(p.revival ? '대전도집회 주일' : `특별 일정${p.note ? ` · ${p.note}` : ''}`)}</td></tr>`;
    return `<tr>${head}${types.map((t) => { const who = monthRoles.filter((r) => r.date === date && r.role === t).flatMap((r) => shown(r.person, r.personIds)).join(', '); return `<td>${who ? esc(who) : ''}</td>`; }).join('')}</tr>`;
  }).join('');
  return `<div class="psun print-only"><h2>${m}월 역할표</h2>
    <table><thead><tr><th class="pdate">날짜</th>${types.map((t) => `<th>${esc(t)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>${wedT}</div>`;
}

function yearView() {
  const { y } = ui.sched;
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${y}-${pad(m)}`;
    const evs = schedEvents().filter((e) => e.category !== '공지' && (e.date || '').slice(0, 7) === key).sort(byDate);
    months.push(`<section class="card ym">
      <h3 data-act="gotoMonth" data-m="${m}" class="tap">${m}월</h3>
      ${evs.length ? `<ul class="ylist">${evs.map((e) => `<li data-act="editEvent" data-id="${e.id}" class="tap">
        <span class="yd">${e.endDate && e.endDate > e.date ? `${parse(e.date).getDate()}~${fmt(e.endDate)}` : `${parse(e.date).getDate()}일(${weekday(e.date)})`}</span>
        <span class="cat-${catKey(e.category)} ytitle">${esc(e.title)}</span></li>`).join('')}</ul>` : '<p class="muted small">-</p>'}
    </section>`);
  }
  return `
    <div class="monthnav">
      <button class="icon" data-act="schedYear" data-d="-1" aria-label="이전 해">◀</button>
      <b>${y}년 연간 일정</b>
      <button class="icon" data-act="schedYear" data-d="1" aria-label="다음 해">▶</button>
      <button class="ghost small" data-act="print">🖨 인쇄</button>
    </div>
    <h1 class="print-only">대구교회 농인선교부 ${y}년 연간 일정</h1>
    <div class="year-grid">${months.join('')}</div>`;
}

/* ================= 주일 순서 ================= */
const ALT = '구역·초청 격월';
const DEFAULT_TPL = {
  meetTime: '10:00', meetTitle: '봉사자 모임',
  worshipTime: '11:00', worshipTitle: '주일 말씀',
  worshipOrder: ['찬송', '암송', '설교', '광고'],
  fellowshipTime: '13:00', fellowshipTitle: '오후 교제 (점심식사 후)',
  fellowshipTypes: ['전체교제', '회별교제', '팀별교제', '구역교제', '초청교제', '자유교제'],
  rules: { 1: '전체교제', 2: '회별교제', 3: ALT, 4: '팀별교제', 5: '자유교제' },
  zoneOdd: false, // false: 짝수달 구역교제·홀수달 초청교제
  extraEvents: ['생월축하', '성경읽기 시상', '환영회', '환송회'],
  birthdayWeek: '1', // '' | '1'~'4' | 'last'
};
/** 예전 교제 이름 → 새 이름 */
const newFel = (f) => (f === '회별교제 후 팀별교제' ? '회별교제' : f);
const tpl = () => {
  const v = S.config.find((x) => x.key === 'sundayTemplate')?.value || {};
  const t = { ...DEFAULT_TPL, ...v, rules: { ...DEFAULT_TPL.rules, ...(v.rules || {}) } };
  if (t.worshipTitle === '말씀 예배') t.worshipTitle = '주일 말씀'; // 예전 이름 → 새 이름
  t.fellowshipTypes = [...new Set((t.fellowshipTypes || []).map(newFel))];
  t.rules = Object.fromEntries(Object.entries(t.rules).map(([k, r]) => [k, newFel(r)]));
  return t;
};
const weekOfMonth = (date) => Math.ceil(parse(date).getDate() / 7);
const isLastSundayOfMonth = (date) => addDays(date, 7).slice(0, 7) !== date.slice(0, 7);

function defaultFellowship(date) {
  const T = tpl();
  const r = T.rules[weekOfMonth(date)] || '';
  if (r !== ALT) return r;
  const odd = (parse(date).getMonth() + 1) % 2 === 1;
  return odd === T.zoneOdd ? '구역교제' : '초청교제';
}
function defaultExtras(date) {
  const bw = tpl().birthdayWeek;
  const hit = bw === 'last' ? isLastSundayOfMonth(date) : bw && String(weekOfMonth(date)) === String(bw);
  return hit ? ['생월축하'] : [];
}
const REVIVAL_SUN = '대전도집회 주일 집회 11:00~12:30';
function sundayPlan(date) {
  const doc = S.sundays.find((x) => x.id === date);
  // 대전도집회 주일: 따로 저장하지 않았으면 대전도집회 주일 집회로 대신함
  const revival = parse(date).getDay() === 0 && revivalOn(date);
  const auto = revival && !doc?.planned;
  return {
    saved: !!doc?.planned,
    revival,
    off: auto || !!doc?.off,
    details: doc?.details || {},
    extras: doc?.extras ?? defaultExtras(date),
    extraNote: doc?.extraNote || '',
    fellowship: doc?.fellowship != null ? newFel(doc.fellowship) : defaultFellowship(date),
    fellowshipNote: doc?.fellowshipNote || '',
    felExtras: Array.isArray(doc?.felExtras) ? doc.felExtras : [], // 오후 교제 추가 순서
    felExtraNote: doc?.felExtraNote || '',
    meetNote: doc?.meetNote || '',
    note: doc?.note || (auto ? REVIVAL_SUN : ''),
  };
}
const birthdaysIn = (month) => S.members
  .filter((m) => m.birth && m.status !== '이사·전출' && parse(m.birth).getMonth() + 1 === month)
  .sort((a, b) => parse(a.birth).getDate() - parse(b.birth).getDate());
const personsFor = (date, role) => rolesView().filter((r) => r.date === date && r.role === role).flatMap((r) => shown(r.person, r.personIds)).join(', ');
/** 그날 역할 배정 (겸임 점검용) */
const roleEntries = (date) => rolesView().filter((r) => r.date === date).map((r) => ({ id: r.id, role: r.role, names: shown(r.person, r.personIds), ids: r.personIds || [] }));

function sundayCard(date, compact = false) {
  const T = tpl();
  const p = sundayPlan(date);
  const month = parse(date).getMonth() + 1;
  const interp = T.worshipOrder.includes('통역') ? '' : personsFor(date, '통역');
  const bdays = p.extras.includes('생월축하') || p.felExtras.includes('생월축하') ? birthdaysIn(month) : [];
  const bdayLine = bdays.length ? `<div class="small">🎂 ${bdays.map((m) => `${esc(m.name)}(${parse(m.birth).getDate()}일)`).join(', ')}</div>` : '';
  const head = compact
    ? `<div class="card-head"><h2>🙌 ${date === nextSunday() ? '이번 주일' : fmt(date)} 순서</h2><a href="#/sunday" class="more">월별 순서</a></div>
       <div class="muted small" style="margin-top:-6px">${fmtLong(date)}</div>`
    : `<div class="card-head"><h2>${fmt(date)} <span class="muted small">${weekOfMonth(date)}째 주일</span></h2>
       <span>${p.saved ? '' : chip('기본값', 'new')} <button class="ghost small" data-act="editSunday" data-date="${date}">편집</button></span></div>`;
  const body = p.off
    ? p.revival && p.note === REVIVAL_SUN ? `<p class="special">📌 ${REVIVAL_SUN}</p>`
      : `<p class="special">📌 ${p.revival ? '대전도집회 주일' : '특별 일정'}${p.note ? ` · ${esc(p.note)}` : ''}</p>`
    : `<div class="prog">
      <div class="blk"><span class="tm">${esc(T.meetTime)}</span><div class="grow"><b>${esc(T.meetTitle)}</b>
        ${p.meetNote ? `<div class="small muted">${esc(p.meetNote)}</div>` : ''}</div></div>
      <div class="blk"><span class="tm">${esc(T.worshipTime)}</span><div class="grow"><b>${esc(T.worshipTitle)}</b>
        ${interp ? `<span class="small muted"> · 통역 ${esc(interp)}</span>` : ''}
        <ol class="order">
          ${T.worshipOrder.map((o) => {
            const who = personsFor(date, o);
            const d = o === RECITE ? '' : p.details[o]; // 암송은 책임자만 (구절은 찬송·암송 탭)
            const vid = d && PRAISE_KINDS.includes(o) ? safeUrl(matchItem(o, d, S.library)?.video) : '';
            return `<li><span class="ol">${esc(o)}</span><span class="grow">${who ? esc(who) : '<span class="muted">미정</span>'}${d ? `<span class="small muted"> · ${esc(d)}</span>` : ''}${vid ? ` <a class="vlink small" href="${esc(vid)}" target="_blank" rel="noopener noreferrer">▶ 수어 영상</a>` : ''}</span></li>`;
          }).join('')}
          ${p.extras.length || p.extraNote ? `<li class="extra"><span class="ol">추가</span><span class="grow">${p.extras.map((x) => chip(x, 'ex')).join(' ')}
            ${p.extras.includes('생월축하') ? bdayLine : ''}
            ${p.extraNote ? `<div class="small muted">${esc(p.extraNote)}</div>` : ''}</span></li>` : ''}
        </ol></div></div>
      <div class="blk"><span class="tm">${esc(T.fellowshipTime)}</span><div class="grow"><b>${esc(T.fellowshipTitle)}</b>
        ${p.fellowship ? chip(p.fellowship, 'fel') : ''}
        ${p.fellowshipNote ? `<div class="small muted">${esc(p.fellowshipNote)}</div>` : ''}
        ${p.felExtras.length || p.felExtraNote ? `<ol class="order"><li class="extra"><span class="ol">추가</span><span class="grow">${p.felExtras.map((x) => chip(x, 'ex')).join(' ')}
          ${p.felExtras.includes('생월축하') && !p.extras.includes('생월축하') ? bdayLine : ''}
          ${p.felExtraNote ? `<div class="small muted">${esc(p.felExtraNote)}</div>` : ''}</span></li></ol>` : ''}</div></div>
    </div>
    ${p.note ? `<div class="note small">${esc(p.note)}</div>` : ''}`;
  const tline = compact ? ['pickup', 'dropoff'].map((kind) => {
    const pts = transportCfg()[kind] || [];
    if (!pts.length) return '';
    return `<div class="small">${TKIND[kind][2]} ${pts.map((pt) => {
      if (skipped(date, kind, pt)) return `${esc(pt.name)} <span class="muted">운행 안 함</span>`;
      const d = driverFor(date, kind, pt).name;
      const tm = timeFor(date, kind, pt);
      return `${esc(pt.name)}${tm.time ? ` <span class="${tm.changed ? 'chg' : 'muted'}">${esc(tm.time)}</span>` : ''} ${d ? `<b>${esc(d)}</b>` : '<span class="miss">미정</span>'}`;
    }).join(' · ')}</div>`;
  }).join('') : '';
  return `<section class="card sunday ${date === nextSunday() ? 'cur' : ''} ${compact ? 'tap' : ''}" ${compact ? `data-act="editSunday" data-date="${date}"` : ''}>${head}${body}
    ${tline ? `<a href="#/transport" class="tline">${tline}</a>` : ''}</section>`;
}

function sundaySubTabs(on) {
  return `<div class="seg">
    <a href="#/sunday" class="${on === 'sunday' ? 'on' : ''}">주일 순서</a>
    <a href="#/roles" class="${on === 'roles' ? 'on' : ''}">역할표</a>
    <a href="#/transport" class="${on === 'transport' ? 'on' : ''}">수송</a>
    <a href="#/praise" class="${on === 'praise' ? 'on' : ''}">찬송·암송</a>
  </div>`;
}

function viewSunday() {
  const { y, m } = ui.roles;
  const T = tpl();
  const bdays = birthdaysIn(m);
  return `
    ${sundaySubTabs('sunday')}
    <div class="monthnav">
      <button class="icon" data-act="sundayMonth" data-d="-1" aria-label="이전 달">◀</button>
      <b>${y}년 ${m}월 주일 순서</b>
      <button class="icon" data-act="sundayMonth" data-d="1" aria-label="다음 달">▶</button>
      <button class="ghost small" data-act="print">🖨</button>
    </div>
    <h1 class="print-only">대구교회 농인선교부 ${y}년 ${m}월 주일 순서</h1>
    <section class="card fixed">
      <div class="small">
        <b>고정 일정</b> · ${esc(T.meetTime)} ${esc(T.meetTitle)} · ${esc(T.worshipTime)} ${esc(T.worshipTitle)} · ${esc(T.fellowshipTime)} ${esc(T.fellowshipTitle)}
        ${bdays.length ? `<br>🎂 ${m}월 생일: ${bdays.map((x) => `${esc(x.name)}(${parse(x.birth).getDate()}일)`).join(', ')}` : ''}
      </div>
      <a href="#/settings" class="small">고정 일정·교제 순환 바꾸기 →</a>
    </section>
    ${sundaysOfMonth(y, m).map((d) => sundayCard(d)).join('')}
    <p class="muted small center">'기본값'은 고정 일정에서 자동으로 채운 순서입니다. 편집해서 저장하면 확정됩니다.</p>`;
}

/* ================= 찬송·암송 ================= */
const libraryOf = (kind) => S.library.filter((x) => x.kind === kind && !x.deleted)
  .sort((a, b) => (kind === '찬송' ? (Number(a.no) || 9999) - (Number(b.no) || 9999) : (a.ref || '').localeCompare(b.ref || '', 'ko')) || (a.title || '').localeCompare(b.title || '', 'ko'));

function viewPraise() {
  const kind = ui.praise.kind;
  const y = new Date().getFullYear();
  const usage = usageList(S.sundays, rolesView(), S.library).filter((u) => u.kind === kind);
  const st = usageStats(usage, y);
  const list = libraryOf(kind);
  const recent = usage.slice(0, 30);
  const orphans = [...new Map(usage.filter((u) => !u.item).map((u) => [u.text.trim(), u])).values()];
  const vbtn = (it) => { const v = safeUrl(it.video); return v ? `<a class="ghost small vlink" href="${esc(v)}" target="_blank" rel="noopener noreferrer">▶ 수어 영상</a>` : ''; };
  return `
    ${sundaySubTabs('praise')}
    <div class="seg" role="group" aria-label="찬송·암송">
      ${PRAISE_KINDS.map((k) => `<button type="button" class="${k === kind ? 'on' : ''}" data-act="praiseKind" data-v="${k}" aria-pressed="${k === kind}">${k === '찬송' ? '🎵 찬송' : '📖 암송'}</button>`).join('')}
    </div>
    ${kind === RECITE ? rotationCard() : ''}
    <section class="card wide">
      <div class="card-head"><h2>${kind} 목록 <span class="muted small">${list.length}</span></h2></div>
      ${list.length ? `<div class="searchbar"><input type="search" id="praiseSearch" placeholder="${kind === '찬송' ? '번호·제목' : '장절·본문'} 찾기" value="${esc(ui.praise.q)}" aria-label="${kind} 찾기"></div>
      <ul class="list" id="praiseList">${list.map((it) => {
        const u = st[it.id];
        return `<li class="row tap praise-item" data-act="editLibrary" data-id="${it.id}" data-search="${esc(`${itemText(it)} ${it.note || ''}`.toLowerCase())}">
          <div class="grow"><b>${esc(kind === RECITE ? (it.ref || itemLabel(it)) : itemLabel(it))}</b>
            <div class="small muted">${u ? `최근 ${fmt(u.last)} · ${y}년 ${u.year}회 · 모두 ${u.count}회` : '아직 기록 없음'}${it.note ? ` · ${esc(it.note)}` : ''}</div></div>
          ${vbtn(it)}
        </li>`;
      }).join('')}</ul><p class="muted small center" id="praiseNoMatch" hidden>찾는 ${kind}이(가) 없습니다</p>`
        : empty(`${kind} 목록이 비어 있습니다. ＋로 추가하세요.`)}
    </section>
    <section class="card">
      <h2>최근 주일 ${kind} 기록</h2>
      ${recent.length ? `<ul class="list">${recent.map((u) => `<li class="row">
        <div class="date-badge">${fmt(u.date)}</div>
        <div class="grow"><div>${esc(kind === RECITE ? verseRef(u.text) : u.text)}${u.item ? '' : ' <span class="chip tiny">목록에 없음</span>'}</div>${u.who ? `<div class="small muted">${esc(u.who)}</div>` : ''}</div>
        ${u.item ? vbtn(u.item) : ''}
      </li>`).join('')}</ul>` : empty('주일 순서에 저장된 기록이 없습니다')}
      <p class="muted small">주일 → 주일 순서 → 편집의 '${kind} 내용'에 적은 것이 여기에 모입니다.</p>
    </section>
    ${orphans.length ? `<section class="card">
      <h2>목록에 없는 기록 <span class="muted small">${orphans.length}</span></h2>
      <p class="small muted">누르면 목록에 추가합니다. 번호${kind === '암송' ? '(장절)' : ''}를 맞춰 두면 기록이 자동으로 연결됩니다.</p>
      <div class="chips">${orphans.slice(0, 20).map((u) => `<button type="button" class="ghost small" data-act="addFromUsage" data-text="${esc(u.text)}">＋ ${esc(kind === RECITE ? verseRef(u.text) : u.text)}</button>`).join('')}</div>
    </section>` : ''}
    ${fab('addLibrary', `${kind} 추가`)}`;
}

/** 월별 암송 기본 연도: 12월이고 이번 12월 암송이 없으면 다음 해 */
const rotYear = () => { const n = nextSunday(); return Number(n.slice(0, 4)) + (n.slice(5, 7) === '12' && !rotation()[n.slice(0, 7)] ? 1 : 0); };
function rotationCard() {
  const y = ui.praise.ry || rotYear();
  const rot = rotation();
  const cur = nextSunday().slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => `${y}-${pad(i + 1)}`).filter((k) => rot[k]?.person || rot[k]?.verse);
  const pending = rotationPlan(rot).ops.length;
  const vid = (v) => { const u = v && safeUrl(matchItem(RECITE, v, S.library)?.video); return u ? ` <a class="vlink small" href="${esc(u)}" target="_blank" rel="noopener noreferrer">▶ 수어 영상</a>` : ''; };
  return `<section class="card wide">
    <div class="card-head"><h2><button class="ghost small" data-act="rotYear" data-d="-1" aria-label="이전 해">◀</button> ${y}년 월별 암송 <button class="ghost small" data-act="rotYear" data-d="1" aria-label="다음 해">▶</button></h2><button class="ghost small" data-act="editRotation" data-y="${y}">수정</button></div>
    ${months.length ? `<ol class="rot">${months.map((k) => { const r = rot[k]; return `<li class="${k === cur ? 'on' : ''}"><span class="rm">${Number(k.slice(5))}월</span><div class="grow">
        <b>${r.person ? esc(displayNames(splitNames(r.person), r.ids, allMembers()).join(', ')) : '<span class="muted">담당 미정</span>'}</b>${k === cur ? ' <span class="chip tiny">이번 주일</span>' : ''}
        ${r.verse ? `<div class="small">📖 ${esc(verseRef(r.verse))}${vid(r.verse)}</div>` : ''}</div></li>`; }).join('')}</ol>
      ${pending ? `<p class="small"><button class="small" data-act="applyRotation">역할표·주일 순서에 반영 (${pending}건)</button></p>` : ''}
      <p class="muted small">저장하면 그 달 주일의 역할표 암송 담당과 주일 순서 암송 내용에 들어갑니다(지난 주일·대전도집회 주일 제외). 역할표나 주일 편집에서 따로 바꾼 주는 그대로 둡니다.</p>`
      : empty('월별 암송이 없습니다. 수정을 눌러 달마다 담당자와 구절을 적으세요.')}
  </section>`;
}

function rotationForm(y) {
  const rot = rotation();
  const names = peopleFor(RECITE);
  const verses = libraryOf(RECITE).map(itemText);
  const fields = [{ name: 'year', label: '연도', type: 'select', options: [String(y - 1), String(y), String(y + 1)] }];
  for (let i = 1; i <= 12; i++) {
    fields.push({ name: `m${i}`, label: `${i}월 담당`, type: 'datalist', options: names, placeholder: '비우면 없음' });
    fields.push({ name: `v${i}`, label: `${i}월 암송 구절`, type: 'datalist', options: verses, placeholder: '예: 시편 23:1-3' });
  }
  let moveFrom = '';
  const fill = (yy) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => { const r = rot[`${yy}-${pad(i + 1)}`] || {}; return [[`m${i + 1}`, r.person ? toInput(splitNames(r.person), r.ids) : ''], [`v${i + 1}`, r.verse || '']]; }).flat());
  openForm({
    title: '월별 암송',
    fields,
    values: { year: String(y), ...fill(y) },
    onSubmit: async (d) => {
      const yy = d.year;
      const prev = rotation();
      const next = Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith(`${yy}-`)));
      const amb = [];
      for (let i = 1; i <= 12; i++) {
        const who = (d[`m${i}`] || '').trim();
        const verse = (d[`v${i}`] || '').trim();
        if (!who && !verse) continue;
        const rm = who ? resolveMany(who, S.members) : { names: [], ids: [], ambiguous: [] };
        amb.push(...rm.ambiguous);
        next[`${yy}-${pad(i)}`] = { person: rm.names.join(', '), ids: rm.ids, verse };
      }
      await confirmPeople({ ambiguous: [...new Set(amb)] });
      if (moveFrom && moveFrom !== yy && await ask(`${moveFrom}년 월별 암송은 지울까요? (${yy}년으로 옮김)`, '지우기')) {
        for (const k of Object.keys(next)) if (k.startsWith(`${moveFrom}-`)) delete next[k];
      }
      const plan = rotationPlan(next, prev);
      await db.set('config', 'reciteRotation', { key: 'reciteRotation', value: next });
      await applyRotation(plan);
      if (plan.kept.length) toast(`직접 배정한 ${plan.kept.length}주(${plan.kept.map(fmt).join(', ')})는 그대로 두었습니다`);
    },
  });
  // 연도를 바꾸면 그 해 값으로 채움
  // 연도를 바꾸면 그 해 값으로 채움. 그 해가 비어 있으면 입력한 값을 그대로 두어 다른 해로 옮길 수 있게 함
  $modal.querySelector('#f_year')?.addEventListener('change', (e) => {
    const yy = e.target.value;
    const hasData = Object.keys(rotation()).some((k) => k.startsWith(`${yy}-`));
    const srcHas = Object.keys(rot).some((k) => k.startsWith(`${y}-`));
    if (!hasData && srcHas) { moveFrom = String(y); toast(`${yy}년은 비어 있어 입력한 값을 그대로 두었습니다. 저장하면 ${yy}년으로 들어갑니다`); return; }
    moveFrom = '';
    const v = fill(yy);
    for (const [k, val] of Object.entries(v)) { const el = $modal.querySelector(`[name="${k}"]`); if (el) el.value = val; }
  });
}

function applyPraiseFilter() {
  const q = ui.praise.q.trim().toLowerCase();
  let n = 0;
  document.querySelectorAll('.praise-item').forEach((li) => { li.hidden = !!q && !li.dataset.search.includes(q); if (!li.hidden) n++; });
  const nm = document.getElementById('praiseNoMatch');
  if (nm) nm.hidden = n > 0;
}

function libraryForm(it, preset = {}) {
  const kind = it?.kind || preset.kind || ui.praise.kind;
  const hymn = kind === '찬송';
  openForm({
    title: `${kind} ${it ? '수정' : '추가'}`,
    fields: [
      hymn ? { name: 'no', label: '찬송가 번호', type: 'number', placeholder: '예: 288' } : { name: 'ref', label: '장절', required: true, placeholder: '예: 시편 23:1' },
      { name: 'title', label: hymn ? '제목' : '첫 구절·제목', required: hymn, placeholder: hymn ? '예: 예수를 나의 구주 삼고' : '예: 여호와는 나의 목자시니' },
      { name: 'video', label: '수어 영상 주소 (선택)', type: 'url', placeholder: 'https://…' },
      { name: 'note', label: '메모', placeholder: hymn ? '예: 부활절, 새가족 환영' : '예: 1월 암송' },
    ],
    values: it || preset,
    onSubmit: async (d) => {
      if (d.video && !safeUrl(d.video)) { toast('영상 주소는 https:// 로 시작해야 합니다'); throw cancelled(); }
      const data = { kind, title: d.title, video: safeUrl(d.video), note: d.note, ...(hymn ? { no: d.no ? String(Number(d.no)) : '' } : { ref: d.ref }) };
      const dup = libraryOf(kind).find((x) => x.id !== it?.id && (hymn ? data.no && x.no === data.no : x.ref && x.ref.replace(/\s/g, '') === data.ref.replace(/\s/g, '')));
      if (dup && !await ask(`이미 목록에 있습니다: ${itemLabel(dup)}\n그래도 저장할까요?`, '저장')) throw cancelled();
      return it ? db.update('library', it.id, data) : db.add('library', data);
    },
    onDelete: it ? () => db.remove('library', it.id) : null,
  });
}

const DETAIL_HINT = { 찬송: '곡명·장', 암송: '본문 (예: 시편 23:1)', 설교: '제목·본문', 광고: '' };

function sundayForm(date) {
  const T = tpl();
  const p = sundayPlan(date);
  const order = T.worshipOrder;
  const roleList = order.includes('통역') ? order : [...order, '통역'];
  const fields = [
    { name: 'mode', label: '진행', type: 'select', options: ['평소대로', '특별 일정'] },
    { name: 'meetNote', label: `${T.meetTime} ${T.meetTitle} 메모`, placeholder: '예: 행사 준비 점검' },
  ];
  order.forEach((o, i) => {
    fields.push({ name: `p${i}`, label: `${o} 담당`, type: 'datalist', options: peopleFor(o, (m) => m.name), placeholder: '이름 (여러 명은 쉼표로)' });
    if (PRAISE_KINDS.includes(o)) fields.push({ name: `d${i}`, label: `${o} 내용 (목록에서 고르거나 직접 입력)`, type: 'datalist', options: libraryOf(o).map(itemText), placeholder: DETAIL_HINT[o] ?? '' });
    else fields.push({ name: `d${i}`, label: `${o} 내용`, placeholder: DETAIL_HINT[o] ?? '' });
  });
  if (!order.includes('통역')) fields.push({ name: 'interp', label: '통역 담당', type: 'datalist', options: peopleFor('통역', (m) => m.name), placeholder: '통역 봉사자' });
  const extraOpts = [...new Set([...T.extraEvents, ...p.extras])];
  fields.push(
    { name: 'extras', label: '추가 순서', type: 'checks', options: extraOpts },
    { name: 'extraNote', label: '추가 순서 메모', placeholder: '예: 환영 - 김OO 새가족 / 환송 - 이OO 이사' },
    { name: 'fellowship', label: `${T.fellowshipTitle} 종류`, type: 'select', options: ['', ...new Set([...T.fellowshipTypes, ...(p.fellowship ? [p.fellowship] : [])])] },
    { name: 'fellowshipNote', label: '교제 메모', placeholder: '예: 초청 대상, 장소' },
    { name: 'felExtras', label: `${T.fellowshipTitle.replace(/\s*\(.*\)$/, '')} 추가 순서`, type: 'checks', options: [...new Set([...T.extraEvents, ...p.felExtras])] },
    { name: 'felExtraNote', label: '교제 추가 순서 메모', placeholder: '예: 생일 케이크, 환송 - 이OO' },
    { name: 'note', label: '기타 메모', type: 'textarea', rows: 2 },
  );
  const values = {
    mode: p.off ? '특별 일정' : '평소대로',
    meetNote: p.meetNote, extras: p.extras, extraNote: p.extraNote,
    fellowship: p.fellowship, fellowshipNote: p.fellowshipNote, felExtras: p.felExtras, felExtraNote: p.felExtraNote, note: p.note,
    interp: personsFor(date, '통역'),
  };
  order.forEach((o, i) => { values[`p${i}`] = personsFor(date, o); values[`d${i}`] = p.details[o] || ''; });

  openForm({
    title: `${fmtLong(date)} 주일 순서`,
    fields,
    values,
    onSubmit: async (d) => {
      const details = {};
      order.forEach((o, i) => { if (d[`d${i}`]) details[o] = d[`d${i}`]; });
      await saveSunday(date, {
        planned: true, off: d.mode !== '평소대로', details, extras: d.extras, extraNote: d.extraNote,
        fellowship: d.fellowship, fellowshipNote: d.fellowshipNote, felExtras: d.felExtras, felExtraNote: d.felExtraNote, meetNote: d.meetNote, note: d.note,
      });
      // 담당자는 역할표(roles)와 같은 데이터로 저장
      for (const role of roleList) {
        const i = order.indexOf(role);
        const person = i >= 0 ? d[`p${i}`] : d.interp;
        const ex = S.roles.filter((r) => r.date === date && r.role === role);
        if (person) {
          if (!ex.length) await db.add('roles', { date, role, person });
          else {
            if (ex[0].person !== person) await db.update('roles', ex[0].id, { person });
            for (const r of ex.slice(1)) await db.remove('roles', r.id);
          }
        } else {
          for (const r of ex) await db.remove('roles', r.id);
        }
      }
    },
    onDelete: p.saved ? async () => {
      const keep = S.sundays.find((x) => x.id === date);
      await db.set('sundays', date, { date, transport: keep?.transport || {}, transportTimes: keep?.transportTimes || {}, transportSkip: keep?.transportSkip || [], transportNote: keep?.transportNote || '' });
    } : null,
  });
}

function templateSummary() {
  const T = tpl();
  const weeks = [1, 2, 3, 4, 5].map((w) => `${w}째 주 ${esc(T.rules[w] || '없음')}`).join(' · ');
  const bw = T.birthdayWeek === 'last' ? '마지막 주일' : T.birthdayWeek ? `${T.birthdayWeek}째 주일` : '자동 안 함';
  return `<div class="small">
    <div>${esc(T.meetTime)} ${esc(T.meetTitle)}</div>
    <div>${esc(T.worshipTime)} ${esc(T.worshipTitle)}: ${esc(T.worshipOrder.join(' → '))} → 추가 순서</div>
    <div>${esc(T.fellowshipTime)} ${esc(T.fellowshipTitle)}</div>
    <div class="muted">교제 순환: ${weeks}<br>격월: ${T.zoneOdd ? '홀수달 구역교제 · 짝수달 초청교제' : '짝수달 구역교제 · 홀수달 초청교제'}<br>생월축하: ${bw}</div>
  </div>`;
}

function templateForm() {
  const T = tpl();
  const ruleOpts = [{ value: '', label: '없음' }, ...T.fellowshipTypes.map((x) => ({ value: x, label: x })), { value: ALT, label: '구역교제·초청교제 격월' }];
  const ZONE = ['홀수달 구역교제 · 짝수달 초청교제', '짝수달 구역교제 · 홀수달 초청교제'];
  const csv = (v) => [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))];
  openForm({
    title: '주일 고정 일정',
    fields: [
      { name: 'meetTime', label: '봉사자 모임 시간', type: 'time' },
      { name: 'meetTitle', label: '봉사자 모임 이름' },
      { name: 'worshipTime', label: '말씀(예배) 시간', type: 'time' },
      { name: 'worshipTitle', label: '말씀(예배) 이름' },
      { name: 'worshipOrder', label: '예배 순서 (쉼표로 구분)', required: true },
      { name: 'extraEvents', label: '추가 순서 종류 (쉼표로 구분)' },
      { name: 'birthdayWeek', label: '생월축하 자동 넣기', type: 'select', options: [{ value: '', label: '자동 안 함' }, ...[1, 2, 3, 4].map((w) => ({ value: String(w), label: `${w}째 주일` })), { value: 'last', label: '마지막 주일' }] },
      { name: 'fellowshipTime', label: '오후 교제 시간', type: 'time' },
      { name: 'fellowshipTitle', label: '오후 교제 이름' },
      { name: 'fellowshipTypes', label: '교제 종류 (쉼표로 구분)', required: true },
      ...[1, 2, 3, 4, 5].map((w) => ({ name: `r${w}`, label: `${w}째 주일 교제`, type: 'select', options: ruleOpts })),
      { name: 'zone', label: '격월 순서', type: 'select', options: ZONE },
    ],
    values: {
      ...T,
      worshipOrder: T.worshipOrder.join(', '),
      extraEvents: T.extraEvents.join(', '),
      fellowshipTypes: T.fellowshipTypes.join(', '),
      zone: T.zoneOdd ? ZONE[0] : ZONE[1],
      ...Object.fromEntries([1, 2, 3, 4, 5].map((w) => [`r${w}`, T.rules[w] || ''])),
    },
    onSubmit: async (d) => {
      const value = {
        meetTime: d.meetTime, meetTitle: d.meetTitle,
        worshipTime: d.worshipTime, worshipTitle: d.worshipTitle, worshipOrder: csv(d.worshipOrder),
        extraEvents: csv(d.extraEvents), birthdayWeek: d.birthdayWeek,
        fellowshipTime: d.fellowshipTime, fellowshipTitle: d.fellowshipTitle, fellowshipTypes: csv(d.fellowshipTypes),
        rules: Object.fromEntries([1, 2, 3, 4, 5].map((w) => [w, d[`r${w}`]])),
        zoneOdd: d.zone === ZONE[0],
      };
      await db.set('config', 'sundayTemplate', { key: 'sundayTemplate', value });
      // 예배 순서에 새 항목이 생기면 역할 종류에도 추가
      const rt = roleTypes();
      const missing = value.worshipOrder.filter((o) => !rt.includes(o));
      if (missing.length) {
        const c = S.config.find((x) => x.key === 'roleTypes');
        const v = [...rt, ...missing];
        if (c) await db.update('config', c.id, { value: v });
        else await db.set('config', 'roleTypes', { key: 'roleTypes', value: v });
      }
    },
  });
}

/* ================= 수송 ================= */
const DEFAULT_TRANSPORT = {
  pickup: [
    { name: '경산터미널', time: '09:00', driver: '' },
    { name: '상인동', time: '09:10', driver: '' },
    { name: '둔산', time: '10:00', driver: '' },
  ],
  dropoff: [
    { name: '반야월', time: '', driver: '' },
    { name: '경산터미널', time: '', driver: '' },
    { name: '둔산', time: '', driver: '' },
    { name: '상인동', time: '', driver: '' },
  ],
};
const transportCfg = () => S.config.find((x) => x.key === 'transport')?.value || DEFAULT_TRANSPORT;
const TKIND = { pickup: ['P', '아침 픽업', '🌅'], dropoff: ['D', '오후 하차', '🌇'] };
/** 그 주일에 '운행 안 함'으로 표시한 지점인지 (sundays.transportSkip: ['P:지점', ...]) */
const tKey = (kind, pt) => `${TKIND[kind][0]}:${pt.name}`;
const skipped = (date, kind, pt) => (S.sundays.find((x) => x.id === date)?.transportSkip || []).includes(tKey(kind, pt));

/** sundays 문서를 다른 필드는 그대로 두고 일부만 저장 */
async function saveSunday(date, patch) {
  const cur = { ...(S.sundays.find((x) => x.id === date) || {}) };
  delete cur.id;
  await db.set('sundays', date, { ...cur, ...patch, date });
}

/** 해당 주일, 해당 지점의 운전자 (주일별 지정 > 기본 운전자) */
function driverFor(date, kind, point) {
  const t = S.sundays.find((x) => x.id === date)?.transport || {};
  const key = `${TKIND[kind][0]}:${point.name}`;
  const ids = S.sundays.find((x) => x.id === date)?.transportIds || {};
  if (key in t) return { name: shown(t[key], ids[key]).join(', '), names: splitNames(t[key]), ids: ids[key] || [], custom: true };
  return { name: shown(point.driver, point.driverIds).join(', '), names: splitNames(point.driver), ids: point.driverIds || [], custom: false };
}
/** 해당 주일, 해당 지점의 시간 (주일별 변경 > 기본 시간) */
function timeFor(date, kind, point) {
  const t = S.sundays.find((x) => x.id === date)?.transportTimes || {};
  const v = t[`${TKIND[kind][0]}:${point.name}`];
  return v ? { time: v, changed: v !== (point.time || '') } : { time: point.time || '', changed: false };
}
const ridersFor = (kind, pointName) =>
  activeMembers().filter((m) => m[kind] === pointName);

function transportBlock(date, kind) {
  const pts = transportCfg()[kind] || [];
  if (!pts.length) return '';
  const [, label, icon] = TKIND[kind];
  return `<div class="tblock"><div class="tlabel">${icon} ${label}</div>
    ${pts.map((pt) => {
      const d = driverFor(date, kind, pt);
      const tm = timeFor(date, kind, pt);
      const riders = ridersFor(kind, pt.name);
      if (skipped(date, kind, pt)) return `<div class="tpt off">
        <div class="tname">${esc(pt.name)}</div>
        <div class="tdrv"><span class="muted">⏸ 이번 주 운행 안 함</span></div>
      </div>`;
      return `<div class="tpt">
        <div class="tname">${esc(pt.name)}${tm.time ? ` <span class="${tm.changed ? 'chg' : 'muted'} small">${esc(tm.time)}${tm.changed ? ` (평소 ${esc(pt.time || '-')})` : ''}</span>` : ''}</div>
        <div class="tdrv">${d.name ? `🚐 <b>${esc(d.name)}</b>${d.custom ? '' : ' <span class="muted tiny-t">기본</span>'}` : '<span class="miss">운전자 미정</span>'}</div>
        ${riders.length ? `<div class="triders small muted">탑승 ${riders.length}: ${riders.map((m) => esc(m.name)).join(', ')}</div>` : ''}
      </div>`;
    }).join('')}</div>`;
}

function viewTransport() {
  const { y, m } = ui.roles;
  const sundays = sundaysOfMonth(y, m);
  const count = {};
  sundays.forEach((date) => ['pickup', 'dropoff'].forEach((kind) => (transportCfg()[kind] || []).filter((pt) => !skipped(date, kind, pt)).forEach((pt) => {
    driverFor(date, kind, pt).name.split(/\s*,\s*/).filter(Boolean).forEach((n) => { count[n] = (count[n] || 0) + 1; });
  })));
  const people = Object.entries(count).sort((a, b) => b[1] - a[1]);
  const noPoint = activeMembers().filter((x) => !x.pickup && !x.dropoff).length;
  return `
    ${sundaySubTabs('transport')}
    <div class="monthnav">
      <button class="icon" data-act="sundayMonth" data-d="-1" aria-label="이전 달">◀</button>
      <b>${y}년 ${m}월 수송</b>
      <button class="icon" data-act="sundayMonth" data-d="1" aria-label="다음 달">▶</button>
      <button class="ghost small" data-act="print">🖨</button>
    </div>
    <h1 class="print-only">대구교회 농인선교부 ${y}년 ${m}월 수송 운행표</h1>
    ${sundays.map((date) => `<section class="card sunday ${date === nextSunday() ? 'cur' : ''}">
      <div class="card-head"><h2>${fmt(date)}</h2><button class="ghost small" data-act="editTransport" data-date="${date}">운전자 지정</button></div>
      <div class="tgrid">${transportBlock(date, 'pickup')}${transportBlock(date, 'dropoff')}</div>
      ${S.sundays.find((x) => x.id === date)?.transportNote ? `<div class="note small">${esc(S.sundays.find((x) => x.id === date).transportNote)}</div>` : ''}
    </section>`).join('')}
    <section class="card">
      <h2>${m}월 운행 횟수</h2>
      ${people.length ? `<div class="chips">${people.map(([p, n]) => chip(`${p} ${n}`)).join('')}</div>` : empty('운전자가 정해지지 않았습니다')}
    </section>
    <section class="card">
      <div class="small">지점·시간·기본 운전자는 <a href="#/settings">설정 → 수송 지점</a>에서 바꿉니다.
      성도별 타는 곳·내리는 곳은 성도 정보에서 정합니다.${noPoint ? ` <span class="muted">(지점 미지정 성도 ${noPoint}명)</span>` : ''}</div>
    </section>`;
}

function transportForm(date) {
  const cfg = transportCfg();
  const names = peopleFor('수송 운전');
  const fields = [];
  const values = {};
  ['pickup', 'dropoff'].forEach((kind) => (cfg[kind] || []).forEach((pt, i) => {
    const name = `${kind}${i}`;
    fields.push({ name, label: `${TKIND[kind][2]} ${TKIND[kind][1]} · ${pt.name} 운전자`, type: 'datalist', options: names, placeholder: pt.driver ? `기본: ${pt.driver}` : '운전자 이름' });
    fields.push({ name: `${name}t`, label: `${pt.name} 시간${pt.time ? ` (평소 ${pt.time})` : ''}`, type: 'time' });
    const dr = driverFor(date, kind, pt);
    values[name] = toInput(dr.names, dr.ids);
    values[`${name}t`] = timeFor(date, kind, pt).time;
  }));
  const allPts = ['pickup', 'dropoff'].flatMap((kind) => (cfg[kind] || []).map((pt) => ({ value: tKey(kind, pt), label: `${TKIND[kind][2]} ${TKIND[kind][1]} · ${pt.name}${ridersFor(kind, pt.name).length ? '' : ' (탑승 등록 없음)'}` })));
  if (allPts.length) fields.push({ name: 'transportSkip', label: '이번 주 운행 안 함', type: 'checks', options: allPts, help: '타실 분이 없는 지점을 체크하면 운전자 미정 경고와 나의 할 일에서 빠집니다.' });
  values.transportSkip = S.sundays.find((x) => x.id === date)?.transportSkip || [];
  fields.push({ name: 'transportNote', label: '수송 메모', placeholder: '예: 둔산 픽업 10분 늦게 출발' });
  values.transportNote = S.sundays.find((x) => x.id === date)?.transportNote || '';
  openForm({
    title: `${fmtLong(date)} 수송`,
    fields, values,
    onSubmit: async (d) => {
      const transport = {};
      const transportIds = {};
      const transportTimes = {};
      const amb = [];
      ['pickup', 'dropoff'].forEach((kind) => (cfg[kind] || []).forEach((pt, i) => {
        const key = `${TKIND[kind][0]}:${pt.name}`;
        const rm = resolveMany(d[`${kind}${i}`], S.members);
        const v = rm.names.join(', ');
        const t = d[`${kind}${i}t`];
        amb.push(...rm.ambiguous);
        if (v !== splitNames(pt.driver).join(', ')) { transport[key] = v; transportIds[key] = rm.ids; } // 기본과 다를 때만 저장
        if (t && t !== (pt.time || '')) transportTimes[key] = t;
      }));
      await confirmPeople({ ambiguous: [...new Set(amb)] });
      const keys = new Set(allPts.map((x) => x.value));
      const transportSkip = (d.transportSkip || []).filter((k) => keys.has(k));
      await saveSunday(date, { transport, transportIds, transportTimes, transportSkip, transportNote: d.transportNote });
    },
  });
}

function transportSummary() {
  const cfg = transportCfg();
  const line = (pts) => pts.map((p) => `${esc(p.name)}${p.time ? ` ${esc(p.time)}` : ''}${p.driver ? ` (${esc(p.driver)})` : ''}`).join(' · ') || '없음';
  return `<div class="small"><div>🌅 아침 픽업: ${line(cfg.pickup || [])}</div><div>🌇 오후 하차: ${line(cfg.dropoff || [])}</div></div>`;
}

function transportCfgForm() {
  const cfg = transportCfg();
  const toText = (pts) => pts.map((p) => [p.name, p.time, p.driver].join(', ').replace(/(, )+$/, '')).join('\n');
  const parseLines = (t) => t.split('\n').map((l) => l.split(',').map((x) => x.trim())).filter((a) => a[0])
    .map(([name, time = '', driver = '']) => ({ name, time, driver, driverIds: resolveMany(driver, S.members).ids }));
  openForm({
    title: '수송 지점',
    fields: [
      { name: 'pickup', label: '🌅 아침 픽업 지점 — 한 줄에 하나: 지점, 시간, 기본 운전자', type: 'textarea', rows: 5, placeholder: '경산터미널, 09:20, 김OO\n둔산, 09:40\n상인동' },
      { name: 'dropoff', label: '🌇 오후 하차 지점 — 한 줄에 하나: 지점, 시간, 기본 운전자', type: 'textarea', rows: 5, placeholder: '반야월, 15:00, 이OO\n경산터미널' },
    ],
    values: { pickup: toText(cfg.pickup || []), dropoff: toText(cfg.dropoff || []) },
    onSubmit: ({ pickup, dropoff }) => db.set('config', 'transport', { key: 'transport', value: { pickup: parseLines(pickup), dropoff: parseLines(dropoff) } }),
  });
}

/* ================= 역할 ================= */
function roleForm(r, preset = {}) {
  const wed = isWedRole(r || preset); // 수요말씀 칸
  const kinds = wed ? WED_ROLES : roleTypes();
  const role0 = r?.role || preset.role || kinds[0];
  const names = peopleFor(role0);
  openForm({
    title: r ? '역할 수정' : '역할 배정',
    fields: [
      { name: 'date', label: '날짜', type: 'date', required: true },
      { name: 'role', label: wed ? '수요말씀 역할' : '역할', type: 'select', options: [...new Set([...kinds, ...(r ? [r.role] : [])])] },
      { name: 'person', label: '맡은 사람', type: 'datalist', options: names, required: true, placeholder: '이름 (여러 명은 쉼표로)' },
      { name: 'note', label: '메모', placeholder: '예: 찬송가 288장, 시편 23편' },
    ],
    values: r ? { ...r, person: toInput(splitNames(r.person), r.personIds) } : { date: nextSunday(), role: kinds[0], ...preset },
    onSubmit: async (d) => {
      const rm = resolveMany(d.person, S.members);
      await confirmPeople(rm);
      // 같은 날 다른 역할과 겹치면(겸임) 확인 — 의도한 겸임은 허용
      const mineE = { role: d.role, names: rm.names, ids: rm.ids };
      const dbl = doubleBooked([...roleEntries(d.date).filter((e) => !r || e.id !== r.id), mineE]).filter((x) => x.roles.includes(d.role));
      if (dbl.length && !await ask(`같은 날 이미 다른 역할을 맡은 사람이 있습니다:\n${dbl.map((x) => `${x.who} — ${x.roles.join(', ')}`).join('\n')}\n겸임으로 배정할까요?`, '겸임 배정')) throw cancelled();
      // 월별 순서로 들어간 칸을 손으로 고치면 그 주는 직접 배정으로 바뀜(월별 순서를 다시 저장해도 유지)
      const data = { ...d, person: rm.names.join(', '), personIds: rm.ids, ...(r?.fromRotation ? { fromRotation: false } : {}) };
      return r ? db.update('roles', r.id, data) : db.add('roles', data);
    },
    onDelete: r ? () => db.remove('roles', r.id) : null,
  });
  // 역할을 바꾸면 그 분야 사람이 먼저 나오게
  $modal.querySelector('#f_role')?.addEventListener('change', (e) => {
    const dl = $modal.querySelector('#f_person_list');
    if (dl) dl.innerHTML = dlOptions(peopleFor(e.target.value));
  });
}

function viewRoles() {
  const { y, m } = ui.roles;
  const key = `${y}-${pad(m)}`;
  const allMonth = rolesView().filter((r) => (r.date || '').slice(0, 7) === key);
  const monthRoles = allMonth.filter((r) => !isWedRole(r)); // 수요말씀 담당은 아래 표
  const dates = [...new Set([...sundaysOfMonth(y, m), ...monthRoles.map((r) => r.date)])].sort();
  const types = [...new Set([...roleTypes(), ...monthRoles.map((r) => r.role)])];
  const wedDates = wedDatesOf(y, m, allMonth);
  const t = today();
  const count = {};
  allMonth.forEach((r) => shown(r.person, r.personIds).forEach((p) => {
    count[p] = (count[p] || 0) + 1;
  }));
  const dblOf = Object.fromEntries([...dates, ...wedDates].map((d) => [d, new Set(doubleBooked(roleEntries(d)).map((x) => x.who))]));
  const cell = (d, rt) => {
    const rs = allMonth.filter((r) => r.date === d && r.role === rt);
    return `<td class="tap" data-act="editRoleCell" data-date="${d}" data-role="${esc(rt)}">
      ${rs.length ? rs.map((r) => `<div>${shown(r.person, r.personIds).map((n) => (dblOf[d].has(n) ? `<span class="dbl" title="같은 날 다른 역할도 맡음">${esc(n)}<span class="sr">(겸임)</span> ⚠</span>` : esc(n))).join(', ')}</div>${r.fromRotation ? '<div class="muted tiny-t">월별 순서</div>' : ''}${r.note ? `<div class="muted tiny-t">${esc(r.note)}</div>` : ''}`).join('') : '<span class="plus">＋</span>'}</td>`;
  };
  const people = Object.entries(count).sort((a, b) => b[1] - a[1]);
  return `
    ${sundaySubTabs('roles')}
    <div class="monthnav">
      <button class="icon" data-act="rolesMonth" data-d="-1" aria-label="이전 달">◀</button>
      <b>${y}년 ${m}월 역할표</b>
      <button class="icon" data-act="rolesMonth" data-d="1" aria-label="다음 달">▶</button>
      <button class="ghost small" data-act="print">🖨</button>
    </div>
    <h1 class="print-only">대구교회 농인선교부 ${y}년 ${m}월 역할표</h1>
    <div class="table-wrap">
      <table class="roles">
        <thead><tr><th>날짜</th>${types.map((rt) => `<th>${esc(rt)}</th>`).join('')}</tr></thead>
        <tbody>${dates.map((d) => `<tr class="${d === nextSunday() ? 'cur' : ''} ${d < t ? 'past' : ''}">
          <th>${fmt(d)}</th>
          ${types.map((rt) => cell(d, rt)).join('')}
        </tr>`).join('')}</tbody>
      </table>
    </div>
    ${wedDates.length ? `<h2 class="wed-h">수요말씀</h2>
    <div class="table-wrap wed-wrap">
      <table class="roles wed-roles">
        <thead><tr><th>날짜</th>${WED_ROLES.map((rt) => `<th>${esc(rt)}</th>`).join('')}</tr></thead>
        <tbody>${wedDates.map((d) => `<tr class="${d < t ? 'past' : ''}"><th>${fmt(d)}</th>${WED_ROLES.map((rt) => cell(d, rt)).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>` : ''}
    <p class="muted small center">칸을 누르면 배정·수정할 수 있습니다. 주일이 아닌 날은 ＋ 버튼으로 추가하세요. ⚠ = 같은 날 다른 역할도 맡음(겸임)</p>
    <section class="card">
      <h2>${m}월 섬김 횟수</h2>
      ${people.length ? `<div class="chips">${people.map(([p, n]) => chip(`${p} ${n}`)).join('')}</div>` : empty('아직 배정이 없습니다')}
    </section>
    ${fab('addRole', '역할 배정')}`;
}

/* ================= 설정 ================= */
/* ================= 회의록 ================= */
const MEETING_KINDS = ['봉사자 모임', '봉사자 교제', '임원 회의', '구역장 모임', '농인회 회의', '기타'];
const minutesOf = (eventId) => S.minutes.filter((x) => x.eventId && x.eventId === eventId);
const minutesOn = (day) => S.minutes.filter((x) => x.date === day);
const volunteerNames = () => S.members.filter((m) => !isDeaf(m) && m.status !== '이사·전출').sort(byName).map((m) => m.name);
/** 분류 필터와 상관없이 그날의 모든 일정 (회의록 연결용) */
const allOn = (day) => [...regularOn(day), ...allEvents().filter((e) => e.category !== '공지' && onDay(e, day))].sort(byDate);
const MEETING_RE = /회의|모임|교제|협의|위원/;
const guessKind = (title = '') => MEETING_KINDS.find((k) => title.includes(k)) || (/회의/.test(title) ? '임원 회의' : '기타');
const todoLine = (t) => [t.text, toInput(splitNames(t.who), t.whoIds) || (t.due ? '-' : ''), t.due].filter(Boolean).join(' / ');
function parseTodos(text, old = []) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [t, who = '', due = ''] = l.split('/').map((x) => x.trim());
    const prev = old.find((o) => o.text === t);
    const w = who === '-' ? '' : who;
    const rm = resolveMany(w, S.members);
    return { text: t, who: rm.names.join(', '), whoIds: rm.ids, due, done: !!prev?.done };
  });
}
const openTodos = () => S.minutes.flatMap((mn) => (mn.todos || []).map((t, i) => ({ ...t, i, mn }))).filter((t) => !t.done)
  .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (b.mn.date || '').localeCompare(a.mn.date || ''));

function minuteForm(mn, preset = {}) {
  const v = mn || preset;
  const day = v.date || today();
  const evs = allOn(day);
  const vols = volunteerNames();
  const others = (v.attendees || []).filter((n) => !vols.includes(n));
  openForm({
    title: mn ? '회의록 수정' : `회의록 쓰기 · ${fmt(day)}`,
    fields: [
      { name: 'eventId', label: '연결할 일정', type: 'select', options: [{ value: '', label: '연결 안 함' }, ...evs.map((e) => ({ value: e.id, label: `${e.time ? `${e.time} ` : ''}${e.title}` }))] },
      { name: 'date', label: '날짜', type: 'date', required: true },
      { name: 'kind', label: '회의 종류', type: 'select', options: MEETING_KINDS },
      { name: 'title', label: '제목', placeholder: '비우면 일정 이름으로' },
      { name: 'attendees', label: '참석자 (봉사자)', type: 'checks', options: vols },
      { name: 'guests', label: '그 밖의 참석자', placeholder: '예: 담임목사, 구역장 이상전' },
      { name: 'agenda', label: '안건', type: 'textarea', rows: 3, placeholder: '1. 행사 준비\n2. 수송 배정' },
      { name: 'content', label: '회의 내용', type: 'textarea', rows: 5 },
      { name: 'decisions', label: '결정 사항', type: 'textarea', rows: 3 },
      { name: 'todos', label: '할 일 (한 줄에 하나: 할 일 / 담당자 / 기한)', type: 'textarea', rows: 3, placeholder: '현수막 주문 / 정정표 / 2027-01-10\n간식 준비 / 장현숙' },
      { name: 'writer', label: '기록자' },
    ],
    values: {
      ...v, date: day, kind: v.kind || guessKind(evs.find((e) => e.id === v.eventId)?.title),
      guests: [v.guests, ...others].filter(Boolean).join(', '), todos: (v.todos || []).map(todoLine).join('\n'),
      writer: v.writer || user?.name || '',
    },
    onSubmit: async (d) => {
      const ev = allOn(d.date).find((e) => e.id === d.eventId);
      const data = { ...d, eventId: ev ? d.eventId : '', eventTitle: ev ? ev.title : '', todos: parseTodos(d.todos, mn?.todos),
        title: d.title || ev?.title || d.kind, updatedAt: Date.now() };
      if (mn) await db.update('minutes', mn.id, data);
      else location.hash = `#/minute/${await db.add('minutes', data)}`;
    },
    onDelete: mn ? async () => { await db.remove('minutes', mn.id); location.hash = '#/minutes'; } : null,
  });
}

function minuteLi(mn) {
  const todos = mn.todos || [];
  const left = todos.filter((t) => !t.done).length;
  return `<li><a href="#/minute/${mn.id}" class="row">
    <div class="date-badge">${fmt(mn.date)}</div>
    <div class="grow"><div><b>${esc(mn.title || mn.kind)}</b> ${chip(mn.kind || '회의', 'tiny')}</div>
      <div class="muted small clamp">${esc(mn.decisions || mn.agenda || mn.content || '')}</div>
      ${todos.length ? `<div class="small">${left ? `할 일 ${left}개 남음` : '✅ 할 일 완료'}</div>` : ''}</div></a></li>`;
}
const todoLi = (t, withSrc = false) => `<li class="row todo ${t.done ? 'done' : ''}">
  <button class="tick" data-act="toggleTodo" data-id="${t.mn.id}" data-i="${t.i}" aria-pressed="${!!t.done}" aria-label="완료 표시">${t.done ? '✓' : ''}</button>
  <div class="grow"><div>${esc(t.text)}</div>
    <div class="muted small">${esc([shown(t.who, t.whoIds).join(', '), t.due && `~${fmt(t.due)}`].filter(Boolean).join(' · '))}${t.due && !t.done && t.due < today() ? ' <b class="warn-text">기한 지남</b>' : ''}${withSrc ? ` · <a href="#/minute/${t.mn.id}">${esc(fmt(t.mn.date))} ${esc(t.mn.title || '')}</a>` : ''}</div></div></li>`;

function viewMinutes() {
  const kind = ui.minKind || '전체';
  const list = [...S.minutes].filter((x) => kind === '전체' || x.kind === kind).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const todos = openTodos();
  const kinds = MEETING_KINDS.filter((k) => S.minutes.some((x) => x.kind === k));
  let month = '';
  return `
    ${schedTabs('minutes')}
    ${todos.length ? `<section class="card"><h2>📌 남은 할 일 ${todos.length}</h2><ul class="list">${todos.slice(0, 8).map((t) => todoLi(t, true)).join('')}</ul></section>` : ''}
    ${kinds.length > 1 ? `<div class="filters" role="group" aria-label="회의 종류">${['전체', ...kinds].map((k) => `<button class="fchip ${kind === k ? 'on' : ''}" data-act="minKind" data-v="${esc(k)}" aria-pressed="${kind === k}">${esc(k)}</button>`).join('')}</div>` : ''}
    <section class="card">
      <h2>회의록 ${list.length}</h2>
      ${list.length ? list.map((mn) => {
        const m = (mn.date || '').slice(0, 7);
        const head = m !== month ? `${month ? '</ul>' : ''}<h3 class="dayhead">${Number(m.slice(0, 4))}년 ${Number(m.slice(5))}월</h3><ul class="list">` : '';
        month = m;
        return head + minuteLi(mn);
      }).join('') + '</ul>' : empty('아직 회의록이 없습니다. 일정 달력에서 날짜를 누르고 "회의록 쓰기"를 누르거나 ＋ 버튼으로 쓰세요.')}
    </section>
    ${fab('addMinute', '회의록 쓰기')}`;
}

function viewMinute(id) {
  const mn = S.minutes.find((x) => x.id === id);
  if (!mn) return empty('회의록을 찾을 수 없습니다') + '<p class="center"><a href="#/minutes">← 회의록</a></p>';
  const ev = mn.eventId ? allOn(mn.date).find((e) => e.id === mn.eventId) : null;
  const todos = (mn.todos || []).map((t, i) => ({ ...t, i, mn }));
  const block = (h, v) => (v ? `<h3>${h}</h3><div class="note pre">${esc(v)}</div>` : '');
  return `
    <a href="#/minutes" class="back no-print">← 회의록</a>
    <section class="card minute">
      <div class="card-head"><h2>${esc(mn.title || mn.kind)}</h2>
        <span class="no-print"><button class="ghost small" data-act="print">🖨</button> <button class="ghost small" data-act="editMinute" data-id="${mn.id}">수정</button></span></div>
      <div class="muted">${fmtLong(mn.date)} · ${esc(mn.kind || '')}</div>
      ${mn.eventTitle ? `<p class="small">📅 연결된 일정: <a href="#" data-act="gotoDay" data-date="${mn.date}">${esc(ev ? `${ev.time ? `${ev.time} ` : ''}${ev.title}` : mn.eventTitle)}</a></p>` : ''}
      ${(mn.attendees || []).length || mn.guests ? `<h3>참석자 ${(mn.attendees || []).length + (mn.guests ? mn.guests.split(/[,，]/).filter((x) => x.trim()).length : 0)}명</h3>
        <div class="chips">${(mn.attendees || []).map((n) => chip(n)).join('')}${mn.guests ? mn.guests.split(/[,，]/).map((n) => n.trim()).filter(Boolean).map((n) => chip(n, 'vol')).join('') : ''}</div>` : ''}
      ${block('안건', mn.agenda)}${block('회의 내용', mn.content)}${block('결정 사항', mn.decisions)}
      ${todos.length ? `<h3>할 일</h3><ul class="list">${todos.map((t) => todoLi(t)).join('')}</ul>` : ''}
      ${mn.writer ? `<p class="muted small" style="margin-top:12px">기록: ${esc(mn.writer)}</p>` : ''}
    </section>`;
}
const schedTabs = (on) => `<div class="seg">
  <a href="#/schedule" class="${on === 'month' ? 'on' : ''}" data-act="schedView" data-v="month">월별</a>
  <a href="#/schedule" class="${on === 'year' ? 'on' : ''}" data-act="schedView" data-v="year">연간</a>
  <a href="#/edu" class="${on === 'edu' ? 'on' : ''}">수어교육</a>
  <a href="#/minutes" class="${on === 'minutes' ? 'on' : ''}">회의록</a>
</div>`;

/* ================= 사진 한꺼번에 넣기 ================= */
async function loadBulk(all) {
  const { ok: files, bad } = checkBulkFiles(all);
  const list = [];
  for (const f of files) {
    if (/json/.test(f.type) || /\.json$/i.test(f.name)) {
      try {
        const j = JSON.parse(await f.text());
        let n = 0;
        (j.photos || []).forEach((p) => {
          if (typeof p?.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(p.photo) && p.photo.length < 2e6) { list.push({ no: p.no || list.length + 1, photo: p.photo, name: String(p.name || '') }); n++; }
          else bad.push({ name: `${f.name} #${p?.no ?? '?'}`, why: '사진 형식이 아님' });
        });
        if (!n && !(j.photos || []).length) bad.push({ name: f.name, why: '사진 묶음 형식이 아님' });
      } catch { bad.push({ name: f.name, why: '파일을 읽을 수 없음' }); }
    } else {
      try { list.push({ no: list.length + 1, photo: await shrinkPhoto(f), name: f.name.replace(/\.[^.]+$/, '') }); }
      catch { bad.push({ name: f.name, why: '사진을 열 수 없음(손상 또는 이 기기에서 지원하지 않는 형식)' }); }
    }
  }
  if (bad.length) {
    const head = bad.slice(0, 5).map((b) => `· ${b.name}: ${b.why}`).join('\n');
    await ask(`${bad.length}개 파일은 넣지 않습니다.\n${head}${bad.length > 5 ? `\n… 외 ${bad.length - 5}개` : ''}`, '알겠습니다');
  }
  if (!list.length) return toast('넣을 사진이 없습니다');
  // 사진에 이름이 붙어 있으면 같은 이름의 성도를 미리 골라 둠
  const byNm = Object.fromEntries(S.members.map((m) => [m.name, m.id]));
  ui.bulk = list.map((b) => ({ ...b, memberId: byNm[b.name] || '' }));
  location.hash = '#/photos';
  render();
}

function viewPhotos() {
  const B = ui.bulk || [];
  if (!B.length) return `<section class="card"><h2>📷 사진 한꺼번에 넣기</h2>
      <p class="small">사진 묶음 파일(JSON)이나 사진 여러 장을 고르면, 사진마다 이름을 골라 한 번에 넣을 수 있습니다.</p>
      <label class="ghost btnlike">사진·파일 고르기<input type="file" id="bulkFile" accept="application/json,.json,image/*" multiple hidden></label></section>`;
  const used = new Set(B.map((b) => b.memberId).filter(Boolean));
  const mems = [...S.members].sort((a, b) => (isDeaf(a) === isDeaf(b) ? byName(a, b) : isDeaf(a) ? -1 : 1));
  const label = (m) => `${m.name} (${isDeaf(m) ? m.group || '농인' : '봉사자'})${m.photo ? ' · 사진 있음' : ''}`;
  const picked = B.filter((b) => b.memberId).length;
  return `
    <section class="card">
      <h2>📷 사진에 이름 고르기</h2>
      <p class="small muted">사진마다 아래에서 이름을 고르세요. 고르지 않은 사진은 넣지 않습니다. 이미 사진이 있는 성도는 새 사진으로 바뀝니다.</p>
    </section>
    <div class="pgrid">${B.map((b, i) => `
      <div class="pcard ${b.memberId ? 'on' : ''}">
        <div class="pimg"><img src="${esc(b.photo)}" alt="사진 ${b.no}"><span class="pno">${b.no}</span></div>
        <select data-bulk="${i}" aria-label="사진 ${b.no} 이름">
          <option value="">이름 고르기</option>
          ${mems.map((m) => `<option value="${m.id}" ${b.memberId === m.id ? 'selected' : ''} ${used.has(m.id) && b.memberId !== m.id ? 'disabled' : ''}>${esc(label(m))}</option>`).join('')}
        </select>
      </div>`).join('')}</div>
    <div class="bulkbar">
      <span><b>${picked}</b> / ${B.length}장 골랐음</span>
      <button class="ghost" data-act="bulkCancel">취소</button>
      <button class="primary" data-act="bulkSave" ${picked ? '' : 'disabled'}>저장</button>
    </div>`;
}

/* ================= 알림 ================= */
const NOTIFY_BASE = ['공지', '농인선교부', REG]; // 기본으로 켜지는 알림
const NOTIFY_TIMES = [['eve', '전날 저녁 8시'], ['morn', '당일 아침 7시']];
function notifyPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem('dm_notify') || 'null');
    if (v && Array.isArray(v.cats)) return { cats: normCats(v.cats), times: Array.isArray(v.times) ? v.times : ['eve', 'morn'] };
  } catch { /* 기본값 */ }
  return { cats: [...NOTIFY_BASE], times: ['eve', 'morn'] };
}
async function saveNotifyPrefs(P) {
  try { localStorage.setItem('dm_notify', JSON.stringify(P)); } catch { /* 저장 못 해도 계속 */ }
  const token = pushTokenSaved();
  if (token) await db.update('pushSubs', token, { cats: P.cats, times: P.times, updatedAt: Date.now() }).catch(() => {});
}
const pushTokenSaved = () => { try { return localStorage.getItem('dm_push_token') || ''; } catch { return ''; } };
const notifySeen = () => { try { return JSON.parse(localStorage.getItem('dm_notify_seen') || '{}'); } catch { return {}; } };
/** 고른 분류의 그날 일정 (고정 일정 포함, 공지 제외) */
const notifyItemsOn = (day, cats) => [
  ...(cats.has(REG) ? [...sundayDigest(day), ...weeklyOn(day)] : []),
  ...allEvents().filter((e) => e.category !== '공지' && cats.has(e.category || '기타') && onDay(e, day)),
].sort(byDate);
const freshNotices = () => {
  const seen = notifySeen().noticeTs || 0;
  return S.events.filter((e) => e.category === '공지' && (e.createdAt || 0) > seen).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
};
function notifyCount() {
  const P = notifyPrefs();
  const cats = new Set(P.cats);
  const n = cats.has('공지') ? freshNotices().length : 0;
  return n + (notifySeen().day === today() ? 0 : notifyItemsOn(today(), cats).length);
}
function updateBell() {
  const b = document.getElementById('bellCount');
  if (!b) return;
  const n = user ? notifyCount() : 0;
  b.textContent = n > 9 ? '9+' : String(n);
  b.hidden = !n;
}
function markNotifySeen() {
  const ts = Math.max(0, ...S.events.filter((e) => e.category === '공지').map((e) => e.createdAt || 0));
  try { localStorage.setItem('dm_notify_seen', JSON.stringify({ noticeTs: ts, day: today() })); } catch { /* 무시 */ }
  updateBell();
}

/** 알림 스크립트와 같은 방식의 익명 기기 ID (토큰 원문은 보이지 않음) */
async function loadDevId() {
  const t = pushTokenSaved();
  if (!t || !crypto?.subtle || ui.devId) return;
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  ui.devId = 'dev-' + [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
  const el = document.getElementById('devId');
  if (el) el.textContent = ui.devId;
}
function pushState() {
  const ua = navigator.userAgent;
  if (store.mode !== 'firebase') return { msg: '체험 모드에서는 휴대폰 알림을 쓸 수 없습니다. 앱 안 알림(🔔)만 동작합니다.' };
  if (!store.vapidKey) return { msg: '관리자가 알림 키를 아직 설정하지 않았습니다. 지금은 앱을 열면 🔔에서 알림을 볼 수 있습니다.' };
  if (/KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\//i.test(ua)) return { msg: '카카오톡·네이버 등 앱 안 브라우저에서는 알림을 받을 수 없습니다. 오른쪽 위 메뉴에서 "다른 브라우저로 열기"(Chrome·Safari)를 눌러 주세요.' };
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;
  if (ios && !standalone) return { msg: 'iPhone·iPad는 Safari에서 공유 버튼(⬆) → "홈 화면에 추가"를 한 뒤, 홈 화면의 농인선교부 아이콘으로 열어야 알림을 받을 수 있습니다.' };
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return { msg: '이 브라우저는 휴대폰 알림을 지원하지 않습니다.' };
  if (Notification.permission === 'denied') return { msg: '이 기기에서 알림이 차단되어 있습니다. 브라우저(또는 휴대폰) 설정 → 사이트 설정 → 알림에서 허용으로 바꿔 주세요.' };
  if (pushTokenSaved() && Notification.permission === 'granted') return { on: true };
  return { can: true };
}

function viewNotify() {
  const P = notifyPrefs();
  const cats = new Set(P.cats);
  const t = today();
  const fresh = cats.has('공지') ? freshNotices() : [];
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(t, i)).map((d) => [d, notifyItemsOn(d, cats)]).filter(([, l]) => l.length);
  const dayName = (d) => (d === t ? '오늘' : d === addDays(t, 1) ? '내일' : fmtLong(d));
  const others = EVENT_CATS.filter((c) => !NOTIFY_BASE.includes(c) && c !== '공지');
  const catBtn = (c) => `<button class="fchip pick ${cats.has(c) ? 'on' : ''}" data-act="notifyCat" data-v="${esc(c)}" aria-pressed="${cats.has(c)}">${cats.has(c) ? '🔔' : '🔕'} ${esc(c)}</button>`;
  const ps = pushState();
  return `
    <section class="card">
      <h2>📢 새 공지 ${fresh.length || ''}</h2>
      ${fresh.length ? `<ul class="list">${fresh.map(eventLi).join('')}</ul>` : empty(cats.has('공지') ? '새 공지가 없습니다' : '공지 알림이 꺼져 있습니다')}
    </section>

    <section class="card">
      <div class="card-head"><h2>🔔 다가오는 일정 알림</h2><a href="#/schedule" class="more">달력</a></div>
      ${days.length ? days.map(([d, l]) => `<h3 class="dayhead">${dayName(d)}</h3><ul class="list">${l.map(eventLi).join('')}</ul>`).join('') : empty('7일 안에 알림 받을 일정이 없습니다')}
    </section>

    <section class="card">
      <h2>알림 받을 일정</h2>
      <p class="muted small">기본 알림</p>
      <div class="catf filters" role="group" aria-label="기본 알림">${['공지', ...NOTIFY_BASE.slice(1)].map(catBtn).join('')}</div>
      <p class="muted small">선택 알림 · 필요한 것만 켜세요</p>
      <div class="catf filters" role="group" aria-label="선택 알림">${others.map(catBtn).join('')}</div>
      <p class="muted small" style="margin-top:12px">알림 시간</p>
      <div class="catf filters" role="group" aria-label="알림 시간">${NOTIFY_TIMES.map(([k, l]) => `<button class="fchip pick ${P.times.includes(k) ? 'on' : ''}" data-act="notifyTime" data-v="${k}" aria-pressed="${P.times.includes(k)}">${esc(l)}</button>`).join('')}</div>
      <p class="muted small">새 공지는 올라온 뒤 1시간 안에 알려 드립니다. 이 설정은 기기마다 따로 저장됩니다.</p>
    </section>

    <section class="card">
      <h2>📱 이 기기에서 휴대폰 알림</h2>
      ${ps.on ? `<p>✅ 이 기기에서 알림을 받고 있습니다.</p>
        <div class="row small-btns"><button class="ghost small" data-act="testPush">테스트 알림 보기</button><button class="ghost small" data-act="disablePush">이 기기 알림 끄기</button></div>
        <p class="muted small">이 기기 알림 ID: <code id="devId">${esc(ui.devId || '…')}</code> <span class="muted">(관리자가 이 기기에만 시험 알림을 보낼 때 사용)</span></p>`
        : ps.can ? `<p class="small">앱을 닫아 두어도 휴대폰에 알림이 옵니다.</p><button class="primary" data-act="enablePush">🔔 이 기기에서 알림 받기</button>`
        : `<p class="small">${esc(ps.msg)}</p>`}
    </section>`;
}

function viewSettings() {
  const fb = store.mode === 'firebase';
  return `
    <section class="card">
      <h2>계정</h2>
      ${fb ? `<p>${esc(user.name)}<br><span class="muted small">${esc(user.email)}</span></p>
        <button class="ghost" data-act="signout">로그아웃</button>`
        : `<p><b>체험 모드</b>로 사용 중입니다. 데이터는 이 기기의 브라우저에만 저장되며, 다른 봉사자와 공유되지 않습니다.</p>
           <p class="muted small">함께 쓰려면 저장소의 README.md 안내대로 Firebase를 연결하세요. 연결 전에 "백업 내보내기"로 데이터를 저장해 두면 연결 후 "가져오기"로 옮길 수 있습니다.</p>`}
    </section>

    ${fb ? `<section class="card">
      <h2>내 권한</h2>
      <div class="chips">${rolesOf(user).map((r) => chip(ROLE_LABEL[r] || r)).join('')}</div>
    </section>` : ''}

    ${fb && can(user, 'accounts.manage') ? accountsCard() : ''}

    <section class="card">
      <h2>🔠 글씨 크기</h2>
      <p class="small">이 기기에서만 적용됩니다.</p>
      <div class="seg" role="group" aria-label="글씨 크기">
        <button type="button" class="${largeText() ? '' : 'on'}" data-act="textSize" data-v="normal" aria-pressed="${!largeText()}">보통</button>
        <button type="button" class="${largeText() ? 'on' : ''}" data-act="textSize" data-v="large" aria-pressed="${largeText()}">크게</button>
      </div>
    </section>

    <section class="card">
      <h2>🔔 알림</h2>
      <p class="small">공지·농인선교부 일정은 기본으로 알려 드리고, 다른 일정은 골라서 받을 수 있습니다.</p>
      <a href="#/notify" class="ghost small">알림 설정</a>
    </section>

    <section class="card">
      <h2>장기결석 기준</h2>
      <p class="small">상태가 '출석'·'새가족'인 성도가 <b>주일 말씀에 ${absenceWeeks() ? `${absenceWeeks()}주` : '-'} 연속 결석</b>하면 성도 정보에 '장기결석 · 자동'으로 표시합니다. 출석을 부르지 않은 주일은 세지 않고, 다시 출석하면 자동으로 풀립니다. 저장된 상태는 바꾸지 않습니다.</p>
      <div class="seg" role="group" aria-label="장기결석 기준">
        ${[0, 2, 3, 4, 6, 8, 12].map((w) => `<button type="button" class="${absenceWeeks() === w ? 'on' : ''}" data-act="absenceWeeks" data-v="${w}" aria-pressed="${absenceWeeks() === w}">${w ? `${w}주` : '끄기'}</button>`).join('')}
      </div>
    </section>

    <section class="card">
      <h2>주일 고정 일정</h2>
      ${templateSummary()}
      <button class="ghost small" data-act="editTemplate">수정</button>
    </section>

    <section class="card">
      <h2>주중 고정 일정</h2>
      <div class="small">${weeklyCfg().map((w) => `${DOW[w.dow]}요일 ${esc(w.time || '')} ${esc(w.title)}`).join('<br>') || '없음'}</div>
      <button class="ghost small" data-act="editWeekly">수정</button>
      ${(() => { const del = Object.entries(weeklyEx()).filter(([k, v]) => v?.off && k.slice(0, 10) >= today()).sort();
        return del.length ? `<h3 class="dayhead">이 날만 삭제한 일정</h3><ul class="list">${del.map(([k]) => `<li class="row"><span class="grow">${fmt(k.slice(0, 10))} ${esc(k.slice(11))}</span><button class="ghost small" data-act="restoreWeekly" data-k="${esc(k)}">되살리기</button></li>`).join('')}</ul>` : ''; })()}
    </section>

    <section class="card">
      <h2>수송 지점</h2>
      ${transportSummary()}
      <button class="ghost small" data-act="editTransportCfg">수정</button>
    </section>

    <section class="card">
      <h2>역할 종류</h2>
      <div class="chips">${roleTypes().map((r) => chip(r)).join('')}</div>
      <button class="ghost small" data-act="editRoleTypes">수정</button>
    </section>

    <section class="card">
      <h2>연간 일정 불러오기</h2>
      ${PRESETS.map((pr) => {
        const n = S.events.filter((e) => e.preset === pr.id).length;
        return `<p class="small">${esc(pr.title)} · ${pr.events.length}개<br><span class="muted">${n ? `${n}개 들어 있음` : '아직 넣지 않음'}</span></p>
          <div class="row gap wrap"><button class="ghost" data-act="importPreset" data-id="${pr.id}">📅 불러오기</button>
          ${n ? `<button class="ghost small" data-act="removePreset" data-id="${pr.id}">불러온 일정 지우기</button>` : ''}</div>`;
      }).join('')}
    </section>

    ${dupCard()}
    ${linkCard()}
    ${trashCard()}
    ${can(user, 'audit.read') ? `<section class="card">
      <h2>변경 이력</h2>
      <p class="muted small">누가 언제 어떤 기록을 바꿨는지(항목 이름만) 봅니다. 내용은 남기지 않습니다.</p>
      <button class="ghost" data-act="showAudit">최근 변경 이력 보기</button>
    </section>` : ''}

    <section class="card" data-perm="backup">
      <h2>백업</h2>
      <p class="muted small">데이터를 파일(JSON)로 내보내거나, 내보낸 파일을 다시 가져옵니다.
        <b>백업 파일에는 성도 연락처·심방 기록 등 개인정보가 들어 있습니다.</b> 관리자만 볼 수 있는 곳에 보관하고, 메신저 단체방·공개 폴더·깃허브에 올리지 마세요.
        계정 권한과 알림 등록 정보는 백업에 들어가지 않습니다.</p>
      <div class="row gap wrap">
        <button class="ghost" data-act="exportData">⬇ 백업 내보내기</button>
        <label class="ghost btnlike">⬆ 가져오기<input type="file" id="importFile" accept="application/json,.json" hidden></label>
        ${!fb ? '<button class="ghost" data-act="sampleData">예시 데이터 넣기</button>' : ''}
      </div>
    </section>

    <section class="card" data-perm="members.write">
      <h2>📷 사진 한꺼번에 넣기</h2>
      <p class="muted small">사진 묶음 파일(JSON)이나 사진 여러 장을 고른 뒤, 사진마다 성도 이름을 골라 한 번에 넣습니다.</p>
      <label class="ghost btnlike">사진·파일 고르기<input type="file" id="bulkFile" accept="application/json,.json,image/*" multiple hidden></label>
    </section>

    <section class="card">
      <h2>휴대폰 홈 화면에 추가</h2>
      <p class="small">• 아이폰(사파리): 공유 버튼 → <b>홈 화면에 추가</b><br>• 안드로이드(크롬): ⋮ 메뉴 → <b>홈 화면에 추가</b></p>
    </section>
    <p class="muted small center">대구교회 농인선교부 관리 앱</p>`;
}

/* ---- 계정·권한 관리 (관리자) ---- */
function accountsCard() {
  const list = [...S.allowed].sort((a, b) => (isEnabled(b) - isEnabled(a)) || a.id.localeCompare(b.id));
  const admins = list.filter((a) => isEnabled(a) && rolesOf(a).includes('admin')).length;
  return `<section class="card">
      <h2>봉사자 계정·권한</h2>
      <p class="muted small">여기 등록된 Google 계정만 앱에 들어올 수 있습니다. 새 계정은 <b>일반 열람</b>으로 시작하며, 필요한 권한만 더해 주세요.
        활성 관리자는 최소 1명이 남아야 합니다 (현재 ${admins}명).</p>
      <ul class="list">${list.map((a) => `
        <li class="row ${isEnabled(a) ? '' : 'off'}"><div class="grow">
          <div>${esc(a.name || '(이름 없음)')} ${a.id === user.email ? chip('나') : ''} ${isEnabled(a) ? '' : chip('중지됨', 'warn')}</div>
          <div class="muted small">${esc(a.id)}${a.memberId && memberById(a.memberId) ? ` · 명단: ${esc(memberById(a.memberId).name)}` : ''}</div>
          <div class="chips">${rolesOf(a).map((r) => chip(ROLE_LABEL[r] || r, 'tiny')).join('')}${Array.isArray(a.roles) && a.roles.length ? '' : ' <span class="muted small">(역할 미지정 → 일반 열람)</span>'}</div>
        </div>
        <button class="ghost small" data-act="editAccount" data-id="${esc(a.id)}">권한</button></li>`).join('')}</ul>
      <button class="ghost" data-act="addAllowed">＋ 봉사자 추가</button>
      <details class="small"><summary>권한 설명</summary>
        <ul>${ROLES.map((r) => `<li><b>${esc(r.label)}</b> — ${esc(r.desc)}</li>`).join('')}</ul></details>
    </section>`;
}

/** 계정 저장 전 확인: 마지막 관리자 보호 (규칙에서도 자기 자신은 막지만, 다른 관리자 해제는 여기서 막음) */
function guardAdmin(id, next) {
  if (!keepsAdmin(S.allowed, id, next)) throw new Error('활성 관리자가 최소 1명 남아야 합니다');
}

function accountForm(acct) {
  const id = acct.id;
  openForm({
    title: '계정 권한',
    fields: [
      { name: 'name', label: '이름' },
      { name: 'roles', label: '권한 (여러 개 가능)', type: 'checks', options: ROLES.map((r) => ({ value: r.key, label: r.label })),
        help: '관리자·심방 담당은 민감 정보를 볼 수 있습니다. 꼭 필요한 사람에게만 주세요.' },
      { name: 'enabled', label: '사용 상태', type: 'select', options: [{ value: 'on', label: '사용' }, { value: 'off', label: '중지 (로그인해도 들어올 수 없음)' }] },
      { name: 'memberId', label: '성도 명단의 본인 (홈 \'나의 할 일\'에 사용)', type: 'select',
        options: [{ value: '', label: '연결 안 함' }, ...[...S.members].sort(byName).map((m) => ({ value: m.id, label: labelOf(m, S.members) }))] },
    ],
    values: { name: acct.name || '', roles: rolesOf(acct), enabled: isEnabled(acct) ? 'on' : 'off', memberId: acct.memberId || '' },
    onSubmit: async ({ name, roles, enabled, memberId }) => {
      const next = { name, roles: roles.length ? roles : ['viewer'], enabled: enabled === 'on', memberId };
      guardAdmin(id, next);
      const before = rolesOf(acct);
      if (next.roles.includes('admin') && !before.includes('admin') && !await ask(`${id} 계정에 관리자 권한(계정·백업 관리)을 줄까요?`)) throw cancelled();
      await db.update('allowed', id, { ...next, updatedBy: user.email, updatedAt: Date.now() });
    },
    onDelete: id === user.email ? null : async () => {
      guardAdmin(id, null);
      await db.remove('allowed', id);
    },
  });
}

/* ---- 출석 중복 점검 (관리자·운영, 자동 삭제 없음) ---- */
function dupCard() {
  if (!can(user, 'attendance.delete')) return '';
  const rep = duplicateReport(RAW.attendance || []);
  return `<section class="card">
    <h2>출석 중복 점검</h2>
    ${rep.length ? `<p class="small">같은 날짜·같은 예배(예전 이름 포함)의 기록이 여러 개인 곳 <b>${rep.length}곳</b>. 자동으로 지우거나 합치지 않습니다.
      각 기록을 열어 확인한 뒤, 필요 없는 기록을 직접 삭제(휴지통)하세요.</p>
      <ul class="list">${rep.map((g) => `<li><b>${fmt(g.date)}</b> ${esc(g.names.join(' / '))} · 합치면 ${g.union}명
        <div class="small muted">${g.docs.map((d) => `${esc(d.service)} ${d.count}명${d.guests ? `+${d.guests}` : ''}${d.fixedId ? ' (새 방식)' : ''}`).join(' · ')}</div></li>`).join('')}</ul>`
    : '<p class="small">✔ 중복된 출석 기록이 없습니다.</p>'}
  </section>`;
}

/* ---- 담당자 연결 점검: 이름만 있는 예전 기록 → 성도 ID (동명이인 자동 확정 없음) ---- */
function linkItems() {
  const items = [];
  S.roles.forEach((r) => items.push({ ref: { col: 'roles', id: r.id }, label: `역할표 ${fmt(r.date)} ${r.role}`, names: splitNames(r.person), ids: r.personIds }));
  S.sundays.forEach((d) => Object.entries(d.transport || {}).forEach(([key, v]) =>
    items.push({ ref: { col: 'sundays', id: d.id, key }, label: `수송 ${fmt(d.id)} ${key.slice(2)}`, names: splitNames(v), ids: d.transportIds?.[key] })));
  ['pickup', 'dropoff'].forEach((kind) => (transportCfg()[kind] || []).forEach((pt, i) =>
    items.push({ ref: { col: 'config', kind, i }, label: `기본 운전자 ${pt.name}`, names: splitNames(pt.driver), ids: pt.driverIds })));
  S.minutes.forEach((mn) => (mn.todos || []).forEach((t, i) =>
    items.push({ ref: { col: 'minutes', id: mn.id, i }, label: `회의 할 일 ${fmt(mn.date)} ${t.text}`, names: splitNames(t.who), ids: t.whoIds })));
  return items;
}
function linkCard() {
  if (!can(user, 'schedule.write')) return '';
  const items = linkItems();
  const rep = linkReport(items, S.members);
  const amb = [...new Set(rep.ambiguous.map((x) => x.name))];
  const ext = [...new Set(rep.external.map((x) => x.name))];
  return `<section class="card">
    <h2>담당자 연결 점검</h2>
    <p class="muted small">역할표·수송·회의 할 일의 담당자를 성도 명단과 연결하면, 이름이 바뀌거나 같은 이름이 있어도 정확히 집계됩니다.</p>
    <ul class="small">
      <li>연결됨 ${rep.linked}건</li>
      <li>명단과 하나로 일치 → 연결 가능 <b>${rep.linkable.length}건</b></li>
      <li>동명이인이라 직접 골라야 함 ${amb.length ? `<b class="warn-text">${rep.ambiguous.length}건</b> (${amb.map(esc).join(', ')}) — 해당 칸을 열어 '이름 · 구역'으로 다시 고르세요` : '0건'}</li>
      <li>명단에 없는 이름(외부 설교자 등, 그대로 둠) ${ext.length ? `${rep.external.length}건 (${ext.slice(0, 8).map(esc).join(', ')}${ext.length > 8 ? ' …' : ''})` : '0건'}</li>
    </ul>
    ${rep.linkable.length ? '<button class="ghost" data-act="linkPeople">연결 가능한 기록 미리보기·연결</button>' : ''}
  </section>`;
}
async function linkPeople() {
  const items = linkItems();
  const rep = linkReport(items, S.members);
  if (!rep.linkable.length) return;
  const label = new Map(items.map((x) => [x.ref, x]));
  const preview = rep.linkable.slice(0, 12).map((l) => { const it = label.get(l.ref); return `· ${it.label}: ${it.names.join(', ')}`; }).join('\n');
  if (!await ask(`이름이 명단과 하나로 일치하는 ${rep.linkable.length}건에 성도 ID를 붙입니다. 이름·내용은 바뀌지 않습니다.\n${preview}${rep.linkable.length > 12 ? '\n…' : ''}\n연결할까요?`, '연결')) return;
  let ok = 0; let fail = 0;
  const run = async (fn) => { try { await fn(); ok++; } catch { fail++; } };
  const by = (col) => rep.linkable.filter((l) => l.ref.col === col);
  for (const l of by('roles')) await run(() => db.update('roles', l.ref.id, { personIds: l.ids }, 'roles.link'));
  const sunGroups = {};
  by('sundays').forEach((l) => { (sunGroups[l.ref.id] ||= []).push(l); });
  for (const [id, ls] of Object.entries(sunGroups)) {
    const cur = S.sundays.find((x) => x.id === id)?.transportIds || {};
    await run(() => db.update('sundays', id, { transportIds: { ...cur, ...Object.fromEntries(ls.map((l) => [l.ref.key, l.ids])) } }, 'sundays.link'));
  }
  if (by('config').length) {
    const cfg = JSON.parse(JSON.stringify(transportCfg()));
    by('config').forEach((l) => { cfg[l.ref.kind][l.ref.i].driverIds = l.ids; });
    await run(() => db.set('config', 'transport', { key: 'transport', value: cfg }));
  }
  const minGroups = {};
  by('minutes').forEach((l) => { (minGroups[l.ref.id] ||= []).push(l); });
  for (const [id, ls] of Object.entries(minGroups)) {
    await run(() => store.transaction('minutes', id, (cur) => {
      if (!cur) return null;
      const { id: _id, ...rest } = cur;
      const todos = (cur.todos || []).map((t, i) => { const l = ls.find((x) => x.ref.i === i); return l && t.who === label.get(l.ref).names.join(', ') ? { ...t, whoIds: l.ids } : t; });
      return { ...rest, todos };
    }));
  }
  toast(fail ? `${ok}건 저장, ${fail}건 실패 — 다시 시도하세요` : `연결을 저장했습니다 (${ok}개 문서)`);
}

/* ---- 휴지통: 논리 삭제된 성도·출석 되살리기 ---- */
function trashCard() {
  const ms = can(user, 'members.write') ? TRASH.members : [];
  const as = can(user, 'attendance.delete') ? TRASH.attendance : [];
  if (!can(user, 'members.write') && !can(user, 'attendance.delete')) return '';
  return `<section class="card">
    <h2>🗑 휴지통</h2>
    <p class="muted small">삭제한 성도와 출석 기록은 여기 보관되며 되살릴 수 있습니다. 삭제된 성도의 출석·심방 이력도 그대로 남아 있습니다.</p>
    ${ms.length || as.length ? `<ul class="list">
      ${ms.map((m) => `<li class="row"><div class="grow">👤 ${esc(m.name)} <span class="muted small">${m.deletedAt ? fmt(ymd(new Date(m.deletedAt))) : ''} 삭제</span></div>
        <button class="ghost small" data-act="restoreMember" data-id="${esc(m.id)}">되살리기</button></li>`).join('')}
      ${as.map((a) => `<li class="row"><div class="grow">✅ ${fmt(a.date)} ${esc(a.service)} ${(a.present || []).length}명</div>
        <button class="ghost small" data-act="restoreAtt" data-id="${esc(a.id)}">되살리기</button></li>`).join('')}
    </ul>` : '<p class="small">비어 있습니다.</p>'}
  </section>`;
}

/* ---- 변경 이력 보기 (관리자) ---- */
const AUDIT_LABEL = { create: '추가', set: '저장', update: '수정', delete: '삭제', softDelete: '휴지통으로', restore: '되살림', save: '저장', import: '가져오기', export: '내보내기' };
const COL_LABEL = { members: '성도', attendance: '출석', visits: '심방', events: '일정', roles: '역할표', sundays: '주일', courses: '수어교육', minutes: '회의록', config: '설정', library: '찬송·암송 목록', allowed: '계정', backup: '백업' };
async function showAudit() {
  let rows;
  try { rows = await store.recentAudit(100); } catch (e) { return toast('이력을 불러오지 못했습니다'); }
  $modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="변경 이력">
    <header><h2>최근 변경 이력</h2><button type="button" class="icon" data-close aria-label="닫기">✕</button></header>
    ${rows.length ? `<ul class="list small">${rows.map((r) => {
      const [c, op] = String(r.type || '').split('.');
      const when = r.at ? new Date(r.at) : null;
      return `<li><b>${esc(COL_LABEL[c] || c)} ${esc(AUDIT_LABEL[op] || op || '')}</b> <span class="muted">${when ? `${fmt(ymd(when))} ${pad(when.getHours())}:${pad(when.getMinutes())}` : ''}</span>
        <div class="muted">${esc(r.by || '')} · ${esc(r.docId || '')}${r.fields?.length ? ` · ${esc(r.fields.slice(0, 8).join(', '))}` : ''}</div></li>`;
    }).join('')}</ul>` : empty('이력이 없습니다')}
  </div>`;
  showModal();
  document.body.classList.add('modal-open');
}

/* ---- 백업 v2 ---- */
async function exportData() {
  if (!await ask('백업 파일에는 성도 연락처·심방 기록 등 개인정보가 들어 있습니다.\n관리자만 볼 수 있는 곳에 보관하고, 공개된 곳에 올리지 마세요.\n내보낼까요?', '내보내기')) return;
  const rows = Object.fromEntries(BACKUP_COLS.map((c) => [c, RAW[c] || S[c] || []]));
  const data = makeBackup(rows);
  store.audit('backup.export', 'backup', 'all', BACKUP_COLS);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `농인선교부-백업-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** 가져오기: 검사 → 미리보기(아무것도 쓰지 않음) → 선택한 방식으로 쓰기 → 실제 성공 건수 보고 */
async function importData(file) {
  let json;
  if (file.size > 30 * 1024 * 1024) return toast('파일이 너무 큽니다');
  try { json = JSON.parse(await file.text()); } catch { return toast('JSON 파일을 읽을 수 없습니다'); }
  const read = readBackup(json);
  const current = Object.fromEntries(BACKUP_COLS.map((c) => [c, RAW[c] || S[c] || []]));
  const pv = read.errors.length ? null : previewImport(read.data, current);
  ui.imp = { pv, read, name: file.name };
  importSheet();
}
function importSheet() {
  const { pv, read, name, result } = ui.imp;
  const rows = pv ? Object.entries(pv.summary).map(([c, x]) => `<tr><td>${esc(COL_LABEL[c] || c)}</td><td>${x.add}</td><td>${x.conflict}</td><td>${x.same}</td><td>${x.error ? `<b class="warn-text">${x.error}</b>` : 0}</td></tr>`).join('') : '';
  const tot = pv ? Object.values(pv.summary).reduce((a, x) => ({ add: a.add + x.add, conflict: a.conflict + x.conflict }), { add: 0, conflict: 0 }) : null;
  $modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="백업 가져오기">
    <header><h2>백업 가져오기</h2><button type="button" class="icon" data-close aria-label="닫기">✕</button></header>
    <p class="small muted">${esc(name)} · ${read.version ? `형식 v${read.version}` : ''}</p>
    ${read.errors.length ? `<div class="banner warn" role="alert"><b>가져올 수 없습니다</b><br>${read.errors.map(esc).join('<br>')}</div>` : `
      ${read.ignored?.length ? `<p class="small muted">권한·알림 정보(${esc(read.ignored.join(', '))})는 보안상 가져오지 않습니다.</p>` : ''}
      <div class="tablewrap"><table class="simple"><thead><tr><th></th><th>새로 추가</th><th>내용 다름</th><th>같음</th><th>오류</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${pv.problems.length ? `<details class="small"><summary>오류 ${pv.problems.length}건 (가져오지 않음)</summary><ul>${pv.problems.slice(0, 50).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
      ${pv.warnings.length ? `<details class="small"><summary>참고 ${pv.warnings.length}건</summary><ul>${pv.warnings.slice(0, 50).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
      ${result ? `<div class="banner ${result.fail.length ? 'warn' : ''}" role="status">${result.ok}건 저장 완료${result.fail.length ? `, <b>${result.fail.length}건 실패</b>` : ''}</div>` : ''}
      <form id="impForm">
        ${tot.conflict ? `<fieldset class="field full"><legend class="lab">내용이 다른 ${tot.conflict}건</legend>
          <label class="radio"><input type="radio" name="mode" value="skip" checked> 지금 앱의 내용 유지 (건너뛰기, 권장)</label>
          <label class="radio"><input type="radio" name="mode" value="overwrite"> 백업 파일 내용으로 덮어쓰기</label></fieldset>` : ''}
        <div class="form-actions">
          ${result?.fail.length ? `<button type="button" class="primary" data-imp="retry">실패 ${result.fail.length}건 다시 시도</button>`
            : `<button type="submit" class="primary" ${tot.add + tot.conflict && !result ? '' : 'disabled'}>가져오기 실행</button>`}
        </div>
      </form>`}
  </div>`;
  showModal();
  document.body.classList.add('modal-open');
  const f = $modal.querySelector('#impForm');
  f?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const overwrite = f.elements.mode?.value === 'overwrite';
    const list = writesFor(pv, { overwrite });
    if (!list.length) return toast('가져올 항목이 없습니다');
    if (!await ask(`${list.length}건을 저장합니다${overwrite ? ` (그중 ${list.filter((x) => x.kind === 'conflict').length}건은 덮어씀)` : ''}. 계속할까요?`, '저장')) return;
    runImport(list);
  });
  $modal.querySelector('[data-imp="retry"]')?.addEventListener('click', () => runImport(ui.imp.result.fail));
}
async function runImport(list) {
  const fail = [];
  let ok = 0;
  const btn = $modal.querySelector('#impForm button');
  for (const [i, w] of list.entries()) {
    if (btn) { btn.disabled = true; btn.textContent = `저장 중… ${i + 1}/${list.length}`; }
    try { await store.set(w.col, w.id, w.item); ok++; } catch (e) { fail.push(w); }
  }
  const prev = ui.imp.result;
  ui.imp.result = { ok: (prev?.ok || 0) + ok, fail };
  store.audit('backup.import', 'backup', 'import', [...new Set(list.map((w) => w.col))]);
  importSheet();
  toast(fail.length ? `${ok}건 저장, ${fail.length}건 실패` : `${ok}건 모두 저장했습니다`);
}

async function sampleData(silent = false) {
  if (!silent && S.members.length && !await ask('예시 데이터를 추가할까요?')) return;
  const names = [['김은혜', '1구역', ['수어', '문자'], '어머니회'], ['이소망', '1구역', ['수어', '영상통화'], '청년회'], ['박믿음', '2구역', ['수어', '필담'], '은장회'],
    ['최사랑', '2구역', ['구화', '문자'], '봉사회'], ['정기쁨', '1구역', ['수어'], '봉사회'], ['한평안', '2구역', ['수어', '영상통화'], '은장회']];
  await db.add('members', { name: '오다감', kind: '봉사자', position: '통역', status: '출석', comm: [] });
  await db.add('members', { name: '임섬김', kind: '봉사자', position: '수송', status: '출석', comm: [] });
  const ids = [];
  if (!S.config.find((x) => x.key === 'transport')) {
    await db.set('config', 'transport', { key: 'transport', value: {
      pickup: [{ name: '경산터미널', time: '09:00', driver: '임섬김' }, { name: '상인동', time: '09:10', driver: '최사랑' }, { name: '둔산', time: '10:00', driver: '' }],
      dropoff: [{ name: '반야월', time: '', driver: '임섬김' }, { name: '경산터미널', time: '', driver: '임섬김' }, { name: '둔산', time: '', driver: '' }, { name: '상인동', time: '', driver: '최사랑' }],
    } });
  }
  for (const [name, group, comm, club] of names) {
    ids.push(await db.add('members', {
      name, group, comm, club, position: name === '정기쁨' ? '구역장' : name === '최사랑' ? '구역장' : '', status: '출석', phone: '010-0000-0000', registered: '2024-03-03',
      birth: name === '김은혜' ? `1975-${pad(new Date().getMonth() + 1)}-15` : '',
      pickup: ['경산터미널', '둔산', '상인동', '', '경산터미널', '상인동'][ids.length],
      dropoff: ['경산터미널', '반야월', '상인동', '', '반야월', '둔산'][ids.length],
    }));
  }
  for (let w = 0; w < 6; w++) {
    const d = addDays(lastSunday(), -7 * w);
    await db.add('attendance', { date: d, service: '주일 말씀', present: ids.filter((_, i) => (i + w) % 4 !== 0), guests: w % 2 });
  }
  const s = nextSunday();
  await db.add('roles', { date: s, role: '통역', person: '오다감' });
  await db.add('roles', { date: s, role: '찬송', person: '김은혜' });
  await db.add('roles', { date: s, role: '암송', person: '박믿음' });
  await db.add('roles', { date: s, role: '설교', person: '담임목사' });
  await db.add('roles', { date: s, role: '광고', person: '한평안' });
  await db.set('sundays', s, { date: s, planned: true, details: { 찬송: '288장 예수를 나의 구주 삼고', 암송: '시편 23:1', 설교: '선한 목자 (요 10:11)' }, extras: ['환영회'], extraNote: '새가족 환영', meetNote: '행사 준비 점검' });
  await db.add('events', { title: '감사 예배', category: '예배', date: addDays(nextSunday(), 7), time: '11:00', place: '본당' });
  await db.add('events', { title: '농인 수련회', category: '행사', date: addDays(today(), 20), endDate: addDays(today(), 21), place: '경주' });
  await db.add('events', { title: '이번 주 수어 찬양 연습', category: '공지', date: today(), note: '예배 후 2층 소예배실에서 모입니다.' });
  await db.add('visits', { memberId: ids[2], date: addDays(today(), -3), kind: '심방', visitor: '담당 전도사', content: '어머니 병환으로 걱정이 많음', prayer: '어머니의 회복', followUp: '병원 방문 일정 잡기', done: false });
  {
    const vols = S.members.filter((m) => !isDeaf(m)).map((m) => m.id);
    const c = { title: '봉사자 수어교육 (예시)', total: 8, start: addDays(today(), 1), slots: ['수', '목', '토'], satWeeks: '1·3째 주',
      wedTime: '20:30', thuTime: '19:30', satTime: '14:00', avoid: [AVOID], target: '봉사자', instructor: '오다감', place: '소예배실', learners: vols };
    const sessions = TOPICS[8].map((topic, i) => ({ no: i + 1, topic, status: '예정', present: [], note: '' }));
    await db.add('courses', { ...c, sessions: reschedule(c, sessions) });
  }
  {
    const last = lastSunday();
    const vols = S.members.filter((m) => !isDeaf(m)).map((m) => m.name);
    await db.add('minutes', { date: last, eventId: `s-1-${last}`, eventTitle: '봉사자 모임', kind: '봉사자 모임', title: '봉사자 모임', attendees: vols, guests: '담당 전도사',
      agenda: '1. 감사 예배 준비\n2. 수송 운행', content: '감사 예배 통역은 2명이 번갈아 하기로 함. 수련회 장소 답사 필요.',
      decisions: '감사 예배 통역: 오다감 · 임섬김 교대', todos: [{ text: '수련회 장소 답사', who: '임섬김', due: addDays(today(), 7), done: false }, { text: '간식 주문', who: '오다감', due: '', done: true }], writer: '오다감' });
  }
  if (!silent) toast('예시 데이터를 넣었습니다');
}

/* ================= 이벤트 처리 ================= */
const ACTIONS = {
  notifyCat: (el) => {
    const P = notifyPrefs();
    const c = el.dataset.v;
    P.cats = P.cats.includes(c) ? P.cats.filter((x) => x !== c) : [...P.cats, c];
    saveNotifyPrefs(P); render();
  },
  notifyTime: (el) => {
    const P = notifyPrefs();
    const k = el.dataset.v;
    P.times = P.times.includes(k) ? P.times.filter((x) => x !== k) : [...P.times, k];
    saveNotifyPrefs(P); render();
  },
  enablePush: async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('알림이 허용되지 않았습니다'); render(); return; }
      toast('알림을 연결하는 중…');
      const token = await store.pushToken();
      const P = notifyPrefs();
      await db.set('pushSubs', token, { token, email: user.email, name: user.name || '', cats: P.cats, times: P.times, ua: navigator.userAgent.slice(0, 150), updatedAt: Date.now() });
      try { localStorage.setItem('dm_push_token', token); } catch { /* 무시 */ }
      toast('이 기기에서 알림을 받습니다');
    } catch (e) {
      console.error(e);
      toast('알림 연결 실패: ' + e.message);
    }
    ui.devId = '';
    render();
  },
  disablePush: async () => {
    const token = pushTokenSaved();
    if (token) await db.remove('pushSubs', token).catch(() => {});
    await store.dropPushToken();
    try { localStorage.removeItem('dm_push_token'); } catch { /* 무시 */ }
    ui.devId = '';
    toast('이 기기 알림을 껐습니다');
    render();
  },
  testPush: async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification('🔔 농인선교부 테스트 알림', { body: '이 기기에서 알림을 받을 수 있습니다.', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: '#/notify' } });
    } catch (e) { toast('알림 표시 실패: ' + e.message); }
  },
  signin: () => store.signIn().catch((e) => toast('로그인 실패: ' + e.message)),
  signout: () => store.signOut(),
  print: () => { try { window.print(); } catch { toast('인쇄는 휴대폰·PC 브라우저에서 열었을 때 됩니다'); } },

  addMember: () => memberForm(),
  editMember: (el) => memberForm(memberById(el.dataset.id)),
  viewPhoto: (el) => {
    const m = memberById(el.dataset.id);
    if (!m?.photo) return;
    $modal.innerHTML = `<div class="sheet photo-view" role="dialog" aria-modal="true" aria-label="${esc(m.name)} 사진">
      <header><h2>${esc(m.name)}</h2><button type="button" class="icon" data-close aria-label="닫기">✕</button></header>
      <img src="${esc(m.photo)}" alt="${esc(m.name)} 사진"></div>`;
    showModal();
    document.body.classList.add('modal-open');
  },
  memberStatus: (el) => {
    ui.memberStatus = el.dataset.v;
    document.querySelectorAll('.fchip[data-act=memberStatus]').forEach((b) => b.classList.toggle('on', b === el));
    applyMemberFilter();
  },
  memberKind: (el) => {
    ui.memberKind = el.dataset.v;
    document.querySelectorAll('.fchip[data-act=memberKind]').forEach((b) => b.classList.toggle('on', b === el));
    applyMemberFilter();
  },

  addVisit: (el) => visitForm(null, el.dataset.member),
  editVisit: (el) => visitForm(S.visits.find((v) => v.id === el.dataset.id)),
  visitDone: (el) => db.update('visits', el.dataset.id, { done: true }),

  attToggle: (el) => {
    const A = ui.att;
    const id = el.dataset.id;
    if (A.saving) return;
    if (A.present.has(id)) A.present.delete(id); else A.present.add(id);
    A.dirty = true;
    const st = document.getElementById('attState');
    if (st) st.textContent = '✏️ 저장 안 된 변경 있음';
    el.classList.toggle('on', A.present.has(id));
    el.setAttribute('aria-pressed', A.present.has(id));
    document.getElementById('attN').textContent = A.present.size;
    document.getElementById('attSplit').textContent = attSplit();
  },
  attAll: () => {
    activeMembers().forEach((m) => ui.att.present.add(m.id));
    ui.att.dirty = true;
    render();
  },
  attNone: () => {
    ui.att.present.clear();
    ui.att.dirty = true;
    render();
  },
  attSave: () => attSave(),
  attDelete: async () => {
    if (!await ask('이 날의 출석 기록을 삭제할까요? (설정 → 휴지통에서 되살릴 수 있습니다)')) return;
    try {
      await db.update('attendance', ui.att.id, { deleted: true, deletedAt: Date.now(), deletedBy: user.email }, 'attendance.softDelete');
      ui.att = null;
      loadAtt(document.getElementById('attDate').value, document.getElementById('attService').value);
      render();
    } catch (e) { toast('삭제 실패: ' + e.message); }
  },
  attLoad: async (el) => {
    if (ui.att?.dirty && !await ask('저장하지 않은 변경이 있습니다. 다른 기록을 열까요?')) return;
    loadAtt(el.dataset.date, el.dataset.service);
    render();
    window.scrollTo(0, 0);
  },

  addEvent: () => eventForm(),
  toggleCat: (el) => {
    const o = ui.sched.only;
    const c = el.dataset.v;
    if (o.has(c)) o.delete(c); else o.add(c);
    saveCats();
    render();
  },
  addMinute: (el) => {
    const day = el.dataset.date || (location.hash.startsWith('#/schedule') ? ui.sched.sel : today());
    const evs = allOn(day);
    const ev = evs.find((e) => MEETING_RE.test(e.title)) || null;
    minuteForm(null, { date: day, eventId: ev?.id || '' });
  },
  editMinute: (el) => minuteForm(S.minutes.find((x) => x.id === el.dataset.id)),
  toggleTodo: async (el) => {
    const mn = S.minutes.find((x) => x.id === el.dataset.id);
    if (!mn) return;
    const i = Number(el.dataset.i);
    const want = !mn.todos?.[i]?.done;
    try {
      await store.transaction('minutes', mn.id, (cur) => {
        if (!cur) return null;
        const { id: _id, ...rest } = cur;
        return { ...rest, todos: (cur.todos || []).map((t, k) => (k === i ? { ...t, done: want } : t)) };
      });
      store.audit('minutes.todo', 'minutes', mn.id, ['todos']);
    } catch (e) { toast('저장 실패: 연결을 확인하세요'); }
  },
  minKind: (el) => { ui.minKind = el.dataset.v; render(); },
  gotoDay: (el) => {
    const d = parse(el.dataset.date);
    Object.assign(ui.sched, { view: 'month', y: d.getFullYear(), m: d.getMonth() + 1, sel: el.dataset.date });
    location.hash = '#/schedule';
  },
  bulkCancel: () => { ui.bulk = null; location.hash = '#/members'; },
  bulkSave: async () => {
    const pick = (ui.bulk || []).filter((b) => b.memberId);
    const replace = pick.filter((b) => memberById(b.memberId)?.photo).length;
    if (!pick.length || !await ask(`${pick.length}명의 사진을 넣을까요?${replace ? ` (이미 사진이 있는 ${replace}명은 바뀝니다)` : ''}`, '넣기')) return;
    toast('사진을 넣는 중…');
    for (const b of pick) await db.update('members', b.memberId, { photo: b.photo });
    ui.bulk = null;
    toast(`${pick.length}명의 사진을 넣었습니다`);
    location.hash = '#/members';
  },
  catMore: () => {
    ui.sched.catOpen = !ui.sched.catOpen;
    try { localStorage.setItem('dm_ui_catopen', ui.sched.catOpen ? '1' : ''); } catch { /* 무시 */ }
    render();
  },
  catAll: () => {
    ui.sched.only.clear();
    saveCats();
    render();
  },
  importPreset: async (el) => {
    const pr = PRESETS.find((x) => x.id === el.dataset.id);
    const have = new Map(S.events.map((e) => [e.id, e]));
    const F = ['category', 'title', 'date', 'endDate', 'time', 'place', 'note'];
    const fresh = pr.events.filter((e) => !have.has(e.id));
    const changed = pr.events.filter((e) => have.has(e.id) && F.some((f) => (have.get(e.id)[f] || '') !== (e[f] || '')));
    if (!fresh.length && !changed.length) return toast('이미 최신 일정이 모두 들어 있습니다');
    const msg = [fresh.length && `새 일정 ${fresh.length}개 추가`, changed.length && `바뀐 일정 ${changed.length}개 고침 (앱에서 직접 고친 내용은 덮어씀)`].filter(Boolean).join('\n');
    if (!await ask(`${pr.title}\n${msg}\n계속할까요?`)) return;
    for (const e of [...fresh, ...changed]) await db.set('events', e.id, e);
    toast(`${fresh.length + changed.length}개 일정을 반영했습니다`);
  },
  removePreset: async (el) => {
    const pr = PRESETS.find((x) => x.id === el.dataset.id);
    const mine = S.events.filter((e) => e.preset === pr.id);
    if (!mine.length || !await ask(`불러온 ${pr.id}년 일정 ${mine.length}개를 모두 지울까요? (직접 추가한 일정은 그대로)`)) return;
    for (const e of mine) await db.remove('events', e.id);
    toast('지웠습니다');
  },
  addNotice: () => eventForm(null, { category: '공지', date: today() }),
  editEvent: (el) => {
    const id = el.dataset.id;
    if (id.startsWith('w-')) return weeklyOccForm(id);
    if (id.startsWith('s-')) { ACTIONS.gotoSunday({ dataset: { date: id.slice(4) } }); return; }
    if (id.startsWith('c-')) { location.hash = `#/edu/${id.split('-')[1]}`; return; }
    eventForm(S.events.find((e) => e.id === id));
  },
  addCourse: () => courseForm(),
  editCourse: (el) => courseForm(S.courses.find((c) => c.id === el.dataset.id)),
  editSession: (el) => sessionForm(S.courses.find((c) => c.id === el.dataset.id), Number(el.dataset.i)),
  reschedCourse: async (el) => {
    const c = S.courses.find((x) => x.id === el.dataset.id);
    if (!await ask('완료·취소하지 않은 회기의 날짜를 설정(요일·쉬는 날·대전도집회 기간)에 맞춰 다시 잡을까요?')) return;
    await db.update('courses', c.id, { sessions: reschedule(c, (c.sessions || []).map((s) => ({ ...s }))) });
    toast('날짜를 다시 잡았습니다');
  },
  courseLearners: (el) => {
    const c = S.courses.find((x) => x.id === el.dataset.id);
    const ms = [...S.members].sort((a, b) => (isDeaf(a) ? 1 : 0) - (isDeaf(b) ? 1 : 0) || byName(a, b));
    openForm({
      title: '수강생 선택',
      fields: [{ name: 'l', label: '수강생 (봉사자 먼저)', type: 'checks', options: ms.map((m) => m.name) }],
      values: { l: (c.learners || []).map((mid) => memberById(mid)?.name).filter(Boolean) },
      onSubmit: ({ l }) => db.update('courses', c.id, { learners: l.map((n) => ms.find((m) => m.name === n)?.id).filter(Boolean) }),
    });
  },
  editWeekly: () => weeklyForm(),
  schedView: (el) => { ui.sched.view = el.dataset.v; if (!location.hash.startsWith('#/schedule')) location.hash = '#/schedule'; else render(); },
  schedMonth: (el) => {
    const s = ui.sched;
    const d = new Date(s.y, s.m - 1 + Number(el.dataset.d), 1);
    s.y = d.getFullYear(); s.m = d.getMonth() + 1;
    s.sel = `${s.y}-${pad(s.m)}-01`;
    render();
  },
  schedYear: (el) => { ui.sched.y += Number(el.dataset.d); render(); },
  schedToday: () => {
    const d = new Date();
    Object.assign(ui.sched, { y: d.getFullYear(), m: d.getMonth() + 1, sel: today() });
    render();
  },
  gotoMonth: (el) => {
    Object.assign(ui.sched, { view: 'month', m: Number(el.dataset.m), sel: `${ui.sched.y}-${pad(el.dataset.m)}-01` });
    render();
  },
  pickDay: (el) => {
    ui.sched.sel = el.dataset.date;
    render();
  },

  addRole: () => roleForm(null, ui.roles.y === new Date().getFullYear() && ui.roles.m === new Date().getMonth() + 1 ? {} : { date: sundaysOfMonth(ui.roles.y, ui.roles.m)[0] }),
  editRoleCell: (el) => {
    const { date, role } = el.dataset;
    const ex = S.roles.filter((r) => r.date === date && r.role === role);
    roleForm(ex[0] || null, { date, role });
  },
  rolesMonth: (el) => {
    const r = ui.roles;
    const d = new Date(r.y, r.m - 1 + Number(el.dataset.d), 1);
    r.y = d.getFullYear(); r.m = d.getMonth() + 1;
    render();
  },

  editSunday: (el) => sundayForm(el.dataset.date),
  editTemplate: () => templateForm(),
  sundayMonth: (el) => ACTIONS.rolesMonth(el),
  editTransport: (el) => transportForm(el.dataset.date),
  editTransportCfg: () => transportCfgForm(),
  gotoSunday: (el) => {
    const d = parse(el.dataset.date);
    Object.assign(ui.roles, { y: d.getFullYear(), m: d.getMonth() + 1 });
    location.hash = '#/sunday';
  },
  editOrg: () => {
    const o = orgInfo();
    openForm({
      title: '농인선교부 임원',
      fields: [
        { name: 'head', label: '농인선교부장' },
        { name: 'staff', label: '총무' },
        { name: 'deafHead', label: '농인회장' },
      ],
      values: o,
      onSubmit: (d) => db.set('config', 'org', { key: 'org', value: d }),
    });
  },
  editRoleTypes: () => {
    const c = S.config.find((x) => x.key === 'roleTypes');
    openForm({
      title: '역할 종류',
      fields: [{ name: 'v', label: '쉼표(,)로 구분해서 입력', required: true }],
      values: { v: roleTypes().join(', ') },
      onSubmit: async ({ v }) => {
        const value = [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))];
        if (c) await db.update('config', c.id, { value });
        else await db.set('config', 'roleTypes', { key: 'roleTypes', value });
      },
    });
  },
  addAllowed: () => openForm({
    title: '봉사자 추가',
    fields: [
      { name: 'email', label: 'Google 계정 이메일', type: 'email', required: true },
      { name: 'name', label: '이름' },
    ],
    onSubmit: async ({ email, name }) => {
      const id = email.trim().toLowerCase();
      if (S.allowed.some((a) => a.id === id)) throw new Error('이미 등록된 계정입니다');
      await db.set('allowed', id, { name, roles: ['viewer'], enabled: true, addedBy: user.email, addedAt: Date.now() });
    },
  }),
  restoreMember: (el) => db.update('members', el.dataset.id, { deleted: false, restoredAt: Date.now() }, 'members.restore'),
  restoreAtt: async (el) => {
    const a = TRASH.attendance.find((x) => x.id === el.dataset.id);
    if (a && findSession(S.attendance, a.date, a.service).primary && !await ask('같은 날짜·예배에 다른 기록이 이미 있습니다. 되살리면 중복 점검 목록에 나타납니다. 계속할까요?')) return;
    await db.update('attendance', el.dataset.id, { deleted: false, restoredAt: Date.now() }, 'attendance.restore');
  },
  showAudit,
  linkPeople,
  homeSun: (el) => { ui.home.next = el.dataset.v === '1'; render(); },
  /** 홈에서 선택한 주일을 유지한 채 이동 */
  homeGo: async (el) => {
    const date = el.dataset.date;
    const to = el.dataset.to;
    const d = parse(date);
    Object.assign(ui.roles, { y: d.getFullYear(), m: d.getMonth() + 1 });
    if (to === 'attendance') {
      if (ui.att?.dirty && (ui.att.date !== date) && !await ask('저장하지 않은 출석 변경이 있습니다. 이 주일 출석으로 바꿀까요?')) { location.hash = '#/attendance'; return; }
      if (!ui.att?.dirty || ui.att.date !== date) loadAtt(date, ui.att?.date === date ? ui.att.service : '주일 말씀');
    }
    if (to === 'minutes') Object.assign(ui.sched, { y: d.getFullYear(), m: d.getMonth() + 1, sel: date });
    location.hash = `#/${to}`;
  },
  editAccount: (el) => { const a = S.allowed.find((x) => x.id === el.dataset.id); if (a) accountForm(a); },
  exportData,
  sampleData,
  restoreWeekly: async (el) => { const next = { ...weeklyEx() }; delete next[el.dataset.k]; await db.set('config', 'weeklyEx', { key: 'weeklyEx', value: next }); toast('되살렸습니다'); },
  showLongAbsent: () => { ui.memberStatus = '장기결석'; location.hash = '#/members'; },
  absenceWeeks: async (el) => { await db.set('config', 'absence', { key: 'absence', value: { weeks: Number(el.dataset.v) } }); toast(Number(el.dataset.v) ? `장기결석 기준: ${el.dataset.v}주 연속 결석` : '장기결석 자동 표시를 껐습니다'); },
  textSize: (el) => { setLargeText(el.dataset.v === 'large'); render(); },
  editRotation: (el) => rotationForm(Number(el.dataset.y)),
  rotYear: (el) => { ui.praise.ry = (ui.praise.ry || rotYear()) + Number(el.dataset.d); render(); },
  applyRotation: async () => { const plan = rotationPlan(rotation()); await applyRotation(plan); toast(`역할표·주일 순서에 ${plan.ops.length}건 반영했습니다`); },
  praiseKind: (el) => { ui.praise.kind = el.dataset.v; ui.praise.q = ''; render(); },
  addLibrary: () => libraryForm(null),
  editLibrary: (el) => { const it = S.library.find((x) => x.id === el.dataset.id); if (it && can(user, 'schedule.write')) libraryForm(it); },
  addFromUsage: (el) => {
    const t = el.dataset.text || '';
    const kind = ui.praise.kind;
    const no = (t.match(/(\d{1,4})\s*장/) || t.match(/^\s*(\d{1,4})(?!\d|:)/) || [])[1] || '';
    libraryForm(null, kind === '찬송' ? { kind, no, title: t.replace(/^\s*(새찬송가\s*)?\d{1,4}\s*장?\s*/, '') } : { kind, ref: t });
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const link = e.target.closest('a[href]');
  if (link && el.contains(link) && link !== el) return; // 카드 안의 링크는 링크대로
  const fn = ACTIONS[el.dataset.act];
  if (fn && user && !actAllowed(el.dataset.act)) { e.preventDefault(); toast('권한이 없습니다'); return; }
  if (fn) {
    e.preventDefault();
    fn(el);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'praiseSearch') { ui.praise.q = e.target.value; applyPraiseFilter(); return; }
  if (e.target.id === 'memberSearch') {
    ui.memberSearch = e.target.value;
    applyMemberFilter();
  } else if (ui.att && (e.target.id === 'attGuests' || e.target.id === 'attNote')) {
    if (e.target.id === 'attGuests') ui.att.guests = Number(e.target.value) || 0;
    else ui.att.note = e.target.value;
    ui.att.dirty = true;
  }
});

document.addEventListener('change', async (e) => {
  const id = e.target.id;
  if (id === 'attDate' || id === 'attService') {
    if (ui.att?.dirty && !await ask('저장하지 않은 변경이 있습니다. 바꿀까요?')) {
      e.target.value = id === 'attDate' ? ui.att.date : ui.att.service;
      return;
    }
    const d = document.getElementById('attDate').value || today();
    loadAtt(d, document.getElementById('attService').value);
    render();
  } else if (id === 'statWeeks') {
    ui.stats.weeks = e.target.value === 'year' ? 'year' : Number(e.target.value);
    render();
  } else if (id === 'statService') {
    ui.stats.service = e.target.value;
    render();
  } else if (e.target.dataset.bulk != null && ui.bulk) {
    ui.bulk[Number(e.target.dataset.bulk)].memberId = e.target.value;
    render();
  } else if (id === 'bulkFile' && e.target.files.length) {
    loadBulk([...e.target.files]);
    e.target.value = '';
  } else if (id === 'importFile' && e.target.files[0]) {
    if (!can(user, 'backup')) { toast('권한이 없습니다'); e.target.value = ''; return; }
    importData(e.target.files[0]);
    e.target.value = '';
  }
});

/* ---- 연결 상태·새 버전 안내 ---- */
function statusBar(id, html) {
  let el = document.getElementById(id);
  if (!html) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = id; el.className = 'statusbar'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.innerHTML = html;
}
function showOffline() {
  statusBar('offlineBar', navigator.onLine ? '' : '📡 인터넷 연결이 끊겼습니다. 화면의 자료는 마지막으로 받은 내용이며, 저장은 연결된 뒤에 다시 해 주세요.');
}
window.addEventListener('offline', showOffline);
window.addEventListener('online', () => { showOffline(); toast('인터넷에 다시 연결되었습니다'); });
showOffline();

async function applyUpdate(reg) {
  if ((ui.att?.dirty || ui.att?.saving) && !await ask('저장하지 않은 출석 변경이 있습니다. 새 버전으로 바꾸면 사라집니다. 계속할까요?', '새 버전으로')) return;
  if (!$modal.hidden && !await ask('입력 중인 창이 열려 있습니다. 새 버전으로 바꾸면 입력한 내용이 사라집니다. 계속할까요?', '새 버전으로')) return;
  window.__dmUpdating = true;
  reg.waiting?.postMessage('SKIP_WAITING');
}
function watchUpdate(reg) {
  const offer = () => statusBar('updateBar', '✨ 새 버전이 있습니다. <button class="primary small" id="updateBtn">지금 바꾸기</button> <button class="ghost small" id="updateLater">나중에</button>');
  if (reg.waiting && navigator.serviceWorker.controller) offer();
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(); });
  });
  document.addEventListener('click', (e) => {
    if (e.target.id === 'updateBtn') applyUpdate(reg);
    if (e.target.id === 'updateLater') statusBar('updateBar', '');
  });
  // 앱을 다시 볼 때 새 버전 확인
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
}
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // 사용자가 '지금 바꾸기'를 눌렀을 때만 새로고침 (첫 설치 때는 그대로)
    if (reloading || !window.__dmUpdating) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').then(watchUpdate).catch(() => {});
}

// 테스트 전용: 앱과 알림 스크립트(tools/notify-core.mjs)의 일정 계산이 같은지 비교할 때만 노출
if (window.__E2E) window.__dm = { allOn, printSundays };

boot();
