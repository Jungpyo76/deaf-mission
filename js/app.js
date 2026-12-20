import * as store from './store.js';
import {
  esc, today, fmt, fmtLong, parse, addDays, lastSunday, nextSunday, byDate, byName,
  sundaysOfMonth, onDay, pad, weekday,
} from './util.js';

/* ================= 상수 ================= */
const MEMBER_STATUS = ['출석', '새가족', '장기결석', '이사·전출', '기타'];
const COMM = ['수어', '구화', '필담', '문자', '영상통화'];
const VISIT_KINDS = ['심방', '상담', '전화', '문자·영상', '기타'];
const EVENT_CATS = ['예배', '행사', '교육', '회의', '공지', '기타'];
const SERVICES = ['주일예배', '오후예배', '수요예배', '금요기도회', '기타'];
const DEFAULT_ROLES = ['통역', '찬송', '암송'];
const COLS = ['members', 'attendance', 'visits', 'events', 'roles', 'config'];

/* ================= 상태 ================= */
const S = { members: [], attendance: [], visits: [], events: [], roles: [], config: [], allowed: [] };
let user = null;
const ui = {
  memberSearch: '',
  memberStatus: '전체',
  att: null, // { date, service, present:Set, guests, note, id }
  sched: { view: 'month', y: new Date().getFullYear(), m: new Date().getMonth() + 1, sel: today() },
  roles: { y: new Date().getFullYear(), m: new Date().getMonth() + 1 },
  stats: { weeks: 12, service: '주일예배' },
};

const $main = document.getElementById('main');
const $modal = document.getElementById('modal');
const $title = document.getElementById('title');

const memberById = (id) => S.members.find((m) => m.id === id);
const memberName = (id) => memberById(id)?.name || '(삭제된 교인)';
const roleTypes = () => {
  const c = S.config.find((x) => x.key === 'roleTypes');
  return c?.value?.length ? c.value : DEFAULT_ROLES;
};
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
  user = r.user;
  const cols = store.mode === 'firebase' ? [...COLS, 'allowed'] : COLS;
  cols.forEach((c) => store.subscribe(c, (rows) => { S[c] = rows; scheduleRender(); }));
  window.addEventListener('hashchange', () => { closeModal(); render(); window.scrollTo(0, 0); });
  document.body.classList.remove('loading');
  render();
}

