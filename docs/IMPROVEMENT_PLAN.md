# 농인선교부 관리 앱 개선 계획 (feature/deaf-mission-hardening)

기준: CLAUDE.md (2026-12-20). 이 문서는 개발 브랜치의 계획·진행 기록이다. 운영 적용(규칙 배포·데이터 이행·main 병합)은 관리자 승인 후에만 한다.

## 0. 현재 코드 진단 (2026-12-20, main 6012186 기준 재확인)

| 진단 | 현재 코드 확인 결과 |
|---|---|
| 규칙 과도 권한 | `firestore.rules`가 `match /{document=**}`로 허용 목록 등록자 전원에게 모든 컬렉션 읽기·쓰기 허용 (allowed·pushSubs·notifyState 포함). **확인됨** |
| 일괄 구독 | `app.js boot()`가 COLS 9개 + allowed 전부 구독. 구독 실패 콜백 없음. **확인됨** |
| 출석 동시 저장 | `attSave`: 메모리 캐시에서 날짜+예배 검색 → 없으면 `add`(랜덤 ID), 있으면 `present` 배열 전체 `update`. 동시 최초 저장 시 중복, 동시 편집 시 덮어쓰기. **확인됨** |
| 백업/가져오기 | `exportData` 전체 컬렉션 그대로 / `importData` ID 같으면 무조건 `set` 덮어쓰기, 검증·미리보기 없음. **확인됨** |
| 알림 상태 | `notify.mjs`: 발송 실패와 무관하게 `notifyState` 전진, 로그에 이메일 출력, 공지 본문을 잠금화면에 전송. **확인됨** |
| SW 캐시 | 응답 상태 확인 없이 모든 동일 출처 GET 캐시 (오류 응답 포함). 이전 캐시 정리 없음. **확인됨** |
| 이름 기반 연결 | 역할표 `roles.person`, 수송 운전자, 회의록 참석자·할 일 담당자가 이름 문자열. **확인됨** |
| 로그인 화면 | 넓은 화면에서 `body.bare`에도 사이드바 여백(210px)이 남아 가운데가 아님. **확인됨 → 5단계에서 수정** |

## 1. 단계별 범위

| 단계 | 범위 | 파일 | 상태 |
|---|---|---|---|
| 0 | 진단·계획·회귀 기준 | docs/, tests/ | 완료 |
| 1 보안 | 역할 모델, 규칙, 권한별 구독·화면 접근, 계정·역할 관리 화면, 마지막 관리자 보호 | firestore.rules, js/permissions.js, js/store.js, js/app.js, tests/rules | 완료(테스트 환경) |
| 2 데이터 | 출석 고유 키·트랜잭션·변경분 병합·충돌 안내·저장 상태, 중복 보고서, 백업 v2·가져오기 미리보기·안전 병합, 변경 이력(audit), 성도 논리 삭제(휴지통) | js/attendance.js, js/backup.js, js/app.js, js/store.js | 완료(테스트 환경) |
| 3 업무 | 홈 주일 대시보드, 나의 할 일, 미배정·충돌 표시, memberId 연결(호환 유지) | js/app.js | 완료(테스트 환경) |
| 4 안정성 | SW 캐시 정책·업데이트 안내, 알림 중복 방지 키·실패 구분·익명 로그·민감 본문 제외·비활성 계정 중지 | sw.js, tools/notify.mjs | 완료(테스트 환경) |
| 5 UI/QA | 로그인 중앙 정렬, 글자·터치 영역, 키보드 이동·포커스, 큰 글씨 모드, 사진 일괄 등록 검사, A4 인쇄, 해상도별 점검 | css/style.css, js/app.js, js/files.js, tests/e2e/audit.mjs, tests/e2e/print.mjs | 완료(테스트 환경) |

## 2. 권한 모델 (제안 — 운영 적용 전 관리자 확인 필요)

`allowed/{소문자 이메일}` 문서를 유지하고 필드를 추가한다.

```
allowed/{email}: { name, roles: ['admin'|'ops'|'attendance'|'transport'|'care'|'viewer'], enabled: true,
                   addedBy, addedAt, updatedBy, updatedAt }
```

- `roles` 필드가 없는 기존 문서 = `['viewer']`(일반 열람)로 취급. **자동 승격 없음.**
- `enabled: false` = 모든 접근 차단. 필드가 없으면 활성.

| 컬렉션 | 읽기 | 쓰기 |
|---|---|---|
| allowed | 본인 문서만 / 관리자는 전체 | 관리자만. 관리자는 자기 문서의 admin 역할 제거·비활성·삭제 불가(→ 마지막 관리자 보호) |
| members | 활성 사용자 전체 (※ 민감 필드 분리는 2-b 이행안) | admin, ops |
| attendance | admin, ops, attendance, care | admin, ops, attendance (삭제는 admin, ops) |
| visits (심방·기도제목) | admin, care | admin, care |
| events, sundays, roles, courses, config, minutes | 활성 사용자 전체 | admin, ops |
| sundays의 수송 필드(transport, transportTimes, transportNote), config/transport | — | + transport |
| minutes의 할 일 완료(todos, updatedAt만) | — | 활성 사용자 전체 |
| pushSubs | 본인(email 일치) 문서만 | 본인 기기 등록·수정·해지만 |
| notifyState | 거부 | 거부 (서버 서비스 계정만) |
| audit (변경 이력) | admin | 활성 사용자 생성만(본인·서버시간 강제), 수정·삭제 불가 |
| 그 밖의 경로 | 거부 | 거부 |

