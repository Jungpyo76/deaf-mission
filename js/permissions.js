// 앱 권한 표 — firestore.rules와 같은 내용을 화면에서 쓰기 위한 것 (화면 숨김은 편의일 뿐, 실제 보호는 규칙)
export const ROLES = [
  { key: 'admin', label: '관리자', desc: '계정·권한 관리, 백업·복원, 모든 기능' },
  { key: 'ops', label: '운영 담당', desc: '부장·총무: 성도·일정·주일·역할표·회의록 관리, 출석' },
  { key: 'attendance', label: '출석 담당', desc: '출석 입력·통계' },
  { key: 'transport', label: '수송 담당', desc: '주일 수송 운전자·시간·지점' },
  { key: 'care', label: '심방 담당', desc: '심방·상담·기도제목 (민감 정보)' },
  { key: 'viewer', label: '일반 열람', desc: '일정·주일 순서·명단 보기, 회의 할 일 완료 체크' },
];
export const ROLE_LABEL = Object.fromEntries(ROLES.map((r) => [r.key, r.label]));

/** 계정 문서 → 역할 목록 (예전 문서는 viewer) */
export const rolesOf = (acct) => (Array.isArray(acct?.roles) && acct.roles.length ? acct.roles : ['viewer']);
export const isEnabled = (acct) => acct?.enabled !== false;

const ANY = ['admin', 'ops', 'attendance', 'transport', 'care', 'viewer'];
/** 권한 → 그 권한을 가진 역할 */
const PERMS = {
  'members.read': ANY,
  'members.write': ['admin', 'ops'],
  'attendance.read': ['admin', 'ops', 'attendance', 'care'],
  'attendance.write': ['admin', 'ops', 'attendance'],
  'attendance.delete': ['admin', 'ops'],
  'visits.read': ['admin', 'care'],
  'visits.write': ['admin', 'care'],
  'schedule.write': ['admin', 'ops'], // events, roles, courses, sundays, config, minutes
  'transport.write': ['admin', 'ops', 'transport'],
  'minutes.todo': ANY,
  'accounts.manage': ['admin'],
  'backup': ['admin'],
  'audit.read': ['admin'],
};
export function can(user, perm) {
  if (!user) return false;
  if (user.local) return true; // 체험 모드: 이 기기에서만, 모든 기능
  if (!isEnabled(user)) return false;
  const allowed = PERMS[perm];
  if (!allowed) return false;
  return rolesOf(user).some((r) => allowed.includes(r));
}

/** 이 사용자가 읽을 수 있는 컬렉션만 구독 */
const READ_OF = {
  members: 'members.read', attendance: 'attendance.read', visits: 'visits.read',
  events: 'members.read', roles: 'members.read', sundays: 'members.read', courses: 'members.read',
  minutes: 'members.read', config: 'members.read', library: 'members.read', allowed: 'accounts.manage',
};
export const readableCols = (user, cols) => cols.filter((c) => can(user, READ_OF[c] || '__none__'));

/** 화면(해시) → 필요한 권한 */
const VIEW_PERM = {
  visits: 'visits.read', attendance: 'attendance.read', stats: 'attendance.read', photos: 'members.write',
};
export const canView = (user, page) => !VIEW_PERM[page] || can(user, VIEW_PERM[page]);

/** 마지막 관리자 보호: 이 변경 뒤에도 활성 관리자가 1명 이상 남는지 */
export function keepsAdmin(accounts, id, next) {
  const after = accounts.map((a) => (a.id === id ? (next ? { ...a, ...next } : null) : a)).filter(Boolean);
  return after.some((a) => isEnabled(a) && rolesOf(a).includes('admin'));
}