function renderLogin() {
  document.body.classList.add('bare');
  $main.innerHTML = `
    <div class="login">
      <div class="logo">🤟</div>
      <h1>대구교회 농인선교부</h1>
      <p>등록된 봉사자만 사용할 수 있습니다.</p>
      <button class="primary big" data-act="signin">Google 계정으로 로그인</button>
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

let pending = false;
function scheduleRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; render(); });
}

/* ================= 라우터 ================= */
const VIEWS = {
  home: ['홈', viewHome],
  members: ['교인', viewMembers],
  member: ['교인 정보', viewMember],
  visits: ['심방·상담', viewVisits],
  attendance: ['출석', viewAttendance],
  stats: ['출석 통계', viewStats],
  schedule: ['일정', viewSchedule],
  roles: ['역할', viewRoles],
  settings: ['설정', viewSettings],
};
const NAV_OF = { member: 'members', visits: 'members', stats: 'attendance' };

function render() {
  if (!user) return;
  const [page = 'home', ...args] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [title, view] = VIEWS[page] || VIEWS.home;
  $title.textContent = title;
  $main.innerHTML = (store.mode === 'local' && page === 'home' ? localBanner() : '') + view(...args.map(decodeURIComponent));
  document.querySelectorAll('nav.tabs a').forEach((a) =>
    a.classList.toggle('on', a.dataset.page === (NAV_OF[page] || page) || (!VIEWS[page] && a.dataset.page === 'home')));
  afterRender(page);
}

function afterRender(page) {
  if (page === 'members') applyMemberFilter();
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
      return `<div class="field">${lab}<textarea id="${id}" name="${f.name}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(val)}</textarea></div>`;
    case 'select': {
      const opts = f.options.map((o) => (typeof o === 'string' ? { value: o, label: o || '선택 안 함' } : o));
      return `<div class="field">${lab}<select id="${id}" name="${f.name}" ${req}>${opts
        .map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(val) ? 'selected' : ''}>${esc(o.label)}</option>`)
        .join('')}</select></div>`;
    }
    case 'checks': {
      const arr = Array.isArray(val) ? val : [];
      return `<div class="field"><span class="lab">${esc(f.label)}</span><div class="checks">${f.options
        .map((o) => `<label class="check"><input type="checkbox" name="${f.name}" value="${esc(o)}" ${arr.includes(o) ? 'checked' : ''}><span>${esc(o)}</span></label>`)
        .join('')}</div></div>`;
    }
    case 'datalist': {
      const lid = id + '_list';
      return `<div class="field">${lab}<input id="${id}" name="${f.name}" list="${lid}" value="${esc(val)}" ${req} autocomplete="off" placeholder="${esc(f.placeholder || '')}"><datalist id="${lid}">${f.options
        .map((o) => `<option value="${esc(o)}">`).join('')}</datalist></div>`;
    }
    default:
      return `<div class="field">${lab}<input id="${id}" type="${f.type || 'text'}" name="${f.name}" value="${esc(val)}" ${req} placeholder="${esc(f.placeholder || '')}" ${f.type === 'tel' ? 'inputmode="tel"' : ''}></div>`;
  }
}

function openForm({ title, fields, values = {}, submitLabel = '저장', onSubmit, onDelete }) {
  $modal.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header><h2>${esc(title)}</h2><button type="button" class="icon" data-close aria-label="닫기">✕</button></header>
      <form novalidate>
        ${fields.map((f) => fieldHtml(f, values[f.name])).join('')}
        <div class="form-actions">
          ${onDelete ? '<button type="button" class="danger" data-del>삭제</button>' : ''}
          <button type="submit" class="primary">${esc(submitLabel)}</button>
        </div>
      </form>
    </div>`;
  $modal.hidden = false;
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
      console.error(err);
      toast('저장 실패: ' + err.message);
    }
  });
  if (onDelete) {
    $modal.querySelector('[data-del]').addEventListener('click', async () => {
      if (!confirm('정말 삭제할까요?')) return;
      try { await onDelete(); closeModal(); toast('삭제했습니다'); } catch (err) { toast('삭제 실패: ' + err.message); }
    });
  }
  const first = form.querySelector('input,select,textarea');
  if (first && !('ontouchstart' in window)) first.focus();
}
function closeModal() {
  $modal.hidden = true;
  $modal.innerHTML = '';
  document.body.classList.remove('modal-open');
}
$modal.addEventListener('click', (e) => {
  if (e.target === $modal || e.target.closest('[data-close]')) closeModal();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$modal.hidden) closeModal(); });

/* ================= 홈 ================= */
function viewHome() {
  const t = today();
  const notices = S.events.filter((e) => e.category === '공지').sort(byDate).reverse().slice(0, 3);
  const upcoming = S.events.filter((e) => e.category !== '공지' && (e.endDate || e.date) >= t).sort(byDate).slice(0, 5);
  const sun = nextSunday();
  const roleDates = [...new Set(S.roles.filter((r) => r.date >= t).map((r) => r.date))].sort();
  const roleDay = roleDates[0] || sun;
  const dayRoles = S.roles.filter((r) => r.date === roleDay);
  const lastAtt = [...S.attendance].sort(byDate).reverse()[0];
  const recentVisits = [...S.visits].sort(byDate).reverse().slice(0, 3);

  return `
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
      <div class="card-head"><h2>🙌 ${roleDay === sun ? '이번 주일' : fmt(roleDay)} 역할</h2><a href="#/roles" class="more">역할표</a></div>
      <div class="muted small">${fmtLong(roleDay)}</div>
      <div class="role-grid">
        ${roleTypes().map((rt) => {
          const names = dayRoles.filter((r) => r.role === rt).map((r) => r.person);
          return `<div class="role-cell" data-act="editRoleCell" data-date="${roleDay}" data-role="${esc(rt)}">
            <div class="rt">${esc(rt)}</div><div class="rp">${names.length ? esc(names.join(', ')) : '<span class="muted">미정</span>'}</div></div>`;
        }).join('')}
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>📅 다가오는 일정</h2><a href="#/schedule" class="more">달력</a></div>
      ${upcoming.length ? `<ul class="list">${upcoming.map(eventLi).join('')}</ul>` : empty('예정된 일정이 없습니다')}
    </section>

    <section class="card">
      <div class="card-head"><h2>✅ 최근 출석</h2><a href="#/attendance" class="more">출석 체크</a></div>
      ${lastAtt ? `<p><b>${fmt(lastAtt.date)} ${esc(lastAtt.service)}</b> · 교인 ${(lastAtt.present || []).length}명${lastAtt.guests ? ` + 방문 ${lastAtt.guests}명` : ''}</p>` : empty('출석 기록이 없습니다')}
    </section>

    <section class="card">
      <div class="card-head"><h2>🏠 최근 심방·상담</h2><a href="#/visits" class="more">전체</a></div>
      ${recentVisits.length ? `<ul class="list">${recentVisits.map(visitLi).join('')}</ul>` : empty('기록이 없습니다')}
    </section>

    <div class="quick">
      <a href="#/members" class="qbtn">👥<span>교인 ${S.members.length}명</span></a>
      <a href="#/attendance" class="qbtn">✅<span>출석 체크</span></a>
      <a href="#/visits" class="qbtn">🏠<span>심방 기록</span></a>
      <a href="#/settings" class="qbtn">⚙️<span>설정</span></a>
    </div>`;
}

