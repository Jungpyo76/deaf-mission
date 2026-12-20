// 화면 권한 표(js/permissions.js)가 firestore.rules와 같은 정책인지 확인 — 가상 계정만 사용
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { can, readableCols, canView, keepsAdmin, rolesOf, isEnabled } from '../../js/permissions.js';

const U = (roles, extra = {}) => ({ email: 'x@example.test', roles, enabled: true, ...extra });
const COLS = ['members', 'attendance', 'visits', 'events', 'roles', 'sundays', 'courses', 'minutes', 'config', 'allowed'];

test('역할 미지정(예전 계정)은 일반 열람', () => {
  assert.deepEqual(rolesOf({}), ['viewer']);
  assert.deepEqual(rolesOf({ roles: [] }), ['viewer']);
  assert.equal(isEnabled({}), true);
  assert.equal(isEnabled({ enabled: false }), false);
});

test('로그인 안 함·중지 계정은 아무 권한 없음', () => {
  assert.equal(can(null, 'members.read'), false);
  assert.equal(can(U(['admin'], { enabled: false }), 'members.read'), false);
  assert.deepEqual(readableCols(U(['admin'], { enabled: false }), COLS), []);
});

test('일반 열람: 기본 자료만, 출석·심방·계정 불가', () => {
  const v = U(['viewer']);
  assert.deepEqual(readableCols(v, COLS), ['members', 'events', 'roles', 'sundays', 'courses', 'minutes', 'config']);
  for (const p of ['members.write', 'attendance.read', 'visits.read', 'schedule.write', 'transport.write', 'accounts.manage', 'backup']) assert.equal(can(v, p), false, p);
  assert.equal(can(v, 'minutes.todo'), true);
  assert.equal(canView(v, 'visits'), false);
  assert.equal(canView(v, 'attendance'), false);
  assert.equal(canView(v, 'stats'), false);
  assert.equal(canView(v, 'schedule'), true);
});

test('출석 담당: 입력은 되지만 삭제·심방은 불가', () => {
  const a = U(['attendance']);
  assert.equal(can(a, 'attendance.write'), true);
  assert.equal(can(a, 'attendance.delete'), false);
  assert.equal(can(a, 'visits.read'), false);
  assert.ok(readableCols(a, COLS).includes('attendance'));
});

test('심방 담당: 심방 읽기·쓰기, 출석 읽기만', () => {
  const c = U(['care']);
  assert.equal(can(c, 'visits.write'), true);
  assert.equal(can(c, 'attendance.read'), true);
  assert.equal(can(c, 'attendance.write'), false);
});

test('수송 담당: 수송만 쓰기', () => {
  const t = U(['transport']);
  assert.equal(can(t, 'transport.write'), true);
  assert.equal(can(t, 'schedule.write'), false);
  assert.equal(can(t, 'members.write'), false);
});

test('운영 담당: 관리하지만 계정·백업·심방은 불가', () => {
  const o = U(['ops']);
  for (const p of ['members.write', 'schedule.write', 'attendance.delete', 'transport.write']) assert.equal(can(o, p), true, p);
  for (const p of ['accounts.manage', 'backup', 'visits.read']) assert.equal(can(o, p), false, p);
  assert.equal(readableCols(o, COLS).includes('allowed'), false);
});

test('관리자: 모든 컬렉션', () => {
  assert.deepEqual(readableCols(U(['admin']), COLS), COLS);
});

test('여러 역할은 합쳐짐', () => {
  const m = U(['attendance', 'transport']);
  assert.equal(can(m, 'attendance.write'), true);
  assert.equal(can(m, 'transport.write'), true);
});

test('체험 모드(이 기기 전용)는 모든 기능', () => {
  assert.equal(can({ local: true }, 'backup'), true);
});

test('마지막 관리자 보호', () => {
  const acc = [{ id: 'a', roles: ['admin'] }, { id: 'b', roles: ['viewer'] }];
  assert.equal(keepsAdmin(acc, 'a', { roles: ['viewer'] }), false);
  assert.equal(keepsAdmin(acc, 'a', { enabled: false }), false);
  assert.equal(keepsAdmin(acc, 'a', null), false);
  assert.equal(keepsAdmin(acc, 'b', { roles: ['admin'] }), true);
  const two = [...acc, { id: 'c', roles: ['admin'] }];
  assert.equal(keepsAdmin(two, 'a', null), true);
  assert.equal(keepsAdmin([{ id: 'a', roles: ['admin'] }, { id: 'c', roles: ['admin'], enabled: false }], 'a', { roles: ['ops'] }), false);
});
