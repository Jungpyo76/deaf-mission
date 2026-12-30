// 농인선교부 휴대폰 알림 보내기 (GitHub Actions에서 매시간 실행 — 정확한 시각은 보장되지 않음)
// - 새 공지: 올라온 뒤 다음 실행 때 (잠금 화면에는 제목만, 본문은 앱에서)
// - 일정: 전날 저녁 8시 이후(내일 일정), 당일 아침 7~12시(오늘 일정) — 한국 시간
// - 등록·활성 계정의 기기에만 보냄. 날짜+종류+기기별로 기록해 중복 없이, 실패한 기기만 재시도(최대 3번)
// - 무효 토큰은 그 기기만 정리. 로그에는 이메일·토큰·본문을 남기지 않음(익명 기기 ID만)
// 모드: auto(평소) | dry(보내지도 쓰지도 않음) | test(NOTIFY_TEST_DEVICE로 지정한 기기에만 테스트 알림)
// 필요한 비밀값: FIREBASE_SERVICE_ACCOUNT (Firebase 서비스 계정 JSON 전체)
// 외부 패키지 없이 Node 20 내장 기능만 씁니다.
import crypto from 'node:crypto';
import { makeSchedule, eligibleSubs, classify, deviceId, planRun, settle, pruneSent, kstNow } from './notify-core.mjs';

const SA_RAW = process.env.FIREBASE_SERVICE_ACCOUNT || '';
const MODE = process.env.NOTIFY_MODE || 'auto'; // auto | test | dry
const TEST_DEVICE = (process.env.NOTIFY_TEST_DEVICE || '').trim();
if (!['auto', 'dry', 'test'].includes(MODE)) { console.log(`알 수 없는 모드: ${MODE}`); process.exit(1); }
if (MODE === 'test' && !/^dev-[0-9a-f]{6,12}$/.test(TEST_DEVICE)) {
  console.log('테스트 알림은 지정한 기기에만 보냅니다. 앱의 알림 화면에 나오는 "이 기기 알림 ID"(dev-로 시작)를 test_device에 넣어 주세요.');
  process.exit(1);
}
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
  // 줄바꿈·공백이 어디에 끼었든(표시 줄 안까지) 모두 지우고 다시 64자씩 맞춤
  const flat = String(k).replace(/\\+n/g, '').replace(/\s+/g, '');
  const m = flat.match(/-----BEGIN([A-Z]+)-----([A-Za-z0-9+/=]+)-----END\1-----/);
  if (!m) return k;
  const label = { PRIVATEKEY: 'PRIVATE KEY', RSAPRIVATEKEY: 'RSA PRIVATE KEY' }[m[1]] || m[1];
  return `-----BEGIN ${label}-----\n${m[2].match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
}
const keyOk = (k) => { try { crypto.createPrivateKey(k); return true; } catch { return false; } };
const RAW_KEY = String(SA.private_key || '');
if (!keyOk(RAW_KEY)) SA.private_key = fixPem(RAW_KEY);
if (!keyOk(SA.private_key)) {
  // 키 내용은 보이지 않게, 모양만 알려 줌
  const k = String(SA.private_key);
  const body = (k.match(/-----BEGIN [A-Z ]+-----([\s\S]*?)-----END/) || [, ''])[1].replace(/[^A-Za-z0-9+/=]/g, '');
  console.log(`서비스 계정의 개인 키가 손상되었습니다. 키 길이 ${k.length}자, BEGIN 표시 ${/-----BEGIN/.test(k) ? '있음' : '없음'}, END 표시 ${/-----END/.test(k) ? '있음' : '없음'}, 본문 ${body.length}자 (정상은 약 1600자 이상).`);
  console.log(`JSON 항목: ${Object.keys(SA).join(', ')}`);
  console.log('Firebase 콘솔 → 서비스 계정 → 새 비공개 키 생성으로 파일을 다시 받아, 파일 내용 전체를 그대로 붙여 넣어 주세요.');
  process.exit(1);
}
const PID = SA.project_id;
// 테스트 전용: Firestore 에뮬레이터 + 가짜 FCM 서버 (에뮬레이터를 쓸 때만, demo- 프로젝트만 허용)
const EMU = process.env.FIRESTORE_EMULATOR_HOST || '';
if (EMU && !PID.startsWith('demo-')) { console.log('에뮬레이터 모드는 demo- 프로젝트에서만 씁니다.'); process.exit(1); }
const DB = EMU ? `http://${EMU}/v1/projects/${PID}/databases/(default)/documents`
  : `https://firestore.googleapis.com/v1/projects/${PID}/databases/(default)/documents`;
