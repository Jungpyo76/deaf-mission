// 농인선교부 휴대폰 알림 보내기 (GitHub Actions에서 매시간 실행)
// - 새 공지: 올라온 뒤 다음 실행 때 바로
// - 일정: 전날 저녁 8시(내일 일정), 당일 아침 7시(오늘 일정) — 한국 시간
// 필요한 비밀값: FIREBASE_SERVICE_ACCOUNT (Firebase 서비스 계정 JSON 전체)
// 외부 패키지 없이 Node 20 내장 기능만 씁니다.
import crypto from 'node:crypto';

const SA_RAW = process.env.FIREBASE_SERVICE_ACCOUNT || '';
const MODE = process.env.NOTIFY_MODE || 'auto'; // auto | test | dry
if (!SA_RAW) {
  console.log('FIREBASE_SERVICE_ACCOUNT 비밀값이 없어 건너뜁니다 (README의 "휴대폰 알림 켜기" 참고).');
  process.exit(0);
}
/** 붙여 넣을 때 줄바꿈이 바뀌어도 읽을 수 있게: 문자열 안의 실제 줄바꿈을 \n으로 */
let PARSED_DIRECT = true;
function parseKey(raw) {
  try { return JSON.parse(raw); } catch { PARSED_DIRECT = false; }
  let out = '', inStr = false, esc = false;
  for (const ch of raw.trim()) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      else if (ch === '\n') { out += '\\n'; continue; }
      else if (ch === '\r') continue;
    } else if (ch === '"') inStr = true;
    out += ch;
  }
  return JSON.parse(out);
}
let SA;
try { SA = parseKey(SA_RAW); } catch (e) {
  console.log('FIREBASE_SERVICE_ACCOUNT 값을 읽을 수 없습니다. 내려받은 JSON 파일 내용 전체({ 부터 } 까지)를 그대로 붙여 넣었는지 확인하세요. (' + e.message.replace(/".*$/, '') + ')');
  process.exit(1);
}
if (!SA.private_key || !SA.client_email || !SA.project_id) {
  console.log('서비스 계정 JSON에 private_key·client_email·project_id가 없습니다. Firebase 콘솔 → 서비스 계정 → 새 비공개 키 생성으로 받은 파일인지 확인하세요.');
  process.exit(1);
}
/** 개인 키 다시 정리: 줄바꿈이 빠지거나 공백·\\n으로 바뀌어도 원래 PEM 모양으로 */
function fixPem(k) {
  const m = String(k).replace(/\\+n/g, '\n').match(/-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/);
  if (!m) return k;
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, '');
  return `-----BEGIN ${m[1]}-----\n${body.match(/.{1,64}/g).join('\n')}\n-----END ${m[1]}-----\n`;
}
const keyOk = (k) => { try { crypto.createPrivateKey(k); return true; } catch { return false; } };
const RAW_KEY = String(SA.private_key || '');
if (!keyOk(RAW_KEY)) SA.private_key = fixPem(RAW_KEY);
if (!keyOk(SA.private_key)) {
  const b = (fixPem(RAW_KEY).match(/-----\n([\s\S]*?)\n-----END/) || [, ''])[1].replace(/\s/g, '');
  const der = Buffer.from(b, 'base64');
  const rawBody = (RAW_KEY.match(/-----BEGIN [A-Z ]+-----([\s\S]*?)-----END/) || [, ''])[1];
  const odd = [...new Set(rawBody.replace(/[A-Za-z0-9+/=\s]/g, ''))].map((c) => `U+${c.codePointAt(0).toString(16)}`).join(' ') || '없음';
  const lens = rawBody.split(/\r?\n/).map((l) => l.length).filter(Boolean);
  let derErr = '';
  try { crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }); derErr = 'DER로는 열림'; } catch (e) { derErr = e.code || e.message; }
  console.log(`점검2: 이상한 글자 ${odd}, 줄 길이 ${[...new Set(lens)].join('/')}, 앞부분 ${der.subarray(0, 26).toString('hex')}, DER 열기 ${derErr}`);
  console.log(`점검: 처음 JSON 읽기 ${PARSED_DIRECT ? '성공' : '고쳐서 읽음'}, 원래 키 줄 수 ${RAW_KEY.split('\n').length}, 역슬래시 ${(RAW_KEY.match(/\\/g) || []).length}개, 본문%4=${b.length % 4}, DER ${der.length}바이트, 머리 ${der.subarray(0, 2).toString('hex')}, 선언 길이 ${der.length > 4 ? der.readUInt16BE(2) + 4 : '-'}`);
  // 키 내용은 보이지 않게, 모양만 알려 줌
  const k = String(SA.private_key);
  const body = (k.match(/-----BEGIN [A-Z ]+-----([\s\S]*?)-----END/) || [, ''])[1].replace(/[^A-Za-z0-9+/=]/g, '');
  console.log(`서비스 계정의 개인 키가 손상되었습니다. 키 길이 ${k.length}자, BEGIN 표시 ${/-----BEGIN/.test(k) ? '있음' : '없음'}, END 표시 ${/-----END/.test(k) ? '있음' : '없음'}, 본문 ${body.length}자 (정상은 약 1600자 이상).`);
  console.log(`JSON 항목: ${Object.keys(SA).join(', ')}`);
  console.log('Firebase 콘솔 → 서비스 계정 → 새 비공개 키 생성으로 파일을 다시 받아, 파일 내용 전체를 그대로 붙여 넣어 주세요.');
  process.exit(1);
}
const PID = SA.project_id;
const DB = `https://firestore.googleapis.com/v1/projects/${PID}/databases/(default)/documents`;