/* ================= 교인 ================= */
function memberSubTabs(on) {
  return `<div class="seg">
    <a href="#/members" class="${on === 'members' ? 'on' : ''}">교인 명단</a>
    <a href="#/visits" class="${on === 'visits' ? 'on' : ''}">심방·상담 기록</a>
  </div>`;
}

function viewMembers() {
  const list = [...S.members].sort(byName);
  const counts = Object.fromEntries(MEMBER_STATUS.map((s) => [s, list.filter((m) => m.status === s).length]));
  return `
    ${memberSubTabs('members')}
    <div class="searchbar">
      <input type="search" id="memberSearch" placeholder="이름·구역·연락처 검색" value="${esc(ui.memberSearch)}" aria-label="교인 검색">
    </div>
    <div class="filters" role="group" aria-label="상태 필터">
      ${['전체', ...MEMBER_STATUS].map((s) => `<button class="fchip ${ui.memberStatus === s ? 'on' : ''}" data-act="memberStatus" data-v="${s}">${s}${s === '전체' ? ` ${list.length}` : counts[s] ? ` ${counts[s]}` : ''}</button>`).join('')}
    </div>
    ${list.length ? `<ul class="list members">${list.map((m) => `
      <li class="member-item" data-status="${esc(m.status || '')}" data-search="${esc([m.name, m.group, m.phone, m.note].join(' ').toLowerCase())}">
        <a href="#/member/${m.id}" class="row">
          <div class="avatar">${esc((m.name || '?').slice(0, 1))}</div>
          <div class="grow">
            <div class="name">${esc(m.name)} ${m.status && m.status !== '출석' ? chip(m.status, 'st-' + m.status) : ''}</div>
            <div class="muted small">${esc([m.group, m.phone].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="comm">${(m.comm || []).slice(0, 2).map((c) => chip(c, 'tiny')).join('')}</div>
        </a>
      </li>`).join('')}</ul><p class="empty" id="noMatch" hidden>검색 결과가 없습니다</p>` : empty('아직 등록된 교인이 없습니다. ＋ 버튼으로 추가하세요.')}
    ${fab('addMember', '교인 추가')}`;
}

function applyMemberFilter() {
  const q = ui.memberSearch.trim().toLowerCase();
  let shown = 0;
  document.querySelectorAll('.member-item').forEach((li) => {
    const ok = (!q || li.dataset.search.includes(q)) && (ui.memberStatus === '전체' || li.dataset.status === ui.memberStatus);
    li.hidden = !ok;
    if (ok) shown++;
  });
  const nm = document.getElementById('noMatch');
  if (nm) nm.hidden = shown > 0;
}

const MEMBER_FIELDS = () => [
  { name: 'name', label: '이름', required: true },
  { name: 'status', label: '상태', type: 'select', options: MEMBER_STATUS, default: '출석' },
  { name: 'group', label: '구역·소속', placeholder: '예: 1구역, 청년부' },
  { name: 'gender', label: '성별', type: 'select', options: ['', '남', '여'] },
  { name: 'birth', label: '생년월일', type: 'date' },
  { name: 'phone', label: '연락처 (문자·영상통화)', type: 'tel', placeholder: '010-0000-0000' },
  { name: 'comm', label: '의사소통 방법', type: 'checks', options: COMM },
  { name: 'family', label: '가족·보호자 연락처', placeholder: '예: 딸 김OO 010-...' },
  { name: 'address', label: '주소' },
  { name: 'registered', label: '등록일', type: 'date' },
  { name: 'note', label: '메모', type: 'textarea' },
];

function memberForm(m) {
  openForm({
    title: m ? '교인 정보 수정' : '교인 추가',
    fields: MEMBER_FIELDS(),
    values: m || { registered: today() },
    onSubmit: async (d) => {
      if (m) await store.update('members', m.id, d);
      else {
        const id = await store.add('members', d);
        location.hash = `#/member/${id}`;
      }
    },
    onDelete: m ? async () => { await store.remove('members', m.id); location.hash = '#/members'; } : null,
  });
}

