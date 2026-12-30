// 알림 발송 규칙 — 입출력 없는 순수 함수 (tools/notify.mjs와 Node 테스트가 함께 씀)
// 앱(js/app.js)의 정기일정·대전도집회 예외·교제 순환·수어교육 취소 규칙과 같아야 한다 → tests/unit/notify.test.js
import crypto from 'node:crypto';
import { normCat, normCats } from '../js/categories.js';
import { weeklyItems, dutyText } from '../js/weekly.js';

export const REG = '농인선교부 정기';
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const parse = (s) => new Date(`${s}T00:00:00Z`);
export const addDays = (s, n) => ymd(new Date(parse(s).getTime() + n * 864e5));
const DOWS = '일월화수목금토';
export const fmt = (s) => `${parse(s).getUTCMonth() + 1}/${parse(s).getUTCDate()}(${DOWS[parse(s).getUTCDay()]})`;
/** 한국 시간 기준 오늘 날짜와 시 */
export function kstNow(ms = Date.now()) {
  const k = new Date(ms + 9 * 3600e3);
  return { today: ymd(k), hour: k.getUTCHours() };
}
const onDay = (e, day) => e.date && (e.endDate && e.endDate > e.date ? e.date <= day && day <= e.endDate : e.date === day);
const byTime = (a, b) => (a.time || '99').localeCompare(b.time || '99');
export const newFel = (f) => (f === '회별교제 후 팀별교제' ? '회별교제' : f);
const ALT = '구역·초청 격월';

/** 일정 계산기: 앱과 같은 규칙 */
export function makeSchedule({ events = [], sundays = [], config = [], courses = [], roles = [] }) {
  const cfg = (k) => config.find((c) => c.key === k || c.id === k)?.value;
  const T = {
    meetTime: '10:00', meetTitle: '봉사자 모임', worshipTime: '11:00', worshipTitle: '주일 말씀',
    fellowshipTime: '13:00', fellowshipTitle: '오후 교제 (점심식사 후)',
    rules: { 1: '전체교제', 2: '회별교제', 3: ALT, 4: '팀별교제', 5: '자유교제' }, zoneOdd: false,
    ...(cfg('sundayTemplate') || {}),
  };
  if (T.worshipTitle === '말씀 예배') T.worshipTitle = '주일 말씀';
  T.rules = Object.fromEntries(Object.entries(T.rules || {}).map(([k, r]) => [k, newFel(r)]));
  const WEEKLY = cfg('weekly') || [{ dow: 3, time: '19:00', title: '수요말씀' }, { dow: 4, time: '19:30', title: '봉사자 교제' }];
  const revivalOn = (day) => events.some((e) => /대전도집회/.test(e.title || '') && onDay(e, day));

  function fellowship(day) {
    const r = (T.rules || {})[Math.ceil(parse(day).getUTCDate() / 7)] || '';
    if (r !== ALT) return r;
    const odd = (parse(day).getUTCMonth() + 1) % 2 === 1;
    return odd === !!T.zoneOdd ? '구역교제' : '초청교제';
  }
  function regularOn(day) {
    const dow = parse(day).getUTCDay();
    const rev = revivalOn(day);
    if (dow === 0) {
      const doc = sundays.find((s) => s.id === day);
      if (rev && !doc?.planned) return [{ time: '11:00', title: '대전도집회 주일 집회 (11:00~12:30)', category: REG }];
      if (doc?.off) return [{ title: '주일 특별 일정', category: REG }];
      const f = doc?.fellowship != null ? newFel(doc.fellowship) : fellowship(day);
      return [
        { time: T.meetTime, title: T.meetTitle, category: REG },
        { time: T.worshipTime, title: T.worshipTitle, category: REG },
        { time: T.fellowshipTime, title: `${T.fellowshipTitle}${f ? ` · ${f}` : ''}`, category: REG },
      ];
    }
    if (rev) return [];
    const who = dow === 3 ? dutyText(roles, day, (r) => String(r.person || '').split(/\s*,\s*/)) : '';
    return weeklyItems(WEEKLY, cfg('weeklyEx') || {}, day, dow).map((w) => ({ time: w.time, title: w.title, category: REG, ...(who ? { who } : {}) }));
  }
  const courseOn = (day) => courses.flatMap((c) => (c.sessions || [])
    .filter((s) => s.date === day && (s.status || (s.done ? '완료' : '예정')) !== '취소')
    .map((s) => ({ time: s.time, title: `${c.title} ${s.no}회기`, category: '수어교육' })));
  return {
    itemsOn: (day) => [
      ...regularOn(day),
      ...events.filter((e) => e.category !== '공지' && onDay(e, day)).map((e) => ({ time: e.time, title: e.title, category: normCat(e.category, e.title) || '기타' })),
      ...courseOn(day),
    ].sort(byTime),
    revivalOn,
  };
}

