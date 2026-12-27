// Firestore 보안 규칙 테스트 — 에뮬레이터 전용 (데모 프로젝트, 합성 데이터만)
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, runTransaction } from 'firebase/firestore';
import { mergeAttendance } from '../../js/attendance.js';

let env;
const PROJECT = 'demo-deaf-mission';
const ACCOUNTS = {
  'admin@test.dev': { name: '관리자', roles: ['admin'] },
  'admin2@test.dev': { name: '관리자2', roles: ['admin'] },
  'ops@test.dev': { name: '운영', roles: ['ops'] },
  'att@test.dev': { name: '출석', roles: ['attendance'] },
  'bus@test.dev': { name: '수송', roles: ['transport'] },
  'care@test.dev': { name: '심방', roles: ['care'] },
  'view@test.dev': { name: '열람', roles: ['viewer'] },
  'legacy@test.dev': { name: '예전 계정' },            // roles 없음 → viewer
  'off@test.dev': { name: '중지', roles: ['admin'], enabled: false },
};
const as = (email, verified = true) => env.authenticatedContext(email.replace(/\W/g, ''), { email, email_verified: verified }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [e, v] of Object.entries(ACCOUNTS)) await setDoc(doc(db, 'allowed', e), v);
    await setDoc(doc(db, 'members', 'm1'), { name: '가상성도', kind: '농인' });
    await setDoc(doc(db, 'attendance', '2027-01-03_sun'), { date: '2027-01-03', service: '주일 말씀', present: ['m1'] });
    await setDoc(doc(db, 'visits', 'v1'), { memberId: 'm1', content: '가상 심방', prayer: '가상 기도제목' });
    await setDoc(doc(db, 'events', 'e1'), { title: '가상 일정', date: '2027-01-03' });
    await setDoc(doc(db, 'sundays', '2027-01-03'), { date: '2027-01-03', planned: true, transport: {} });
    await setDoc(doc(db, 'config', 'transport'), { key: 'transport', value: {} });
    await setDoc(doc(db, 'config', 'weekly'), { key: 'weekly', value: [] });
    await setDoc(doc(db, 'minutes', 'mn1'), { title: '가상 회의', todos: [{ text: 'a', done: false }] });
    await setDoc(doc(db, 'library', 'h1'), { kind: '찬송', no: '288', title: '가상 곡' });
    await setDoc(doc(db, 'pushSubs', 'tokA'), { token: 'tokA', email: 'view@test.dev' });
    await setDoc(doc(db, 'notifyState', 'main'), { eve: '2027-01-01' });
  });
});

// T01 미인증·미등록·비활성·미인증 이메일
test('T01 로그인 안 함: 모든 컬렉션 거부', async () => {
  for (const c of ['members', 'attendance', 'visits', 'events', 'allowed', 'minutes'])
    await assertFails(getDocs(collection(anon(), c)));
});
test('T01 미등록 계정: 거부', async () => {
  const db = as('stranger@test.dev');
  await assertFails(getDoc(doc(db, 'members', 'm1')));
  await assertFails(getDoc(doc(db, 'events', 'e1')));
});
test('T01 비활성 계정(enabled:false): 관리자라도 거부', async () => {
  const db = as('off@test.dev');
  await assertFails(getDoc(doc(db, 'members', 'm1')));
  await assertFails(getDocs(collection(db, 'allowed')));
});
test('T01 이메일 미인증 토큰: 거부', async () => {
  await assertFails(getDoc(doc(as('admin@test.dev', false), 'members', 'm1')));
});
test('대소문자 다른 이메일도 같은 계정으로 인정', async () => {
  await assertSucceeds(getDoc(doc(as('View@Test.dev'), 'members', 'm1')));
});