function attendanceRate(memberId, weeks = 12, service = '주일예배') {
  const from = addDays(today(), -weeks * 7);
  const recs = S.attendance.filter((a) => a.service === service && a.date >= from && a.date <= today());
  const n = recs.filter((a) => (a.present || []).includes(memberId)).length;
  return { n, total: recs.length };
}

function viewMember(id) {
  const m = memberById(id);
  if (!m) return empty('교인을 찾을 수 없습니다') + '<p class="center"><a href="#/members">← 명단으로</a></p>';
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
        <div class="avatar lg">${esc((m.name || '?').slice(0, 1))}</div>
        <div class="grow">
          <h2>${esc(m.name)} ${m.status ? chip(m.status, 'st-' + m.status) : ''}</h2>
          <div class="muted">${esc([m.group, m.gender].filter(Boolean).join(' · '))}</div>
        </div>
        <button class="ghost small" data-act="editMember" data-id="${id}">수정</button>
      </div>
      ${tel ? `<div class="contact">
        <a class="cbtn" href="sms:${tel}">💬 문자</a>
        <a class="cbtn" href="tel:${tel}">📹 영상·전화</a>
      </div>` : ''}
      ${(m.comm || []).length ? `<div class="chips">${m.comm.map((c) => chip(c)).join('')}</div>` : ''}
      ${row('연락처', m.phone)}${row('생년월일', m.birth)}${row('가족·보호자', m.family)}${row('주소', m.address)}${row('등록일', m.registered)}
      ${m.note ? `<div class="note">${esc(m.note)}</div>` : ''}
    </section>

    <section class="card">
      <h2>출석</h2>
      <div class="stats3">
        <div><b>${r.total ? Math.round((r.n / r.total) * 100) : 0}%</b><span>최근 12주 주일</span></div>
        <div><b>${r.n}/${r.total}</b><span>출석/예배</span></div>
        <div><b>${lastAtt ? fmt(lastAtt.date) : '-'}</b><span>마지막 출석</span></div>
      </div>
      ${roleCount ? `<p class="muted small">역할 섬김 ${roleCount}회</p>` : ''}
    </section>

    <section class="card">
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
  if (!S.members.length) return toast('먼저 교인을 등록하세요');
  openForm({
    title: v ? '심방·상담 수정' : '심방·상담 기록',
    fields: [
      { name: 'memberId', label: '교인', type: 'select', required: true, options: [{ value: '', label: '선택하세요' }, ...[...S.members].sort(byName).map((m) => ({ value: m.id, label: m.name }))] },
      { name: 'date', label: '날짜', type: 'date', required: true },
      { name: 'kind', label: '종류', type: 'select', options: VISIT_KINDS },
      { name: 'visitor', label: '방문·상담자', placeholder: '예: 김전도사, 이집사' },
      { name: 'content', label: '내용', type: 'textarea', rows: 4 },
      { name: 'prayer', label: '기도제목', type: 'textarea' },
      { name: 'followUp', label: '후속 조치 (필요하면)', placeholder: '예: 다음 주 병원 동행' },
    ],
    values: v || { memberId: memberId || '', date: today(), kind: '심방', visitor: user?.name && store.mode === 'firebase' ? user.name : '' },
    onSubmit: (d) => (v ? store.update('visits', v.id, d) : store.add('visits', { ...d, done: false })),
    onDelete: v ? () => store.remove('visits', v.id) : null,
  });
}

/* ================= 출석 ================= */
function loadAtt(date, service) {
  const rec = S.attendance.find((a) => a.date === date && a.service === service);
  ui.att = {
    date, service,
    id: rec?.id || null,
    present: new Set(rec?.present || []),
    guests: rec?.guests || 0,
    note: rec?.note || '',
    dirty: false,
  };
}