/** 로그·기록용 익명 기기 ID (토큰 원문은 남기지 않음) */
export const deviceId = (token) => 'dev-' + crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12);

/** 보낼 수 있는 기기: 등록·활성 계정의 기기만 (권한 회수·중지 계정 제외) */
export function eligibleSubs(subs, allowed) {
  const ok = new Map(allowed.map((a) => [String(a.id).toLowerCase(), a]));
  const out = []; const skipped = { noAccount: 0, disabled: 0, noEmail: 0 };
  for (const s of subs) {
    const e = String(s.email || '').toLowerCase();
    if (!e) { skipped.noEmail++; continue; }
    const a = ok.get(e);
    if (!a) { skipped.noAccount++; continue; }
    if (a.enabled === false) { skipped.disabled++; continue; }
    out.push(s);
  }
  return { subs: out, skipped };
}

/**
 * FCM 응답 분류: 'ok' | 'permanent'(토큰 무효: 그 기기만 정리) | 'transient'(다음 실행에 재시도) | 'fatal'(인증·설정 문제: 전체 중단)
 */
export function classify(status, body = {}) {
  if (status >= 200 && status < 300) return 'ok';
  const err = body.error || {};
  const codes = [err.status, ...(err.details || []).map((d) => d.errorCode)].filter(Boolean).join(' ');
  if (status === 404 || /UNREGISTERED/.test(codes)) return 'permanent';
  if (/SENDER_ID_MISMATCH/.test(codes)) return 'permanent';
  if (status === 400 && /INVALID_ARGUMENT/.test(codes) && /token/i.test(err.message || '')) return 'permanent';
  if (status === 401 || status === 403 || /THIRD_PARTY_AUTH_ERROR/.test(codes)) return 'fatal';
  if (status === 429 || status >= 500 || /UNAVAILABLE|INTERNAL|QUOTA_EXCEEDED/.test(codes)) return 'transient';
  return 'transient';
}

/** 잠금 화면에 보일 공지: 제목만, 본문은 앱에서 */
export function noticeMessage(notices) {
  if (notices.length === 1) return { title: `📢 새 공지 · ${notices[0].title}`, body: '앱에서 내용을 확인하세요', tag: `notice-${notices[0].id}` };
  return { title: `📢 새 공지 ${notices.length}건`, body: notices.slice(0, 5).map((n) => `· ${n.title}`).join('\n'), tag: 'notice' };
}

/**
 * 이번 실행에서 보낼 작업 목록 (보내기 전 계획 — 아무것도 쓰지 않음)
 * state: { noticeTs, eve, morn }  sent: { [deviceId]: { [key]: 'ok'|'perm'|n(재시도 횟수) } }
 * 반환: { jobs:[{ key, dev, sub, msg }], next: 진행 후보 state, groups:{ key: [dev] } }
 */
