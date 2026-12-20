// 브라우저 회귀 테스트 (Playwright). 가상 데이터만 사용, 실제 Firebase 접속 없음.
// 실행: npm run test:e2e
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

/** fake=true: store.js를 가짜 저장소로 바꿔서 공유 모드를 흉내. false: 체험 모드(localStorage) */
function serve(fake) {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    if (p === '/js/firebase-config.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('export const firebaseConfig={apiKey:""};'); }
    if (fake && p === '/js/store.js') p = '/tests/e2e/fake-store.js';
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
}
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

const results = [];
async function check(name, fn) {
  try { await fn(); results.push([name, true]); console.log('ok  ', name); } catch (e) { results.push([name, false]); console.log('FAIL', name, '\n     ', e.message.split('\n')[0]); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

const fakeSrv = serve(true); const fakePort = await listen(fakeSrv);
const localSrv = serve(false); const localPort = await listen(localSrv);
const browser = await chromium.launch();

async function open(u, hash = '', opt = {}) {
  const ctx = await browser.newContext({ viewport: opt.viewport || { width: 390, height: 844 } });
  if (u) await ctx.addInitScript((v) => localStorage.setItem('e2e_user', v), JSON.stringify(u));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${u ? fakePort : localPort}/index.html${hash}`);
  await page.waitForTimeout(400);
  page.errors = errors;
  return page;
}
const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const subscribed = (page) => page.evaluate(() => window.__fake.log.filter((x) => x[0] === 'subscribe').map((x) => x[1]));

// ---- 로그인 결과 화면 ----
for (const [state, text] of [['needLogin', 'Google 계정으로 로그인'], ['denied', '등록되지 않은 계정'], ['disabled', '사용이 중지된 계정'], ['error', '연결할 수 없습니다']]) {
  await check(`로그인 결과 화면: ${state}`, async () => {
    const p = await open({ email: 'x@example.test', state });
    assert(await p.getByText(text).first().isVisible(), `'${text}' 안 보임`);
    assert(!(await p.evaluate(() => window.__fake.log.length)), '구독하면 안 됨');
    await p.context().close();
  });
}

// ---- 역할별 구독 ----
await check('일반 열람: 출석·심방·계정 컬렉션 구독 안 함', async () => {
  const p = await open({ email: 'viewer@example.test', roles: ['viewer'] });
  const s = await subscribed(p);
  for (const c of ['attendance', 'visits', 'allowed']) assert(!s.includes(c), `${c} 구독됨`);
  assert(s.includes('members') && s.includes('events'), '기본 컬렉션 구독 안 됨');
  assert(!(await visible(p, 'text=최근 심방')), '홈에 심방 카드가 보임');
  assert(!(await visible(p, 'text=최근 출석')), '홈에 출석 카드가 보임');
  assert(!(await visible(p, 'nav.tabs a[data-page="attendance"]')), '출석 탭이 보임');
  assert(!(await visible(p, 'button:has-text("공지 쓰기")')), '공지 쓰기 버튼이 보임');
  assert(!p.errors.length, p.errors.join());
  await p.context().close();
});
await check('관리자: 모든 컬렉션 구독', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] });
  const s = await subscribed(p);
  for (const c of ['members', 'attendance', 'visits', 'allowed', 'config']) assert(s.includes(c), `${c} 구독 안 됨`);
  assert(await visible(p, 'text=최근 심방'), '심방 카드 없음');
  await p.context().close();
});

// ---- 직접 URL 접근 ----
for (const hash of ['#/visits', '#/attendance', '#/stats', '#/photos']) {
  await check(`일반 열람이 ${hash} 직접 접근 → 권한 없음`, async () => {
    const p = await open({ email: 'viewer@example.test', roles: ['viewer'] }, hash);
    assert(await visible(p, 'text=권한이 없습니다'), '권한 없음 화면이 아님');
    assert(!(await visible(p, 'text=가상 내용')), '심방 내용이 보임');
    await p.context().close();
  });
}
await check('일반 열람의 설정: 계정 관리·백업 숨김', async () => {
  const p = await open({ email: 'viewer@example.test', roles: ['viewer'] }, '#/settings');
  assert(!(await visible(p, 'text=봉사자 계정·권한')), '계정 관리가 보임');
  assert(!(await visible(p, 'button:has-text("백업 내보내기")')), '백업 버튼이 보임');
  assert(await visible(p, 'text=내 권한'), '내 권한 없음');
  await p.context().close();
});
await check('출석 담당: 출석 화면 사용, 기록 삭제 버튼 없음, 심방 차단', async () => {
  const p = await open({ email: 'att@example.test', roles: ['attendance'] }, '#/attendance');
  assert(!(await visible(p, 'text=권한이 없습니다')), '출석 화면이 막힘');
  assert(await visible(p, '[data-act="attSave"]'), '저장 버튼 없음');
  assert(!(await visible(p, '[data-act="attDelete"]')), '삭제 버튼이 보임');
  await p.goto(p.url().replace(/#.*/, '#/visits'));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=권한이 없습니다'), '심방 화면이 열림');
  await p.context().close();
});
await check('구독 실패 시 안내 표시', async () => {
  const p = await open({ email: 'viewer@example.test', roles: ['viewer'], failCols: ['events'] });
  assert(await visible(p, 'text=일부 자료를 불러오지 못했습니다'), '실패 안내 없음');
  await p.context().close();
});

// ---- 권한 회수·변경 ----
await check('사용 중 권한 회수 → 구독 해제·데이터 정리·안내', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/visits');
  assert(await visible(p, 'text=가상 내용'), '심방이 안 보임(사전 조건)');
  await p.evaluate(() => window.__fake.setSelf(null));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=등록되지 않은 계정'), '차단 화면 아님');
  assert(!(await visible(p, 'text=가상 내용')), '민감 정보가 남아 있음');
  const un = await p.evaluate(() => window.__fake.log.filter((x) => x[0] === 'unsubscribe').length);
  assert(un >= 5, `구독 해제 ${un}건`);
  await p.context().close();
});
await check('사용 중 중지 → 중지 화면', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] });
  await p.evaluate(() => window.__fake.setSelf({ roles: ['admin'], enabled: false }));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=사용이 중지된 계정'), '중지 화면 아님');
  await p.context().close();
});
await check('사용 중 역할 축소(관리자→열람) → 심방 즉시 차단', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/visits');
  await p.evaluate(() => window.__fake.setSelf({ roles: ['viewer'], enabled: true }));
  await p.waitForTimeout(300);
  assert(await visible(p, 'text=권한이 없습니다'), '심방 화면이 계속 열림');
  const s = await p.evaluate(() => window.__fake.data && window.__fake.log.filter((x) => x[0] === 'subscribe').map((x) => x[1]));
  assert(s.filter((c) => c === 'visits').length === 1, '심방 재구독됨');
  await p.context().close();
});

// ---- 계정 관리 ----
await check('관리자: 새 계정은 일반 열람으로 추가 + 변경 이력', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/settings');
  await p.click('[data-act="addAllowed"]');
  await p.fill('input[name="email"]', 'New@Example.test');
  await p.fill('input[name="name"]', '가상신규');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const r = await p.evaluate(() => [window.__fake.data.allowed.find((a) => a.id === 'new@example.test'), window.__fake.data.audit]);
  assert(r[0] && r[0].roles.join() === 'viewer' && r[0].enabled === true, JSON.stringify(r[0]));
  assert(r[1].some((a) => a.type === 'account.create' && a.docId === 'new@example.test'), '이력 없음');
  assert(!JSON.stringify(r[1]).includes('가상신규'), '이력에 이름이 들어감');
  await p.context().close();
});
await check('관리자: 마지막 관리자 해제 거부', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/settings');
  await p.click('[data-act="editAccount"][data-id="admin@example.test"]');
  await p.click('.sheet label.check:has-text("관리자")');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const a = await p.evaluate(() => window.__fake.data.allowed.find((x) => x.id === 'admin@example.test'));
  assert(a.roles.includes('admin'), '관리자 권한이 빠짐');
  assert(await visible(p, 'text=최소 1명'), '안내 없음');
  await p.context().close();
});
await check('관리자: 다른 계정 역할 부여·중지', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/settings');
  await p.click('[data-act="editAccount"][data-id="viewer@example.test"]');
  await p.click('.sheet label.check:has-text("출석 담당")');
  await p.selectOption('.sheet select[name="enabled"]', 'off');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const a = await p.evaluate(() => window.__fake.data.allowed.find((x) => x.id === 'viewer@example.test'));
  assert(a.roles.includes('attendance') && a.roles.includes('viewer') && a.enabled === false, JSON.stringify(a));
  await p.context().close();
});

// ---- 체험 모드 회귀 ----
await check('체험 모드: 모든 메뉴 열림, 오류 없음', async () => {
  const p = await open(null);
  for (const h of ['#/home', '#/members', '#/zones', '#/visits', '#/attendance', '#/stats', '#/schedule', '#/edu', '#/sunday', '#/roles', '#/transport', '#/minutes', '#/settings', '#/notify', '#/photos']) {
    await p.goto(p.url().replace(/#.*|$/, h));
    await p.waitForTimeout(120);
    assert(!(await visible(p, 'text=권한이 없습니다')), `${h} 막힘`);
  }
  assert(!p.errors.length, p.errors.join());
  await p.context().close();
});

await browser.close();
fakeSrv.close(); localSrv.close();
const fail = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