function viewAttendance() {
  if (!ui.att) loadAtt(lastSunday(), '주일예배');
  const a = ui.att;
  // 저장된 기록이 다른 봉사자에 의해 바뀐 경우(편집 전) 다시 불러오기
  if (!a.dirty) loadAtt(a.date, a.service);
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
      <div class="att-count"><b id="attN">${A.present.size}</b>명 출석 / ${all.length}명
        ${A.id ? chip('저장된 기록', 'ok') : chip('새 기록', 'new')}</div>
      <div class="row gap small-btns">
        <button class="ghost small" data-act="attAll">모두 출석</button>
        <button class="ghost small" data-act="attNone">모두 해제</button>
        <a class="ghost small btnlike" href="#/stats">📊 통계</a>
      </div>
    </section>
    ${all.length ? `<div class="att-grid" role="group" aria-label="출석 체크">
      ${all.map((m) => `<button class="att ${A.present.has(m.id) ? 'on' : ''}" data-act="attToggle" data-id="${m.id}" aria-pressed="${A.present.has(m.id)}">
        <span class="nm">${esc(m.name)}</span>${m.group ? `<span class="gp">${esc(m.group)}</span>` : ''}</button>`).join('')}
    </div>` : empty('교인 명단을 먼저 등록하세요')}
    <section class="card">
      <div class="row gap">
        <label class="grow">방문자·새신자 수 <input type="number" min="0" id="attGuests" value="${A.guests}" inputmode="numeric"></label>
      </div>
      <label>메모 <input id="attNote" value="${esc(A.note)}" placeholder="예: 설교 본문, 특이사항"></label>
      <div class="form-actions">
        ${A.id ? '<button class="danger" data-act="attDelete">기록 삭제</button>' : ''}
        <button class="primary big" data-act="attSave">출석 저장</button>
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
      }).join('')}</div><p class="muted small">진한 색: 교인 · 연한 색: 방문자</p>` : empty('이 기간에 기록이 없습니다')}
    </section>
    <section class="card">
      <h2>교인별 출석률 <span class="muted small">(낮은 순)</span></h2>
      ${recs.length ? `<ul class="list">${rows.map(({ m, n, pct }) => `
        <li class="row"><a href="#/member/${m.id}" class="grow">${esc(m.name)}</a>
          <div class="mini"><i style="width:${pct}%" class="${pct < 50 ? 'low' : ''}"></i></div>
          <span class="bv">${n}/${recs.length}</span></li>`).join('')}</ul>` : ''}
    </section>`;
}

/* ================= 일정 ================= */
function eventLi(e) {
  const range = e.endDate && e.endDate > e.date ? `${fmt(e.date)}~${fmt(e.endDate)}` : fmt(e.date);
  return `<li class="row tap" data-act="editEvent" data-id="${e.id}">
    <div class="date-badge cat-${esc(e.category || '기타')}">${range}</div>
    <div class="grow"><div><b>${esc(e.title)}</b> ${chip(e.category || '기타', 'tiny cat-' + (e.category || '기타'))}</div>
    <div class="muted small">${esc([e.time, e.place].filter(Boolean).join(' · '))}</div></div></li>`;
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
      return e ? store.update('events', e.id, d) : store.add('events', d);
    },
    onDelete: e ? () => store.remove('events', e.id) : null,
  });
}