한계(정직하게 기록): 규칙은 문서 단위 — `members` 문서의 연락처·가족·메모·사진은 읽기 권한이 있는 모든 활성 사용자에게 보인다. 분리안(2-b): `members/{id}`(이름·구역·회·상태·사진 여부) + `memberPrivate/{id}`(연락처·가족·주소·메모·생년월일, admin·ops·care 읽기). 이행 도구는 dry-run 기본, 운영 실행은 승인 후.

### 최초 관리자 등록 절차 (운영, 승인 후)
1. Firebase 콘솔 → Firestore → `allowed/{관리자 이메일}` 문서에 `roles: ["admin"]` 추가(사람이 직접).
2. 새 앱 버전 배포(구 규칙에서도 동작 — 역할 화면에서 나머지 계정 역할 지정).
3. 모든 계정 역할 지정 확인 후 새 규칙 배포(`firebase deploy --only firestore:rules`).
4. 롤백: 이전 `firestore.rules`(git 기록)를 다시 배포.

## 3. 출석 (2단계)
- serviceKey: 주일 말씀=`sun`, 오후 교제=`aft`, 수요말씀=`wed`, 봉사자 교제=`vol`, 수어교육=`edu`, 기타=`etc` (예전 이름 `주일예배`→sun, `오후예배`→aft, `금요기도회`→`fri`).
- 새 기록 문서 ID: `${YYYY-MM-DD}_${serviceKey}` (트랜잭션으로 생성 → 중복 불가). 예전 랜덤 ID 기록이 있으면 그 문서를 계속 사용(이동·합치기 없음).
- 저장: 트랜잭션에서 최신 문서를 읽고 **내가 바꾼 성도만**(추가/해제) 반영. 방문자 수·메모는 내가 연 뒤 다른 사람이 바꿨다면 충돌 안내 후 선택.
- 중복 보고서: 같은 날짜+serviceKey 문서가 2개 이상이면 관리자 화면에 목록만 표시(자동 삭제·합치기 없음).

## 4. 백업/가져오기 (2단계)
- 내보내기 v2: `{ app, schemaVersion: 2, exportedAt, counts, data: {컬렉션: [...]}}`, 관리자만, 민감정보 경고, allowed·pushSubs·notifyState·audit 제외. 컬렉션 선택 가능.
- 가져오기: v1(기존)·v2 모두 읽기 → 검증(형식·ID·필수 필드·참조) → 미리보기(추가/변경/같음/충돌/오류 수) → 기본 "추가만(충돌 건너뛰기)", 선택 시 "변경도 반영" → 배치 처리·실제 성공 건수 보고.

## 5. 회귀 기준
- `npm test` — 순수 로직(권한 표, 출석 키·병합, 백업 검증) Node 테스트
- `npm run test:rules` — Firestore Emulator 규칙 테스트 (데모 프로젝트 `demo-deaf-mission`, 운영 미접속)
- `npm run test:e2e` — Playwright, 체험 모드 + 합성 데이터(예시 데이터)만 사용
- `npm run test:screens` — 화면 점검(360×800, 390×844, 768×1024, 1024×768, 1440×900 × 14화면: 가로 넘침, 터치 영역 — 휴대전화·태블릿 44px·PC 24px, 14px 미만 글씨)과 A4 인쇄 점검(역할표·구역편성·주일 순서·수송·연간 일정·회의록: 조작 버튼 없음, 가로 잘림 없음)

## 6. 5단계 화면 기준과 예외
- 본문 17px(큰 글씨 모드 19.5px, 기기별 설정). 보조 글씨는 14px 이상으로 맞춤.
- **예외**: 월간 달력 칸 안의 일정 이름·`+n`·회의록 점(10~13px)은 칸 폭 때문에 작게 둠. 날짜를 누르면 아래 목록에 같은 내용이 본문 크기로 나옴.
- 출석·완료·상태는 색과 함께 ✓, 글자(예: '미정', '완료'), `aria-pressed`로 구분.
- 버튼이 아닌 누르는 칸(카드·목록 행)은 Tab으로 이동하고 Enter/스페이스로 누름. 창을 닫으면 연 자리로 포커스가 돌아감.
- 보존 목록(CLAUDE.md §2)의 화면별 스모크: 홈/성도/구역편성/심방/출석/통계/일정(월·연)/수어교육/주일/역할표/수송/회의록/알림/설정/사진 넣기
