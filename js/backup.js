// 백업 v2 만들기·검사·미리보기 (순수 함수 — 브라우저와 Node 테스트에서 함께 씀)
export const SCHEMA_VERSION = 2;
/** 백업 대상. 권한(allowed)·알림 토큰(pushSubs)·발송 상태(notifyState)·변경 이력(audit)은 제외 */
export const BACKUP_COLS = ['members', 'attendance', 'visits', 'events', 'roles', 'sundays', 'courses', 'minutes', 'config', 'library'];
const EXCLUDED = ['allowed', 'pushSubs', 'notifyState', 'audit'];
/** 가져올 때 쓰는 순서 (성도 먼저) */
const ORDER = ['members', 'config', 'events', 'courses', 'sundays', 'roles', 'minutes', 'attendance', 'visits'];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REQUIRED = {
  members: (x) => (typeof x.name === 'string' && x.name.trim() ? null : '이름 없음'),
  attendance: (x) => (!DATE.test(x.date || '') ? '날짜 형식 오류' : !x.service ? '예배 없음' : !Array.isArray(x.present || []) ? '출석 명단 형식 오류' : null),
  visits: (x) => (!DATE.test(x.date || '') ? '날짜 형식 오류' : null),
  events: (x) => (!DATE.test(x.date || '') ? '날짜 형식 오류' : null),
  roles: (x) => (!DATE.test(x.date || '') ? '날짜 형식 오류' : null),
  sundays: (x) => (!DATE.test(x.date || '') ? '날짜 형식 오류' : null),
  minutes: (x) => (x.date && !DATE.test(x.date) ? '날짜 형식 오류' : null),
  courses: () => null,
  config: (x) => (x.key ? null : 'key 없음'),
  library: (x) => (['찬송', '암송'].includes(x.kind) ? null : '종류(찬송·암송) 없음'),
};

export function makeBackup(rows, now = new Date()) {
  const data = {};
  const counts = {};
  for (const c of BACKUP_COLS) {
    data[c] = (rows[c] || []).map((x) => ({ ...x }));
    counts[c] = data[c].length;
  }
  return { app: 'deaf-mission', schemaVersion: SCHEMA_VERSION, exportedAt: now.toISOString(), counts, data };
}

/** 파일 내용 → { version, data:{col:[...]}, errors:[문장] }. 예전(v1: 컬렉션이 맨 위) 형식도 읽음 */
export function readBackup(json) {
  const errors = [];
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { version: 0, data: {}, errors: ['백업 파일 형식이 아닙니다'] };
  if (json.app && json.app !== 'deaf-mission') errors.push('이 앱의 백업 파일이 아닙니다');
  let version = 1;
  let src = json;
  if (json.schemaVersion != null) {
    version = Number(json.schemaVersion);
    if (version > SCHEMA_VERSION) errors.push(`더 새 버전(v${version})의 백업입니다. 앱을 업데이트한 뒤 가져오세요`);
    src = json.data || {};
  }
  const data = {};
  for (const c of BACKUP_COLS) if (src[c] != null) {
    if (!Array.isArray(src[c])) errors.push(`${c}: 목록 형식이 아닙니다`);
    else data[c] = src[c];
  }
  const ignored = EXCLUDED.filter((c) => src[c] != null);
  if (json.counts) for (const c of Object.keys(json.counts)) {
    if (data[c] && data[c].length !== json.counts[c]) errors.push(`${c}: 항목 수가 맞지 않습니다 (기록 ${json.counts[c]}, 실제 ${data[c].length}) — 파일이 손상되었을 수 있습니다`);
  }
  if (!Object.keys(data).length && !errors.length) errors.push('가져올 데이터가 없습니다');
  return { version, data, errors, ignored };
}

/** 키 순서와 무관하게 같은지 */
export function same(a, b) {
  const norm = (v) => (Array.isArray(v) ? v.map(norm) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])])) : v);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const okId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 700 && !id.includes('/') && id !== '.' && id !== '..' && !/^__.*__$/.test(id);

/**
 * 미리보기: 현재 데이터(current)와 비교해 컬렉션별 추가/같음/충돌/오류 분류. 아무것도 쓰지 않음.
 * 반환 { plan:[{col,id,item,kind:'add'|'conflict'}], summary:{col:{add,same,conflict,error}}, problems:[문장], warnings:[문장] }
 */
export function previewImport(data, current) {
  const plan = [];
  const summary = {};
  const problems = [];
  const warnings = [];
  const memberIds = new Set([...(current.members || []), ...(data.members || [])].map((m) => m?.id).filter(Boolean));
  for (const c of ORDER) {
    if (!data[c]) continue;
    const s = (summary[c] = { add: 0, same: 0, conflict: 0, error: 0 });
    const cur = new Map((current[c] || []).map((x) => [x.id, x]));
    const seen = new Set();
    data[c].forEach((item, i) => {
      const where = `${c} ${i + 1}번째`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) { s.error++; problems.push(`${where}: 항목 형식 오류`); return; }
      const id = item.id == null ? '' : String(item.id);
      if (!okId(id)) { s.error++; problems.push(`${where}: 문서 ID가 없거나 쓸 수 없는 ID`); return; }
      if (seen.has(id)) { s.error++; problems.push(`${where}: 파일 안에 같은 ID가 두 번 있음`); return; }
      seen.add(id);
      const bad = REQUIRED[c]?.(item);
      if (bad) { s.error++; problems.push(`${where}: ${bad}`); return; }
      if (c === 'attendance') {
        const miss = (item.present || []).filter((m) => !memberIds.has(m)).length;
        if (miss) warnings.push(`출석 ${item.date}: 명단에 없는 성도 ${miss}명 (기록은 그대로 보존)`);
      }
      if (c === 'visits' && item.memberId && !memberIds.has(item.memberId)) warnings.push(`심방 ${item.date}: 명단에 없는 성도`);
      const old = cur.get(id);
      if (!old) { s.add++; plan.push({ col: c, id, item, kind: 'add' }); }
      else if (same({ ...old, id }, { ...item, id })) s.same++;
      else { s.conflict++; plan.push({ col: c, id, item, kind: 'conflict' }); }
    });
  }
  return { plan, summary, problems, warnings };
}

/** 실제로 쓸 목록: 충돌은 기본 건너뜀 */
export const writesFor = (preview, { overwrite = false } = {}) =>
  preview.plan.filter((p) => p.kind === 'add' || (overwrite && p.kind === 'conflict'));