function viewSchedule() {
  const s = ui.sched;
  return `
    <div class="seg">
      <button class="${s.view === 'month' ? 'on' : ''}" data-act="schedView" data-v="month">월별</button>
      <button class="${s.view === 'year' ? 'on' : ''}" data-act="schedView" data-v="year">연간</button>
    </div>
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
    const evs = S.events.filter((e) => onDay(e, day)).sort(byDate);
    const hasRole = S.roles.some((r) => r.date === day);
    const dow = (lead + d - 1) % 7;
    cells.push(`<button class="cell ${day === t ? 'today' : ''} ${day === sel ? 'sel' : ''} ${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''}" data-act="pickDay" data-date="${day}">
      <span class="dn">${d}</span>
      ${evs.slice(0, 2).map((e) => `<span class="ev cat-${esc(e.category || '기타')}">${esc(e.title)}</span>`).join('')}
      ${evs.length > 2 ? `<span class="evmore">+${evs.length - 2}</span>` : ''}
      ${hasRole ? '<span class="rdot" title="역할 배정"></span>' : ''}
    </button>`);
  }
  const selEvents = S.events.filter((e) => onDay(e, sel)).sort(byDate);
  const selRoles = S.roles.filter((r) => r.date === sel);
  const inMonth = S.events.filter((e) => (e.date || '').slice(0, 7) === `${y}-${pad(m)}` || (e.endDate || '').slice(0, 7) === `${y}-${pad(m)}`).sort(byDate);
  return `
    <div class="monthnav">
      <button class="icon" data-act="schedMonth" data-d="-1" aria-label="이전 달">◀</button>
      <b>${y}년 ${m}월</b>
      <button class="icon" data-act="schedMonth" data-d="1" aria-label="다음 달">▶</button>
      <button class="ghost small" data-act="schedToday">오늘</button>
    </div>
    <div class="cal">
      ${'일월화수목금토'.split('').map((w, i) => `<div class="wd ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('')}
      ${cells.join('')}
    </div>
    <section class="card">
      <div class="card-head"><h2>${fmtLong(sel)}</h2><button class="ghost small" data-act="addEvent">＋ 일정</button></div>
      ${selEvents.length ? `<ul class="list">${selEvents.map(eventLi).join('')}</ul>` : empty('일정 없음')}
      ${selRoles.length ? `<div class="chips">${selRoles.map((r) => chip(`${r.role}: ${r.person}`, 'role')).join('')}</div>` : ''}
    </section>
    <section class="card">
      <h2>${m}월 일정 ${inMonth.length}</h2>
      ${inMonth.length ? `<ul class="list">${inMonth.map(eventLi).join('')}</ul>` : empty('이 달 일정이 없습니다')}
    </section>`;
}

function yearView() {
  const { y } = ui.sched;
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${y}-${pad(m)}`;
    const evs = S.events.filter((e) => e.category !== '공지' && (e.date || '').slice(0, 7) === key).sort(byDate);
    months.push(`<section class="card ym">
      <h3 data-act="gotoMonth" data-m="${m}" class="tap">${m}월</h3>
      ${evs.length ? `<ul class="ylist">${evs.map((e) => `<li data-act="editEvent" data-id="${e.id}" class="tap">
        <span class="yd">${e.endDate && e.endDate > e.date ? `${parse(e.date).getDate()}~${fmt(e.endDate)}` : `${parse(e.date).getDate()}일(${weekday(e.date)})`}</span>
        <span>${esc(e.title)}</span></li>`).join('')}</ul>` : '<p class="muted small">-</p>'}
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

/* ================= 역할 ================= */
function roleForm(r, preset = {}) {
  const names = [...S.members].sort(byName).map((m) => m.name);
  openForm({
    title: r ? '역할 수정' : '역할 배정',
    fields: [
      { name: 'date', label: '날짜', type: 'date', required: true },
      { name: 'role', label: '역할', type: 'select', options: [...new Set([...roleTypes(), ...(r ? [r.role] : [])])] },
      { name: 'person', label: '맡은 사람', type: 'datalist', options: names, required: true, placeholder: '이름 (여러 명은 쉼표로)' },
      { name: 'note', label: '메모', placeholder: '예: 찬송가 288장, 시편 23편' },
    ],
    values: r || { date: nextSunday(), role: roleTypes()[0], ...preset },
    onSubmit: (d) => (r ? store.update('roles', r.id, d) : store.add('roles', d)),
    onDelete: r ? () => store.remove('roles', r.id) : null,
  });
}

function viewRoles() {
  const { y, m } = ui.roles;
  const key = `${y}-${pad(m)}`;
  const monthRoles = S.roles.filter((r) => (r.date || '').slice(0, 7) === key);
  const dates = [...new Set([...sundaysOfMonth(y, m), ...monthRoles.map((r) => r.date)])].sort();
  const types = [...new Set([...roleTypes(), ...monthRoles.map((r) => r.role)])];
  const t = today();
  const count = {};
  monthRoles.forEach((r) => (r.person || '').split(/\s*,\s*/).filter(Boolean).forEach((p) => {
    count[p] = (count[p] || 0) + 1;
  }));
  const people = Object.entries(count).sort((a, b) => b[1] - a[1]);
  return `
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
          ${types.map((rt) => {
            const rs = monthRoles.filter((r) => r.date === d && r.role === rt);
            return `<td class="tap" data-act="editRoleCell" data-date="${d}" data-role="${esc(rt)}">
              ${rs.length ? rs.map((r) => `<div>${esc(r.person)}</div>${r.note ? `<div class="muted tiny-t">${esc(r.note)}</div>` : ''}`).join('') : '<span class="plus">＋</span>'}</td>`;
          }).join('')}
        </tr>`).join('')}</tbody>
      </table>
    </div>
    <p class="muted small center">칸을 누르면 배정·수정할 수 있습니다. 주일이 아닌 날은 ＋ 버튼으로 추가하세요.</p>
    <section class="card">
      <h2>${m}월 섬김 횟수</h2>
      ${people.length ? `<div class="chips">${people.map(([p, n]) => chip(`${p} ${n}`)).join('')}</div>` : empty('아직 배정이 없습니다')}
    </section>
    ${fab('addRole', '역할 배정')}`;
}

/* ================= 설정 ================= */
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
      <h2>봉사자 (접근 허용 계정)</h2>
      <p class="muted small">여기 등록된 Google 계정만 앱에 들어올 수 있습니다.</p>
      <ul class="list">${[...S.allowed].sort((a, b) => a.id.localeCompare(b.id)).map((a) => `
        <li class="row"><div class="grow">${esc(a.name || '')} <span class="muted small">${esc(a.id)}</span></div>
        ${a.id === user.email ? chip('나') : `<button class="ghost small" data-act="removeAllowed" data-id="${esc(a.id)}">삭제</button>`}</li>`).join('')}</ul>
      <button class="ghost" data-act="addAllowed">＋ 봉사자 추가</button>
    </section>` : ''}

    <section class="card">
      <h2>역할 종류</h2>
      <div class="chips">${roleTypes().map((r) => chip(r)).join('')}</div>
      <button class="ghost small" data-act="editRoleTypes">수정</button>
    </section>

    <section class="card">
      <h2>백업</h2>
      <p class="muted small">모든 데이터를 파일(JSON)로 내보내거나, 내보낸 파일을 다시 가져올 수 있습니다.</p>
      <div class="row gap wrap">
        <button class="ghost" data-act="exportData">⬇ 백업 내보내기</button>
        <label class="ghost btnlike">⬆ 가져오기<input type="file" id="importFile" accept="application/json,.json" hidden></label>
        ${!fb ? '<button class="ghost" data-act="sampleData">예시 데이터 넣기</button>' : ''}
      </div>
    </section>

    <section class="card">
      <h2>휴대폰 홈 화면에 추가</h2>
      <p class="small">• 아이폰(사파리): 공유 버튼 → <b>홈 화면에 추가</b><br>• 안드로이드(크롬): ⋮ 메뉴 → <b>홈 화면에 추가</b></p>
    </section>
    <p class="muted small center">대구교회 농인선교부 관리 앱</p>`;
}

async function exportData() {
  const data = { app: 'deaf-mission', exportedAt: new Date().toISOString() };
  COLS.forEach((c) => { data[c] = S[c]; });
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `농인선교부-백업-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importData(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { return toast('파일을 읽을 수 없습니다'); }
  const n = COLS.reduce((s, c) => s + (Array.isArray(data[c]) ? data[c].length : 0), 0);
  if (!n) return toast('가져올 데이터가 없습니다');
  if (!confirm(`${n}개 항목을 가져옵니다. 같은 항목은 덮어씁니다. 계속할까요?`)) return;
  toast('가져오는 중…');
  for (const c of COLS) {
    for (const item of data[c] || []) {
      if (item && item.id) await store.set(c, String(item.id), item);
    }
  }
  toast(`${n}개 항목을 가져왔습니다`);
}

async function sampleData() {
  if (S.members.length && !confirm('예시 데이터를 추가할까요?')) return;
  const names = [['김은혜', '1구역', ['수어', '문자']], ['이소망', '1구역', ['수어', '영상통화']], ['박믿음', '2구역', ['수어', '필담']],
    ['최사랑', '2구역', ['구화', '문자']], ['정기쁨', '3구역', ['수어']], ['한평안', '3구역', ['수어', '영상통화']]];
  const ids = [];
  for (const [name, group, comm] of names) {
    ids.push(await store.add('members', { name, group, comm, status: '출석', phone: '010-0000-0000', registered: '2024-03-03' }));
  }
  for (let w = 0; w < 6; w++) {
    const d = addDays(lastSunday(), -7 * w);
    await store.add('attendance', { date: d, service: '주일예배', present: ids.filter((_, i) => (i + w) % 4 !== 0), guests: w % 2 });
  }
  const s = nextSunday();
  await store.add('roles', { date: s, role: '통역', person: '이소망' });
  await store.add('roles', { date: s, role: '찬송', person: '김은혜' });
  await store.add('roles', { date: s, role: '암송', person: '박믿음', note: '시편 23편' });
  await store.add('events', { title: '성탄 감사 예배', category: '예배', date: `${new Date().getFullYear()}-12-25`, time: '11:00', place: '본당' });
  await store.add('events', { title: '농인 수련회', category: '행사', date: addDays(today(), 20), endDate: addDays(today(), 21), place: '경주' });
  await store.add('events', { title: '이번 주 수어 찬양 연습', category: '공지', date: today(), note: '예배 후 2층 소예배실에서 모입니다.' });
  await store.add('visits', { memberId: ids[2], date: addDays(today(), -3), kind: '심방', visitor: '담당 전도사', content: '어머니 병환으로 걱정이 많음', prayer: '어머니의 회복', followUp: '병원 방문 일정 잡기', done: false });
  toast('예시 데이터를 넣었습니다');
}

/* ================= 이벤트 처리 ================= */
const ACTIONS = {
  signin: () => store.signIn().catch((e) => toast('로그인 실패: ' + e.message)),
  signout: () => store.signOut(),
  print: () => window.print(),

  addMember: () => memberForm(),
  editMember: (el) => memberForm(memberById(el.dataset.id)),
  memberStatus: (el) => {
    ui.memberStatus = el.dataset.v;
    document.querySelectorAll('.fchip').forEach((b) => b.classList.toggle('on', b === el));
    applyMemberFilter();
  },

  addVisit: (el) => visitForm(null, el.dataset.member),
  editVisit: (el) => visitForm(S.visits.find((v) => v.id === el.dataset.id)),
  visitDone: (el) => store.update('visits', el.dataset.id, { done: true }),

  attToggle: (el) => {
    const A = ui.att;
    const id = el.dataset.id;
    if (A.present.has(id)) A.present.delete(id); else A.present.add(id);
    A.dirty = true;
    el.classList.toggle('on', A.present.has(id));
    el.setAttribute('aria-pressed', A.present.has(id));
    document.getElementById('attN').textContent = A.present.size;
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
  attSave: async () => {
    const A = ui.att;
    A.guests = Number(document.getElementById('attGuests').value) || 0;
    A.note = document.getElementById('attNote').value.trim();
    const rec = { date: A.date, service: A.service, present: [...A.present], guests: A.guests, note: A.note, by: user?.email || '' };
    try {
      const existing = S.attendance.find((a) => a.date === A.date && a.service === A.service);
      if (existing) await store.update('attendance', existing.id, rec);
      else await store.add('attendance', rec);
      A.dirty = false;
      toast(`${fmt(A.date)} ${A.service} 출석 ${A.present.size}명 저장`);
      render();
    } catch (e) { toast('저장 실패: ' + e.message); }
  },
  attDelete: async () => {
    if (!confirm('이 날의 출석 기록을 삭제할까요?')) return;
    await store.remove('attendance', ui.att.id);
    loadAtt(ui.att.date, ui.att.service);
    render();
  },
  attLoad: (el) => {
    if (ui.att?.dirty && !confirm('저장하지 않은 변경이 있습니다. 다른 기록을 열까요?')) return;
    loadAtt(el.dataset.date, el.dataset.service);
    render();
    window.scrollTo(0, 0);
  },

  addEvent: () => eventForm(),
  addNotice: () => eventForm(null, { category: '공지', date: today() }),
  editEvent: (el) => eventForm(S.events.find((e) => e.id === el.dataset.id)),
  schedView: (el) => { ui.sched.view = el.dataset.v; render(); },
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

  editRoleTypes: () => {
    const c = S.config.find((x) => x.key === 'roleTypes');
    openForm({
      title: '역할 종류',
      fields: [{ name: 'v', label: '쉼표(,)로 구분해서 입력', required: true }],
      values: { v: roleTypes().join(', ') },
      onSubmit: async ({ v }) => {
        const value = [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))];
        if (c) await store.update('config', c.id, { value });
        else await store.set('config', 'roleTypes', { key: 'roleTypes', value });
      },
    });
  },
  addAllowed: () => openForm({
    title: '봉사자 추가',
    fields: [
      { name: 'email', label: 'Google 계정 이메일', type: 'email', required: true },
      { name: 'name', label: '이름' },
    ],
    onSubmit: ({ email, name }) => store.set('allowed', email.toLowerCase(), { name, addedBy: user.email, addedAt: Date.now() }),
  }),
  removeAllowed: (el) => {
    if (confirm(`${el.dataset.id} 계정의 접근을 막을까요?`)) store.remove('allowed', el.dataset.id);
  },
  exportData,
  sampleData,
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) {
    e.preventDefault();
    fn(el);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'memberSearch') {
    ui.memberSearch = e.target.value;
    applyMemberFilter();
  } else if (ui.att && (e.target.id === 'attGuests' || e.target.id === 'attNote')) {
    if (e.target.id === 'attGuests') ui.att.guests = Number(e.target.value) || 0;
    else ui.att.note = e.target.value;
    ui.att.dirty = true;
  }
});

document.addEventListener('change', (e) => {
  const id = e.target.id;
  if (id === 'attDate' || id === 'attService') {
    if (ui.att?.dirty && !confirm('저장하지 않은 변경이 있습니다. 바꿀까요?')) {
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
  } else if (id === 'importFile' && e.target.files[0]) {
    importData(e.target.files[0]);
    e.target.value = '';
  }
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot();
