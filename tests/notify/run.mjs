// tools/notify.mjs 통합 테스트: Firestore 에뮬레이터 + 가짜 FCM 서버, 가상 데이터·일회용 키만 사용
// 실행: npm run test:notify  (firebase emulators:exec 안에서 돌아감)
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EMU = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const PID = 'demo-deaf-mission';
const DB = `http://${EMU}/v1/projects/${PID}/databases/(default)/documents`;
const H = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const results = [];
const assert = (c, m) => { if (!c) throw new Error(m); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log('ok  ', name); } catch (e) { results.push(false); console.log("FAIL", name, "\n     ", e.message.slice(0, 1500)); }
}

// 일회용 서비스 계정 (에뮬레이터는 키를 검사하지 않음)
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = JSON.stringify({ type: 'service_account', project_id: PID, client_email: 'test@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });

// 가짜 FCM: 토큰별 응답
const fcmCalls = [];
let behavior = {};
const fcm = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    const m = JSON.parse(b).message;
    fcmCalls.push({ token: m.token, title: m.data.title, body: m.data.body });
    const how = behavior[m.token] || 'ok';
    if (how === 'ok') { res.writeHead(200); return res.end('{}'); }
    if (how === 'gone') { res.writeHead(404); return res.end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } })); }
    if (how === 'auth') { res.writeHead(401); return res.end(JSON.stringify({ error: { status: 'UNAUTHENTICATED' } })); }
    res.writeHead(503); res.end(JSON.stringify({ error: { status: 'UNAVAILABLE' } }));
  });
});
await new Promise((r) => fcm.listen(0, '127.0.0.1', r));
const FCM = `http://127.0.0.1:${fcm.address().port}`;

const enc = (x) => (x === null ? { nullValue: null } : typeof x === 'string' ? { stringValue: x } : typeof x === 'boolean' ? { booleanValue: x }
  : typeof x === 'number' ? { integerValue: String(x) } : Array.isArray(x) ? { arrayValue: { values: x.map(enc) } }
    : { mapValue: { fields: Object.fromEntries(Object.entries(x).map(([k, v]) => [k, enc(v)])) } });
const put = (p, d) => fetch(`${DB}/${p}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: enc(d).mapValue.fields }) });
const exists = async (p) => (await fetch(`${DB}/${p}`, { headers: H })).status === 200;
const reset = () => fetch(`http://${EMU}/emulator/v1/projects/${PID}/databases/(default)/documents`, { method: 'DELETE' });
async function getJSON(p) { const j = await (await fetch(`${DB}/${p}`, { headers: H })).json(); return j.fields || null; }

/** 가짜 FCM 서버가 같은 프로세스에 있으므로 비동기로 실행 */
function run(mode, now, extra = {}) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'tools/notify.mjs')], {
      env: { ...process.env, FIREBASE_SERVICE_ACCOUNT: SA, NOTIFY_MODE: mode, FIRESTORE_EMULATOR_HOST: EMU, NOTIFY_FCM_BASE: FCM, NOTIFY_NOW: now, ...extra },
    });
    let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    const t = setTimeout(() => c.kill(), 30000);
    c.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}
const noLeak = (out) => {
  for (const s of ['a@example.test', 'b@example.test', 'c@example.test', 'tokA', 'tokB', 'tokC', '가상 민감 본문', 'BEGIN PRIVATE']) assert(!out.includes(s), `로그에 '${s}' 노출`);
};

async function seed() {
  await reset();
  await put('allowed/a@example.test', { name: '가' });
  await put('allowed/b@example.test', { name: '나' });
  await put('allowed/c@example.test', { name: '다' });
  await put('allowed/off@example.test', { name: '중지', enabled: false });
  const sub = (tok, email) => put(`pushSubs/${tok}`, { token: tok, email, cats: ['공지', '농인선교부 정기'], times: ['eve', 'morn'] });
  await sub('tokA', 'a@example.test'); await sub('tokB', 'b@example.test'); await sub('tokC', 'c@example.test');
  await sub('tokOff', 'off@example.test'); await sub('tokGone', 'gone@example.test');
  await put('notifyState/main', { noticeTs: 50 });
  await put('events/n1', { category: '공지', title: '가상 공지', note: '가상 민감 본문', date: '2027-01-02', createdAt: 100 });
}
// 2027-01-02(토) 20시 KST = 11:00Z → 공지 + 내일(주일) 일정
const SAT_EVE = '2027-01-02T11:30:00Z';