// 허용 계정 관리 (T02)
test('T02 일반 열람자: 본인 계정 문서만 읽기, 목록·수정 거부', async () => {
  const db = as('view@test.dev');
  await assertSucceeds(getDoc(doc(db, 'allowed', 'view@test.dev')));
  await assertFails(getDoc(doc(db, 'allowed', 'admin@test.dev')));
  await assertFails(getDocs(collection(db, 'allowed')));
  await assertFails(updateDoc(doc(db, 'allowed', 'view@test.dev'), { roles: ['admin'] }));
  await assertFails(setDoc(doc(db, 'allowed', 'new@test.dev'), { roles: ['viewer'] }));
});
test('T02 운영 담당도 권한 변경 불가', async () => {
  const db = as('ops@test.dev');
  await assertFails(updateDoc(doc(db, 'allowed', 'att@test.dev'), { roles: ['admin'] }));
  await assertFails(getDocs(collection(db, 'allowed')));
});
test('관리자: 계정 추가·역할 변경·중지·삭제 가능', async () => {
  const db = as('admin@test.dev');
  await assertSucceeds(getDocs(collection(db, 'allowed')));
  await assertSucceeds(setDoc(doc(db, 'allowed', 'new@test.dev'), { name: '새', roles: ['viewer'], enabled: true }));
  await assertSucceeds(updateDoc(doc(db, 'allowed', 'att@test.dev'), { roles: ['attendance', 'transport'] }));
  await assertSucceeds(updateDoc(doc(db, 'allowed', 'view@test.dev'), { enabled: false }));
  await assertSucceeds(deleteDoc(doc(db, 'allowed', 'legacy@test.dev')));
  await assertFails(setDoc(doc(db, 'allowed', 'Upper@Test.dev'), { roles: ['viewer'] })); // 문서 ID는 소문자만
});
test('마지막 관리자 보호: 관리자는 자기 관리자 역할 제거·중지·삭제 불가', async () => {
  const db = as('admin@test.dev');
  await assertFails(updateDoc(doc(db, 'allowed', 'admin@test.dev'), { roles: ['ops'] }));
  await assertFails(updateDoc(doc(db, 'allowed', 'admin@test.dev'), { enabled: false }));
  await assertFails(deleteDoc(doc(db, 'allowed', 'admin@test.dev')));
  await assertSucceeds(updateDoc(doc(db, 'allowed', 'admin@test.dev'), { name: '이름만 변경' }));
  await assertSucceeds(updateDoc(doc(db, 'allowed', 'admin2@test.dev'), { roles: ['ops'] })); // 다른 관리자는 가능
});