export const MAX_TRIES = 3;
export function planRun({ now, subs, events, schedule, state = {}, sent = {} }) {
  const { today, hour } = now;
  const jobs = [];
  const groups = {};
  const done = (dev, key) => { const v = sent[dev]?.[key]; return v === 'ok' || v === 'perm' || (typeof v === 'number' && v >= MAX_TRIES); };
  const push = (key, sub, msg) => {
    const dev = deviceId(sub.token || sub.id);
    (groups[key] ||= []).push(dev);
    if (!done(dev, key)) jobs.push({ keys: [key], dev, sub, msg });
  };
  const next = { ...state };

  // 1) 공지: 기준 시각 이후 새로 올라온 것
  const lastTs = Number(state.noticeTs || 0);
  const notices = events.filter((e) => e.category === '공지' && Number(e.createdAt || 0) > lastTs).sort((a, b) => a.createdAt - b.createdAt);
  if (!state.noticeTs) {
    next.noticeTs = Math.max(now.ms || 0, ...notices.map((n) => Number(n.createdAt || 0)));
  } else if (notices.length) {
    // 공지마다 키(작성일 포함). 기기마다 아직 못 받은 공지만 묶어서 보냄 → 재시도해도 받은 기기는 중복 없음
    const keyOf = (n) => `notice:${kstNow(Number(n.createdAt || 0)).today}:${n.id}`;
    next.noticeKeys = notices.map(keyOf);
    for (const s of subs.filter((x) => (x.cats || []).includes('공지'))) {
      const dev = deviceId(s.token || s.id);
      notices.forEach((n) => (groups[keyOf(n)] ||= []).push(dev));
      const todo = notices.filter((n) => !done(dev, keyOf(n)));
      if (todo.length) jobs.push({ keys: todo.map(keyOf), dev, sub: s, msg: { ...noticeMessage(todo), url: '#/notify' } });
    }
    next.noticeTs = Math.max(...notices.map((n) => Number(n.createdAt || 0)));
  }

  // 2) 일정: 전날 저녁 8시 이후(내일), 당일 아침 7~12시(오늘). 날짜+종류+기기로 중복 방지
  const remind = (kind, day, label) => {
    const items = schedule.itemsOn(day);
    const key = `${kind}:${day}`;
    for (const s of subs.filter((x) => (x.times || ['eve', 'morn']).includes(kind))) {
      const cats = new Set(normCats(s.cats));
      const mine = items.filter((i) => cats.has(i.category));
      if (!mine.length) continue;
      push(key, s, { title: `📅 ${label} ${fmt(day)} 일정 ${mine.length}건`, body: mine.map((i) => `${i.time ? `${i.time} ` : ''}${i.title}${i.who ? ` (${i.who})` : ''}`).join('\n'), url: '#/schedule', tag: key });
    }
    return key;
  };
  if (hour >= 20 && state.eve !== today) next.eveKey = remind('eve', addDays(today, 1), '내일');
  if (hour >= 7 && hour < 12 && state.morn !== today) next.mornKey = remind('morn', today, '오늘');
  return { jobs, next, groups };
}

/**
 * 결과 반영: 기기별 기록 갱신, 모든 기기가 끝난(성공·영구 실패·재시도 한도) 작업만 공통 상태를 전진
 */
export function settle({ now, state, next, groups, sent, results }) {
  const s = JSON.parse(JSON.stringify(sent || {}));
  for (const r of results) for (const key of r.keys) {
    const cur = s[r.dev]?.[key];
    (s[r.dev] ||= {})[key] = r.result === 'ok' ? 'ok' : r.result === 'permanent' ? 'perm' : (typeof cur === 'number' ? cur : 0) + 1;
  }
  const finished = (key) => (groups[key] || []).every((dev) => { const v = s[dev]?.[key]; return v === 'ok' || v === 'perm' || (typeof v === 'number' && v >= MAX_TRIES); });
  const st = { noticeTs: state.noticeTs, eve: state.eve, morn: state.morn };
  if (!state.noticeTs) st.noticeTs = next.noticeTs;
  if (next.noticeKeys && next.noticeKeys.every(finished)) st.noticeTs = next.noticeTs;
  if (next.eveKey && finished(next.eveKey)) st.eve = now.today;
  if (next.mornKey && finished(next.mornKey)) st.morn = now.today;
  // 대상 기기가 없던 작업(그룹 없음)도 끝난 것으로
  if ('eveKey' in next && !groups[next.eveKey]) st.eve = now.today;
  if ('mornKey' in next && !groups[next.mornKey]) st.morn = now.today;
  return { state: st, sent: s };
}

/** 오래된 기기별 기록 정리 (keepDays일 지난 날짜 키). 아직 진행 중인 공지(pendingNoticeIds)의 기록은 남김 */
export function pruneSent(sent, today, keepDays = 3, pendingNoticeIds = []) {
  const cut = addDays(today, -keepDays);
  const pending = new Set(pendingNoticeIds.map(String));
  const keep = (key) => {
    const n = key.match(/^notice:[^:]*:(.+)$/);
    if (n && pending.has(n[1])) return true;
    const m = key.match(/(\d{4}-\d{2}-\d{2})/);
    return !m || m[1] >= cut;
  };
  const out = {};
  for (const [dev, keys] of Object.entries(sent || {})) {
    const k = Object.fromEntries(Object.entries(keys).filter(([key]) => keep(key)));
    if (Object.keys(k).length) out[dev] = k;
  }
  return out;
}