const FCM = EMU && process.env.NOTIFY_FCM_BASE ? process.env.NOTIFY_FCM_BASE : 'https://fcm.googleapis.com';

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
  if (!j.access_token) throw new Error('인증 실패: ' + (j.error || r.status));
  return j.access_token;
}
const TOKEN = EMU ? 'owner' : await accessToken();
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
    if (!r.ok || j.error) throw new Error(`${col} 읽기 실패: ${r.status} ${j.error?.status || ''}`);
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
async function putDoc(path, data) {
  if (MODE === 'dry') return;
  const r = await fetch(`${DB}/${path}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: enc(data).mapValue.fields }) });
  if (!r.ok) throw new Error(`${path.split('/')[0]} 저장 실패: ${r.status}`);
}
async function delDoc(path) {
  if (MODE !== 'auto') return; // dry·test에서는 지우지 않음
  const r = await fetch(`${DB}/${path}`, { method: 'DELETE', headers: H });
  if (!r.ok && r.status !== 404) throw new Error(`삭제 실패: ${r.status}`);
}

/* ---------- 데이터 ---------- */
const NOW_MS = EMU && process.env.NOTIFY_NOW ? Date.parse(process.env.NOTIFY_NOW) : Date.now();
const NOW = { ...kstNow(NOW_MS), ms: NOW_MS };
const [events, sundays, config, courses, roles, allSubs, allowed] = await Promise.all(['events', 'sundays', 'config', 'courses', 'roles', 'pushSubs', 'allowed'].map(list));
const schedule = makeSchedule({ events, sundays, config, courses, roles });
const { subs, skipped } = eligibleSubs(allSubs, allowed);
console.log(`한국 시간 ${NOW.today} ${NOW.hour}시 · 모드 ${MODE} · 등록 기기 ${allSubs.length}대 중 발송 대상 ${subs.length}대`
  + ` (계정 없음 ${skipped.noAccount} · 중지 ${skipped.disabled} · 이메일 없음 ${skipped.noEmail})`);

/* ---------- 보내기 ---------- */
const count = { ok: 0, transient: 0, permanent: 0, removed: 0 };
async function send(sub, msg) {
  const dev = deviceId(sub.token || sub.id);
  if (MODE === 'dry') { console.log(`[dry] ${dev}: ${msg.title} (${msg.body.split('\n').length}줄)`); return 'ok'; }
  let status = 0; let j = {};
  try {
    const r = await fetch(`${FCM}/v1/projects/${PID}/messages:send`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ message: { token: sub.token || sub.id, data: { title: msg.title, body: msg.body, url: msg.url, tag: msg.tag || '' }, webpush: { headers: { Urgency: 'high', TTL: '43200' } } } }),
    });
    status = r.status;
    j = r.ok ? {} : await r.json().catch(() => ({}));
  } catch { status = 0; } // 연결 오류 → 일시 오류
  const result = classify(status, j);
  count[result === 'fatal' ? 'transient' : result]++;
  if (result !== 'ok') console.log(`보내기 실패 ${dev}: ${status} ${j.error?.status || ''} → ${result === 'permanent' ? '무효 토큰(이 기기만 정리)' : result === 'fatal' ? '인증·설정 문제(중단)' : '다음 실행에 재시도'}`);
  if (result === 'permanent') {
    try { await delDoc(`pushSubs/${encodeURIComponent(sub.id)}`); if (MODE === 'auto') count.removed++; } catch (e) { console.log(`정리 실패 ${dev}: ${e.message}`); }
  }
  return result;
}

if (MODE === 'test') {
  const targets = subs.filter((s) => deviceId(s.token || s.id).startsWith(TEST_DEVICE));
  if (targets.length !== 1) { console.log(`지정한 기기(${TEST_DEVICE})를 ${targets.length ? '하나로 특정할 수 없습니다' : '발송 대상에서 찾지 못했습니다'}. 보내지 않습니다.`); process.exit(1); }
  const r = await send(targets[0], { title: '🔔 농인선교부 알림 테스트', body: '휴대폰 알림이 잘 연결되었습니다.', url: '#/notify', tag: 'test' });
  console.log(`테스트 알림: ${r}`);
  process.exit(r === 'ok' ? 0 : 1);
}

const state = (await getDoc('notifyState/main')) || {};
const sentDoc = (await getDoc('notifyState/sent')) || {};
const pendingNotices = events.filter((e) => e.category === '공지' && Number(e.createdAt || 0) > Number(state.noticeTs || 0)).map((e) => e.id);
let sent = pruneSent(sentDoc.devices || {}, NOW.today, 3, state.noticeTs ? pendingNotices : []);
const plan = planRun({ now: NOW, subs, events, schedule, state: { noticeTs: state.noticeTs, eve: state.eve, morn: state.morn }, sent });
console.log(`이번 실행 보낼 알림 ${plan.jobs.length}건 (${[...new Set(plan.jobs.flatMap((j) => j.keys.map((k) => k.split(':')[0])))].join(', ') || '없음'})`);

const results = [];
for (const job of plan.jobs) {
  const result = await send(job.sub, job.msg);
  if (result === 'fatal') {
    console.log('인증·설정 문제로 중단합니다. 공통 상태는 바꾸지 않습니다.');
    // 이미 보낸 기기는 기록(다음 실행 때 중복 방지)
    if (results.length) await putDoc('notifyState/sent', { devices: settle({ now: NOW, state, next: plan.next, groups: plan.groups, sent, results }).sent, updatedAt: Date.now() });
    process.exit(1);
  }
  results.push({ dev: job.dev, keys: job.keys, result });
  // 보낼 때마다 기기별 기록 저장 → 실행이 중간에 끊겨도 다시 보내지 않음
  if (MODE === 'auto') await putDoc('notifyState/sent', { devices: settle({ now: NOW, state, next: plan.next, groups: plan.groups, sent, results }).sent, updatedAt: Date.now() });
}
const fin = settle({ now: NOW, state, next: plan.next, groups: plan.groups, sent, results });
const changed = JSON.stringify(fin.state) !== JSON.stringify({ noticeTs: state.noticeTs, eve: state.eve, morn: state.morn });
if (changed) await putDoc('notifyState/main', Object.fromEntries(Object.entries(fin.state).filter(([, v]) => v != null)));
if (MODE === 'auto' && (results.length || JSON.stringify(fin.sent) !== JSON.stringify(sentDoc.devices || {}))) await putDoc('notifyState/sent', { devices: fin.sent, updatedAt: Date.now() });
console.log(`결과: 성공 ${count.ok} · 재시도 예정 ${count.transient} · 무효 토큰 ${count.permanent}(정리 ${count.removed}) · 상태 ${changed ? (MODE === 'dry' ? '변경 예정(dry라 저장 안 함)' : '갱신') : '그대로'}`);