// 역할별 허용·거부
test('성도 명단: 활성 사용자 읽기, 쓰기는 관리자·운영만', async () => {
  for (const e of ['view@test.dev', 'legacy@test.dev', 'bus@test.dev']) {
    await assertSucceeds(getDoc(doc(as(e), 'members', 'm1')));
    await assertFails(updateDoc(doc(as(e), 'members', 'm1'), { name: 'x' }));
  }
  await assertSucceeds(updateDoc(doc(as('ops@test.dev'), 'members', 'm1'), { phone: '000' }));
  await assertSucceeds(setDoc(doc(as('admin@test.dev'), 'members', 'm2'), { name: '새 성도' }));
});
test('출석: 출석 담당 입력 가능, 열람자·수송 거부, 심방 담당은 열람만', async () => {
  await assertSucceeds(setDoc(doc(as('att@test.dev'), 'attendance', '2027-01-10_sun'), { date: '2027-01-10', present: [] }));
  await assertSucceeds(updateDoc(doc(as('att@test.dev'), 'attendance', '2027-01-03_sun'), { present: [] }));
  await assertFails(deleteDoc(doc(as('att@test.dev'), 'attendance', '2027-01-03_sun')));
  await assertFails(getDoc(doc(as('view@test.dev'), 'attendance', '2027-01-03_sun')));
  await assertFails(getDoc(doc(as('bus@test.dev'), 'attendance', '2027-01-03_sun')));
  await assertSucceeds(getDoc(doc(as('care@test.dev'), 'attendance', '2027-01-03_sun')));
  await assertFails(updateDoc(doc(as('care@test.dev'), 'attendance', '2027-01-03_sun'), { present: [] }));
});
test('심방·기도제목(민감): 관리자·심방 담당만, 운영 담당도 별도 권한 없이는 거부', async () => {
  await assertSucceeds(getDoc(doc(as('care@test.dev'), 'visits', 'v1')));
  await assertSucceeds(getDoc(doc(as('admin@test.dev'), 'visits', 'v1')));
  for (const e of ['ops@test.dev', 'att@test.dev', 'view@test.dev', 'legacy@test.dev']) {
    await assertFails(getDoc(doc(as(e), 'visits', 'v1')));
    await assertFails(getDocs(collection(as(e), 'visits')));
  }
});
test('찬송·암송 목록: 모두 열람, 쓰기는 관리자·운영만, 미인증 거부', async () => {
  await assertSucceeds(getDoc(doc(as('view@test.dev'), 'library', 'h1')));
  await assertFails(getDoc(doc(anon(), 'library', 'h1')));
  await assertFails(updateDoc(doc(as('view@test.dev'), 'library', 'h1'), { title: 'x' }));
  await assertFails(setDoc(doc(as('bus@test.dev'), 'library', 'h2'), { kind: '암송', ref: '시편 23:1' }));
  await assertSucceeds(setDoc(doc(as('ops@test.dev'), 'library', 'h2'), { kind: '암송', ref: '시편 23:1' }));
  await assertSucceeds(deleteDoc(doc(as('ops@test.dev'), 'library', 'h2')));
});
test('일정·설정: 모두 열람, 쓰기는 관리자·운영만', async () => {
  await assertSucceeds(getDoc(doc(as('view@test.dev'), 'events', 'e1')));
  await assertFails(updateDoc(doc(as('view@test.dev'), 'events', 'e1'), { title: 'x' }));
  await assertFails(updateDoc(doc(as('att@test.dev'), 'config', 'weekly'), { value: [1] }));
  await assertSucceeds(updateDoc(doc(as('ops@test.dev'), 'events', 'e1'), { title: '변경' }));
});
test('수송 담당: 주일 수송 필드·수송 지점만 수정 가능', async () => {
  const db = as('bus@test.dev');
  await assertSucceeds(updateDoc(doc(db, 'sundays', '2027-01-03'), { transport: { 'P:둔산': '가상' }, transportTimes: {} }));
  await assertSucceeds(updateDoc(doc(db, 'sundays', '2027-01-03'), { transport: { 'P:둔산': '가상' }, transportIds: { 'P:둔산': ['m1'] } }));
  await assertSucceeds(setDoc(doc(db, 'sundays', '2027-01-10'), { date: '2027-01-10', transport: {} }));
  await assertSucceeds(updateDoc(doc(db, 'sundays', '2027-01-03'), { transportSkip: ['P:둔산'] }));
  await assertFails(updateDoc(doc(db, 'sundays', '2027-01-03'), { planned: false }));
  await assertSucceeds(updateDoc(doc(db, 'config', 'transport'), { value: { pickup: [] } }));
  await assertFails(updateDoc(doc(db, 'config', 'weekly'), { value: [] }));
});
test('회의록: 할 일 완료 체크는 누구나, 내용 수정은 운영 권한', async () => {
  const db = as('view@test.dev');
  await assertSucceeds(updateDoc(doc(db, 'minutes', 'mn1'), { todos: [{ text: 'a', done: true }], updatedAt: 1 }));
  await assertFails(updateDoc(doc(db, 'minutes', 'mn1'), { title: 'x' }));
  await assertFails(deleteDoc(doc(db, 'minutes', 'mn1')));
});