/* ---------- 인증 ---------- */
async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const claim = b64({
    iss: SA.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
  });
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${claim}`).sign(SA.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('인증 실패: ' + JSON.stringify(j));
  return j.access_token;
}
const TOKEN = await accessToken();
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

/* ---------- Firestore REST ---------- */
function val(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  if ('mapValue' in v) return obj(v.mapValue.fields || {});
  return null;
}
const obj = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, val(v)]));
function enc(x) {
  if (x === null || x === undefined) return { nullValue: null };
  if (typeof x === 'string') return { stringValue: x };
  if (typeof x === 'boolean') return { booleanValue: x };
  if (typeof x === 'number') return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(enc) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(x).map(([k, v]) => [k, enc(v)])) } };
}
async function list(col) {
  const out = [];
  let page = '';
  do {
    const r = await fetch(`${DB}/${col}?pageSize=300${page ? `&pageToken=${page}` : ''}`, { headers: H });
    const j = await r.json();
    if (j.error) throw new Error(`${col}: ${j.error.message}`);
    for (const d of j.documents || []) out.push({ ...obj(d.fields || {}), id: decodeURIComponent(d.name.split('/').pop()) });
    page = j.nextPageToken || '';
  } while (page);
  return out;
}
async function getDoc(path) {
  const r = await fetch(`${DB}/${path}`, { headers: H });
  if (r.status === 404) return null;
  const j = await r.json();
  return j.fields ? obj(j.fields) : {};
}
const putDoc = (path, data) => fetch(`${DB}/${path}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: enc(data).mapValue.fields }) });
const delDoc = (path) => fetch(`${DB}/${path}`, { method: 'DELETE', headers: H });

/* ---------- 날짜 (한국 시간) ---------- */
const pad = (n) => String(n).padStart(2, '0');
const kst = new Date(Date.now() + 9 * 3600e3);
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => ymd(new Date(parse(s).getTime() + n * 864e5));
const TODAY = ymd(kst);
const HOUR = kst.getUTCHours();
const DOWS = '일월화수목금토';
const fmt = (s) => `${parse(s).getUTCMonth() + 1}/${parse(s).getUTCDate()}(${DOWS[parse(s).getUTCDay()]})`;
const onDay = (e, day) => e.date && (e.endDate && e.endDate > e.date ? e.date <= day && day <= e.endDate : e.date === day);
const byTime = (a, b) => (a.time || '99').localeCompare(b.time || '99');

/* ---------- 데이터 ---------- */
const [events, sundays, config, courses, subs] = await Promise.all(['events', 'sundays', 'config', 'courses', 'pushSubs'].map(list));
const cfg = (k) => config.find((c) => c.key === k || c.id === k)?.value;
const REG = '농인선교부 정기';
const T = {
  meetTime: '10:00', meetTitle: '봉사자 모임', worshipTime: '11:00', worshipTitle: '주일 말씀',
  fellowshipTime: '13:00', fellowshipTitle: '오후 교제 (점심식사 후)',
  rules: { 1: '전체교제', 2: '회별교제 후 팀별교제', 3: '구역·초청 격월', 4: '팀별교제', 5: '자유교제' }, zoneOdd: false,
  ...(cfg('sundayTemplate') || {}),
};
if (T.worshipTitle === '말씀 예배') T.worshipTitle = '주일 말씀';
const WEEKLY = cfg('weekly') || [{ dow: 3, time: '19:00', title: '수요말씀' }, { dow: 4, time: '19:30', title: '봉사자 교제' }];
const revivalOn = (day) => events.some((e) => /대전도집회/.test(e.title || '') && onDay(e, day));