await check('dry: 보내지도 쓰지도 않음, 로그에 개인정보 없음', async () => {
  await seed(); fcmCalls.length = 0;
  const r = await run('dry', SAT_EVE);
  assert(r.code === 0, r.out);
  assert(fcmCalls.length === 0, `FCM 호출 ${fcmCalls.length}`);
  const st = await getJSON('notifyState/main');
  assert(st.noticeTs.integerValue === '50' && !st.eve, '상태가 바뀜');
  assert(!(await exists('notifyState/sent')), '기록이 써짐');
  assert(/발송 대상 3대/.test(r.out) && /계정 없음 1/.test(r.out) && /중지 1/.test(r.out), r.out);
  noLeak(r.out);
});

await check('T09·T13: 회수·중지 계정 제외, 공지 본문 미전송, 부분 실패는 실패 기기만 재시도, 무효 토큰은 그 기기만 정리', async () => {
  await seed(); fcmCalls.length = 0;
  behavior = { tokA: 'ok', tokB: 'busy', tokC: 'gone' };
  let r = await run('auto', SAT_EVE);
  assert(r.code === 0, r.out);
  const toks = new Set(fcmCalls.map((c) => c.token));
  assert(!toks.has('tokOff') && !toks.has('tokGone'), '회수·중지 계정에 보냄');
  assert(fcmCalls.every((c) => !c.body.includes('민감')), '공지 본문이 전송됨');
  assert(!(await exists('pushSubs/tokC')), '무효 토큰이 남음');
  assert(await exists('pushSubs/tokB') && await exists('pushSubs/tokA') && await exists('pushSubs/tokOff'), '정상·다른 기기가 지워짐');
  let st = await getJSON('notifyState/main');
  assert(!st.eve && st.noticeTs.integerValue === '50', 'B 실패인데 상태 전진');
  noLeak(r.out);
  // 다음 실행: B만 재시도
  fcmCalls.length = 0; behavior.tokB = 'ok';
  r = await run('auto', '2027-01-02T12:30:00Z');
  assert(r.code === 0, r.out);
  assert(fcmCalls.length && fcmCalls.every((c) => c.token === "tokB"), `재시도 대상: ${JSON.stringify(fcmCalls.map((c) => [c.token, c.title]))} / 기록: ${JSON.stringify(await getJSON("notifyState/sent"))}`);
  st = await getJSON('notifyState/main');
  assert(st.eve?.stringValue === '2027-01-02' && st.noticeTs.integerValue === '100', JSON.stringify(st));
  // 그다음 실행: 보낼 것 없음
  fcmCalls.length = 0;
  r = await run('auto', '2027-01-02T13:30:00Z');
  assert(fcmCalls.length === 0, `중복 발송 ${fcmCalls.length}`);
  noLeak(r.out);
});

await check('인증 오류: 중단하고 공통 상태 유지', async () => {
  await seed(); fcmCalls.length = 0;
  behavior = { tokA: 'auth', tokB: 'auth', tokC: 'auth' };
  const r = await run('auto', SAT_EVE);
  assert(r.code === 1, '실패 코드 아님');
  assert(fcmCalls.length === 1, `중단 안 함: ${fcmCalls.length}`);
  const st = await getJSON('notifyState/main');
  assert(!st.eve, '상태 전진');
});

await check('test 모드: 지정 기기 없으면 거부, 지정하면 그 기기에만', async () => {
  await seed(); fcmCalls.length = 0; behavior = {};
  let r = await run('test', SAT_EVE);
  assert(r.code === 1 && fcmCalls.length === 0, '지정 없이 보냄');
  const dev = 'dev-' + crypto.createHash('sha256').update('tokB').digest('hex').slice(0, 12);
  r = await run('test', SAT_EVE, { NOTIFY_TEST_DEVICE: dev });
  assert(r.code === 0, r.out);
  assert(fcmCalls.length === 1 && fcmCalls[0].token === 'tokB', JSON.stringify(fcmCalls.map((c) => c.token)));
  assert(!(await exists('notifyState/sent')), 'test가 기록을 씀');
  noLeak(r.out);
});

await check('에뮬레이터 설정은 demo- 프로젝트에서만', async () => {
  const bad = JSON.stringify({ ...JSON.parse(SA), project_id: 'deaf-mission' });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/notify.mjs')], { env: { ...process.env, FIREBASE_SERVICE_ACCOUNT: bad, NOTIFY_MODE: 'dry', FIRESTORE_EMULATOR_HOST: EMU }, encoding: 'utf8' });
  assert(r.status === 1 && /demo-/.test(r.stdout), r.stdout);
});

fcm.close();
const fail = results.filter((x) => !x).length;
console.log(`\n${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