// 알림 기기
test('알림 기기: 본인 것만 등록·조회·해지, 타인 토큰 조회·수정·목록 거부', async () => {
  const mine = as('view@test.dev'), other = as('att@test.dev');
  await assertSucceeds(getDoc(doc(mine, 'pushSubs', 'tokA')));
  await assertFails(getDoc(doc(other, 'pushSubs', 'tokA')));
  await assertFails(updateDoc(doc(other, 'pushSubs', 'tokA'), { cats: [] }));
  await assertFails(deleteDoc(doc(other, 'pushSubs', 'tokA')));
  await assertFails(getDocs(collection(other, 'pushSubs')));
  await assertFails(getDocs(collection(as('admin@test.dev'), 'pushSubs')));
  await assertFails(setDoc(doc(other, 'pushSubs', 'tokB'), { token: 'tokB', email: 'view@test.dev' })); // 남의 이메일로 등록
  await assertSucceeds(setDoc(doc(other, 'pushSubs', 'tokC'), { token: 'tokC', email: 'att@test.dev' }));
  await assertSucceeds(deleteDoc(doc(mine, 'pushSubs', 'tokA')));
});
test('notifyState: 관리자 포함 모두 거부', async () => {
  await assertFails(getDoc(doc(as('admin@test.dev'), 'notifyState', 'main')));
  await assertFails(setDoc(doc(as('admin@test.dev'), 'notifyState', 'main'), { eve: 'x' }));
});
test('변경 이력: 본인·서버시간으로만 생성, 수정·삭제 불가, 읽기는 관리자', async () => {
  const db = as('att@test.dev');
  await assertSucceeds(setDoc(doc(db, 'audit', 'a1'), { by: 'att@test.dev', at: serverTimestamp(), type: 'attendance.save', col: 'attendance', docId: 'x' }));
  await assertFails(setDoc(doc(db, 'audit', 'a2'), { by: 'admin@test.dev', at: serverTimestamp(), type: 'x' }));
  await assertFails(setDoc(doc(db, 'audit', 'a3'), { by: 'att@test.dev', at: new Date(0), type: 'x' }));
  await assertFails(updateDoc(doc(db, 'audit', 'a1'), { type: 'y' }));
  await assertFails(getDoc(doc(db, 'audit', 'a1')));
  await assertSucceeds(getDoc(doc(as('admin@test.dev'), 'audit', 'a1')));
  await assertFails(deleteDoc(doc(as('admin@test.dev'), 'audit', 'a1')));
});
test('출석 휴지통: 삭제 표시는 관리자·운영만, 출석 담당은 다시 입력(deleted:false)만', async () => {
  await assertFails(updateDoc(doc(as('att@test.dev'), 'attendance', '2027-01-03_sun'), { deleted: true }));
  await assertFails(setDoc(doc(as('att@test.dev'), 'attendance', '2027-01-17_sun'), { date: '2027-01-17', deleted: true }));
  await assertSucceeds(updateDoc(doc(as('ops@test.dev'), 'attendance', '2027-01-03_sun'), { deleted: true }));
  await assertSucceeds(updateDoc(doc(as('att@test.dev'), 'attendance', '2027-01-03_sun'), { deleted: false, present: ['m1'] }));
});
test('변경 이력: 정해진 항목 외(내용 복사 등) 거부', async () => {
  await assertFails(setDoc(doc(as('att@test.dev'), 'audit', 'a9'), { by: 'att@test.dev', at: serverTimestamp(), type: 'x', col: 'members', docId: 'm1', fields: [], name: '이름' }));
});
test('변경 이력: 알림 등록(기기 토큰) 기록 거부', async () => {
  await assertFails(setDoc(doc(as('att@test.dev'), 'audit', 'a10'), { by: 'att@test.dev', at: serverTimestamp(), type: 'pushSubs.set', col: 'pushSubs', docId: 'tok' }));
});
test('T03·T04: 두 기기가 같은 세션에 동시에 처음 저장 → 문서 1개, 양쪽 체크 모두 반영', async () => {
  const save = (email, present) => { const fdb = as(email); return runTransaction(fdb, async (tx) => {
    const ref = doc(fdb, 'attendance', '2027-02-07_sun');
    const snap = await tx.get(ref);
    const r = mergeAttendance(snap.exists() ? snap.data() : null, null, { present, guests: 0, note: '' });
    tx.set(ref, { date: '2027-02-07', service: '주일 말씀', serviceKey: 'sun', ...r.next });
  }); };
  await Promise.all([save('att@test.dev', ['m1', 'm2']), save('ops@test.dev', ['m3']), save('admin@test.dev', ['m2', 'm4'])]);
  await env.withSecurityRulesDisabled(async (ctx) => {
    const all = await getDocs(query(collection(ctx.firestore(), 'attendance'), where('date', '==', '2027-02-07')));
    if (all.size !== 1) throw new Error('문서 ' + all.size + '개');
    const p = all.docs[0].data().present.sort().join();
    if (p !== 'm1,m2,m3,m4') throw new Error('출석 ' + p);
  });
});
test('알 수 없는 경로: 거부', async () => {
  await assertFails(setDoc(doc(as('admin@test.dev'), 'whatever', 'x'), { a: 1 }));
});