function fellowship(day) {
  const r = (T.rules || {})[Math.ceil(parse(day).getUTCDate() / 7)] || '';
  if (r !== '구역·초청 격월') return r;
  const odd = (parse(day).getUTCMonth() + 1) % 2 === 1;
  return odd === !!T.zoneOdd ? '구역교제' : '초청교제';
}
function regularOn(day) {
  const dow = parse(day).getUTCDay();
  const rev = revivalOn(day);
  if (dow === 0) {
    const doc = sundays.find((s) => s.id === day);
    const auto = rev && !doc?.planned;
    if (auto) return [{ time: '11:00', title: '대전도집회 주일 집회 (11:00~12:30)', category: REG }];
    if (doc?.off) return [{ title: `주일 특별 일정${doc.note ? ` · ${doc.note}` : ''}`, category: REG }];
    const f = doc?.fellowship ?? fellowship(day);
    return [
      { time: T.meetTime, title: T.meetTitle, category: REG },
      { time: T.worshipTime, title: T.worshipTitle, category: REG },
      { time: T.fellowshipTime, title: `${T.fellowshipTitle}${f ? ` · ${f}` : ''}`, category: REG },
    ];
  }
  if (rev) return [];
  return WEEKLY.filter((w) => Number(w.dow) === dow).map((w) => ({ time: w.time, title: w.title, category: REG }));
}
const courseOn = (day) => courses.flatMap((c) => (c.sessions || [])
  .filter((s) => s.date === day && (s.status || (s.done ? '완료' : '예정')) !== '취소')
  .map((s) => ({ time: s.time, title: `${c.title} ${s.no}회기`, category: '수어교육' })));
const itemsOn = (day) => [
  ...regularOn(day),
  ...events.filter((e) => e.category !== '공지' && onDay(e, day)).map((e) => ({ time: e.time, title: e.title, category: e.category || '기타' })),
  ...courseOn(day),
].sort(byTime);

/* ---------- 보내기 ---------- */
let sent = 0;
async function send(sub, title, body, url, tag) {
  if (MODE === 'dry') { console.log(`[dry] ${sub.email}: ${title} / ${body.replace(/\n/g, ' | ')}`); return; }
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${PID}/messages:send`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ message: { token: sub.token || sub.id, data: { title, body, url, tag }, webpush: { headers: { Urgency: 'high', TTL: '43200' } } } }),
  });
  if (r.ok) { sent++; return; }
  const j = await r.json().catch(() => ({}));
  const code = JSON.stringify(j);
  console.log(`보내기 실패 (${sub.email}): ${r.status} ${code.slice(0, 200)}`);
  if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(code)) await delDoc(`pushSubs/${encodeURIComponent(sub.id)}`);
}
const line = (i) => `${i.time ? `${i.time} ` : ''}${i.title}`;

console.log(`한국 시간 ${TODAY} ${HOUR}시 · 구독 기기 ${subs.length}대 · 모드 ${MODE}`);

if (MODE === 'test') {
  for (const s of subs) await send(s, '🔔 농인선교부 알림 테스트', '휴대폰 알림이 잘 연결되었습니다.', '#/notify', 'test');
  console.log(`테스트 알림 ${sent}건 보냄`);
  process.exit(0);
}

const state = (await getDoc('notifyState/main')) || {};
const next = { ...state };

// 1) 새 공지
const lastTs = Number(state.noticeTs || 0);
const notices = events.filter((e) => e.category === '공지' && Number(e.createdAt || 0) > lastTs).sort((a, b) => a.createdAt - b.createdAt);
if (!state.noticeTs) {
  // 처음 실행: 예전 공지를 한꺼번에 보내지 않도록 기준만 잡음
  next.noticeTs = Math.max(Date.now(), ...notices.map((n) => Number(n.createdAt || 0)));
} else if (notices.length) {
  for (const s of subs.filter((x) => (x.cats || []).includes('공지'))) {
    if (notices.length === 1) await send(s, `📢 새 공지 · ${notices[0].title}`, notices[0].note || '앱에서 확인하세요', '#/notify', `notice-${notices[0].id}`);
    else await send(s, `📢 새 공지 ${notices.length}건`, notices.map((n) => `· ${n.title}`).join('\n'), '#/notify', 'notice');
  }
  next.noticeTs = Math.max(...notices.map((n) => Number(n.createdAt || 0)));
}

// 2) 일정 알림
async function remind(kind, day, label) {
  const items = itemsOn(day);
  for (const s of subs.filter((x) => (x.times || ['eve', 'morn']).includes(kind))) {
    const cats = new Set(s.cats || []);
    const mine = items.filter((i) => cats.has(i.category));
    if (!mine.length) continue;
    await send(s, `📅 ${label} ${fmt(day)} 일정 ${mine.length}건`, mine.map(line).join('\n'), `#/schedule`, `${kind}-${day}`);
  }
}
if (HOUR >= 20 && state.eve !== TODAY) { await remind('eve', addDays(TODAY, 1), '내일'); next.eve = TODAY; }
if (HOUR >= 7 && HOUR < 12 && state.morn !== TODAY) { await remind('morn', TODAY, '오늘'); next.morn = TODAY; }

if (MODE !== 'dry' && JSON.stringify(next) !== JSON.stringify(state)) await putDoc('notifyState/main', next);
console.log(`보낸 알림 ${sent}건`);
