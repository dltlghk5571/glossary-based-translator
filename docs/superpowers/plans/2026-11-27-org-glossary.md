# 기구별 단어장 개편 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 단어장 하나를 공통·기구별(34)·참고 단어장으로 나누고, 5단계 우선순위로 합쳐 번역에 적용한다. 권한을 4단계로 나누고, 검수·Type 관리·피드백을 소통국제화위원회 요구대로 바꾼다.

**Architecture:** 단어장 소유자를 `Organization` 표 하나로 표현한다(`kind`: `common` / `reference` / `org`). 모든 용어는 `organizationId`를 갖고, 국문 중복은 "기구 + 국문" 단위로 막는다. 권한 판정(`lib/permissions.ts`)과 상태 전이(`lib/glossary-rules.ts`)는 DB 없는 순수 모듈로 두고 `node --test`로 검증한다. 우선순위 병합은 Python 함수 하나(`glossary_manager.resolve_glossary`)에서만 하고, 매칭·검수 로직은 그 결과를 그대로 쓴다. 기존 제안함(`GlossarySuggestion`)은 없애고, 단어장의 pending 상태로 대체한다.

**Tech Stack:** Next.js 15 App Router + Prisma 7 (Postgres), exceljs, `node --test` (`lib/*.test.ts`), `next dev` 기반 통합 테스트, Python `unittest` + psycopg.

**Spec:** `docs/superpowers/specs/2026-11-27-org-glossary-decisions.md`

## Global Constraints

- 권한 문자열: `admin`, `reviewer`(전체 reviewer, 기존 `editor` 대체), `org_reviewer`, `org_user`(기존 `user` 대체). `User.role` 기본값은 `org_user`.
- `Organization.kind`: `common`(code `common`, 이름 `공통 단어장`), `reference`(code `reference`, 이름 `참고 단어장`), `org`(code `org01`~`org34`, 회의록 기구리스트 순서).
- 용어 상태는 `approved`, `pending`, `rejected` 세 가지뿐이다. 기존 `deprecated`는 마이그레이션에서 `rejected`로 바꾼다.
- 우선순위: 1=공통, 2=기구 필수 approved, 3=기구 비필수 approved, 4=기구 pending, 5=참고(approved 또는 pending). `rejected`는 어디서든 제외한다. 모든 순위를 자리표시자로 강제 적용한다.
- 공통 단어장 용어는 항상 `essential=true`다. 필수 여부는 `admin`/`reviewer`만 바꾼다.
- 참고 단어장은 누구도 추가·수정·삭제·업로드할 수 없다(읽기 전용).
- Type 값 ↔ 라벨 9개: General=일반, Organization=기구, Regulation=규정, Role/Position=직책, Election=선거, Finance=재정, Meeting/Procedure=회의·절차, Academic=학사, Internal=내부·기타. Type이 `Internal`이면 `description`이 반드시 비어 있지 않아야 한다.
- 검수 상태(`status`, `approvedSnapshot`)는 `admin`/`reviewer` 응답에만 포함한다. 다른 권한의 API 응답에서는 필드 자체를 뺀다.
- 화면 문구는 한국어로 쓴다.
- `node --test`로 직접 불러오는 모듈(`lib/permissions.ts`, `lib/glossary-rules.ts`, `lib/glossary-import.ts`, `lib/glossary-excel.ts`)은 다른 `lib/` 파일을 런타임 import하지 않는다(`import type`만 허용). 테스트는 `.ts` 확장자를 붙여 import한다.
- 라우트 파일은 기존처럼 `export const runtime = "nodejs"`와 `export const dynamic = "force-dynamic"`으로 시작한다.
- Prisma Json 필드를 비울 때는 `null`이 아니라 `Prisma.DbNull`을 쓴다. 순수 모듈은 `null`을 돌려주고 라우트에서 바꾼다.
- Task 1에서 스키마가 바뀌므로, 아직 손대지 않은 라우트와 화면은 Task 9 전까지 타입 검사가 깨져 있다. Task 2~8의 빌드 확인은 `npx tsc --noEmit 2>&1 | grep -E "<그 Task가 고친 파일 경로>"`의 출력이 비어 있는지로 한다. `npm run build` 전체 통과는 Task 9부터다. `next dev`는 타입 검사를 하지 않으므로 통합 테스트는 그 사이에도 돌릴 수 있다.

## Review Focus

1. **우선순위가 낮은 용어의 다른 표기(alias)가 높은 순위 용어의 국문과 같은 경우.** 높은 순위 용어가 매칭돼야 한다. 테스트: Task 4.
2. **기구 reviewer가 approved 용어를 두 번 고친 뒤 반려되는 경우.** 두 번째 수정본이 아니라 처음 승인된 표기로 돌아가야 한다. 테스트: Task 3.
3. **소속 기구가 없는 계정(admin, reviewer, 마이그레이션 전부터 있던 계정)으로 번역하는 경우.** 공통·참고 단어장만으로 정상 번역돼야 한다. 번역 중 단어장 등록은 `no_organization` 400으로 막혀야 한다. 테스트: Task 4, Task 8.
4. **엑셀 분류 칸이 비었거나, 앞뒤에 공백이 있거나, 영문 값이거나, 목록에 없는 값인 경우.** 빈 칸은 `missing_type` 문제 행이 되고, 공백은 무시하고, 영문 값은 인정하고, 목록에 없는 값은 `Internal`로 바뀌면서 원래 값이 보존돼야 한다. 테스트: Task 7.
5. **반려된 용어가 다음 번역에서 다시 감지되는 경우.** 사용자에게 다시 묻지 않고, 번역에도 적용하지 않아야 한다. 테스트: Task 4.

---

### Task 1: DB 스키마와 데이터 이전

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/<timestamp>_org_glossary/migration.sql` (`--create-only`로 생성한 뒤 데이터 이전 SQL 추가)

**Interfaces:**
- Produces:
  - `Organization { id Int @id, code String @unique, name String @unique, kind String, users User[], terms Glossary[] }`
  - `Glossary`에 `organizationId Int`(필수, FK), `essential Boolean @default(false)`, `approvedSnapshot Json?` 추가. `korean @unique`는 지우고 `@@unique([organizationId, korean])`와 `@@index([organizationId])`를 둔다.
  - `User`에 `organizationId Int?`(FK, `onDelete: SetNull`) 추가, `role @default("org_user")`.
  - `GlossaryType { value String @id, label String @unique, sortOrder Int }`
  - `Feedback { id Int @id, userId Int, user User (onDelete: Cascade), message String, createdAt DateTime @default(now()) }`
  - `GlossarySuggestion` 모델 삭제(`User.glossarySuggestions`도 삭제).

- [ ] **Step 1: 스키마를 고치고 마이그레이션 SQL만 생성한다**

Run: `npx prisma migrate dev --create-only --name org_glossary`
Expected: `prisma/migrations/<timestamp>_org_glossary/migration.sql` 생성, DB는 아직 변경 없음.

- [ ] **Step 2: 생성된 SQL을 다음 순서로 고친다**

Prisma가 만든 문장 사이에 데이터 이전 문장을 끼워, 아래 순서가 되게 한다.
1. 맨 앞 가드: `GlossarySuggestion`에 `status='pending'` 행이 있으면 `RAISE EXCEPTION '제안함에 pending 제안이 남아 있습니다. 먼저 처리하세요.'`
2. `Organization` 생성. 그리고 `('common','공통 단어장','common')`, `('reference','참고 단어장','reference')`와 `org01`~`org34`를 insert한다(spec 회의록 기구리스트 순서: 중앙집행위원회=org01 … AI컴퓨팅학과=org34).
3. `Glossary`에 컬럼을 nullable로 추가하고, `UPDATE "Glossary" SET "organizationId" = (SELECT id FROM "Organization" WHERE code='reference')`를 실행한 다음 `SET NOT NULL`을 건다. `UPDATE "Glossary" SET status='rejected' WHERE status NOT IN ('approved','pending')`.
4. `korean` unique index 삭제, `(organizationId, korean)` unique index 생성, FK 추가.
5. `User.organizationId` 추가. `UPDATE "User" SET role='reviewer' WHERE role='editor'`와 `UPDATE "User" SET role='org_user' WHERE role='user'`를 실행한다.
6. `GlossaryType` 생성 후 Global Constraints의 9개를 `sortOrder` 1~9로 insert한다.
7. `Feedback` 생성.
8. `GlossarySuggestion` 삭제.

- [ ] **Step 3: 테스트 DB에 적용해 검증한다**

Run: `DATABASE_URL_UNPOOLED=$TEST_DATABASE_URL npx prisma migrate deploy && npx prisma generate`
그다음 `psql $TEST_DATABASE_URL -c 'SELECT kind, count(*) FROM "Organization" GROUP BY kind'`
Expected: `common 1`, `reference 1`, `org 34`. `SELECT count(*) FROM "Glossary" WHERE "organizationId" IS NULL` → 0. `SELECT count(*) FROM "GlossaryType"` → 9.

- [ ] **Step 4: Commit**

```bash
git add prisma/schema.prisma prisma/migrations
git commit -m "feat: organization-scoped glossary schema and data migration"
```

---

### Task 2: 권한 판정 모듈과 세션 사용자

**Files:**
- Create: `lib/permissions.ts`, `lib/permissions.test.ts`
- Modify: `lib/auth.ts` (`SessionUser`에 `organizationId` 추가, `getSessionUser`의 select에 `organizationId` 추가, `canEditGlossary` 삭제)
- Delete: `lib/glossary.ts`, `lib/glossary.test.ts`, `app/api/glossary/approve/route.ts`, `app/api/glossary/suggestions/route.ts`, `app/api/glossary/suggestions/[id]/route.ts`, `components/SuggestionBox.tsx`
- Modify: `app/(protected)/glossary/page.tsx` (`canEditGlossary` 대신 `actor` 전달. 화면 쪽 변경은 Task 9)

**Interfaces:**
- Produces (`lib/permissions.ts`):
  - `type Role = "admin" | "reviewer" | "org_reviewer" | "org_user"`
  - `type Actor = { role: string; organizationId: number | null }`
  - `type BookKind = "common" | "reference" | "org"`
  - `type TermScope = { organizationId: number; bookKind: BookKind; essential: boolean }`
  - `isReviewer(a: Actor | null): boolean` — admin, reviewer
  - `canCreateIn(a: Actor | null, book: { id: number; kind: BookKind }): boolean`
  - `canWriteTerm(a: Actor | null, t: TermScope): boolean` — 수정·삭제 공통
  - `canSetEssential(a: Actor | null): boolean` — `isReviewer`와 같음
  - `canUpload(a: Actor | null): boolean` — admin, reviewer, org_reviewer
  - `canAddFromTranslation(a: Actor | null): boolean` — `organizationId`가 있는 org_user, org_reviewer
  - `visibleBookFilter(a: Actor): { all: true } | { organizationIds: "own"; kinds: BookKind[] }` — reviewer는 전체, 나머지는 공통·참고·자기 기구
  - `ROLES: readonly Role[]`
- Produces (`lib/auth.ts`): `SessionUser = { id: number; username: string; role: string; organizationId: number | null }`

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`lib/permissions.test.ts`)

```ts
const own = { organizationId: 5, bookKind: "org", essential: false } as const;
test("org_reviewer writes own non-essential org term only", () => {
  const a = { role: "org_reviewer", organizationId: 5 };
  assert.equal(canWriteTerm(a, own), true);
  assert.equal(canWriteTerm(a, { ...own, essential: true }), false);
  assert.equal(canWriteTerm(a, { ...own, organizationId: 6 }), false);
  assert.equal(canWriteTerm(a, { organizationId: 1, bookKind: "common", essential: true }), false);
});
test("nobody writes reference terms, reviewer writes common and any org", () => {
  const ref = { organizationId: 2, bookKind: "reference", essential: false } as const;
  for (const role of ROLES) assert.equal(canWriteTerm({ role, organizationId: null }, ref), false);
  const r = { role: "reviewer", organizationId: null };
  assert.equal(canWriteTerm(r, { organizationId: 1, bookKind: "common", essential: true }), true);
  assert.equal(canWriteTerm(r, { ...own, essential: true }), true);
});
test("org_user cannot write, create or upload", () => {
  const a = { role: "org_user", organizationId: 5 };
  assert.equal(canWriteTerm(a, own), false);
  assert.equal(canCreateIn(a, { id: 5, kind: "org" }), false);
  assert.equal(canUpload(a), false);
  assert.equal(canAddFromTranslation(a), true);
});
test("canCreateIn: org_reviewer only own org book; reviewer common/org but not reference", () => {
  assert.equal(canCreateIn({ role: "org_reviewer", organizationId: 5 }, { id: 5, kind: "org" }), true);
  assert.equal(canCreateIn({ role: "org_reviewer", organizationId: 5 }, { id: 6, kind: "org" }), false);
  assert.equal(canCreateIn({ role: "reviewer", organizationId: null }, { id: 1, kind: "common" }), true);
  assert.equal(canCreateIn({ role: "admin", organizationId: null }, { id: 2, kind: "reference" }), false);
});
test("no organization means no add-from-translation", () => {
  assert.equal(canAddFromTranslation({ role: "org_user", organizationId: null }), false);
  assert.equal(canAddFromTranslation({ role: "reviewer", organizationId: null }), false);
});
test("unknown role and null actor get nothing", () => {
  assert.equal(isReviewer(null), false);
  assert.equal(canUpload({ role: "editor", organizationId: null }), false);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npm run test`
Expected: FAIL (`lib/permissions.ts` 없음)

- [ ] **Step 3: `lib/permissions.ts`를 구현하고 `lib/auth.ts`를 고친 뒤, 삭제 대상 파일을 지운다**

`canEditGlossary`를 import하던 곳(`import/preview`, `import/apply`, `[id]`, `glossary/page.tsx`)은 `isReviewer`로 바꾸기만 한다. `GlossaryClient.tsx`에서 `SuggestionBox` 사용을 지우고, `lib/api.ts`에서 제안함·approve 호출 함수를 지운다. 실제 동작 변경은 Task 6~9에서 한다.

- [ ] **Step 4: 통과를 확인한다**

Run: `npm run test && npx tsc --noEmit 2>&1 | grep -E "lib/(permissions|auth)\.ts"`
Expected: 테스트 모두 PASS, grep 출력 없음

- [ ] **Step 5: Commit**

```bash
git add -A lib app components
git commit -m "feat: role/organization permission rules; drop suggestion box"
```

---

### Task 3: 용어 상태 전이와 입력 검증

**Files:**
- Create: `lib/glossary-rules.ts`, `lib/glossary-rules.test.ts`

**Interfaces:**
- Consumes: `Actor`, `isReviewer` 타입·의미 (Task 2). 단, 런타임 import 금지 규칙 때문에 역할 판정은 이 파일 안에서 `role === "admin" || role === "reviewer"`로 직접 한다.
- Produces:
  - `type Status = "approved" | "pending" | "rejected"`
  - `type Snapshot = { english: string; type: string; aliases: string; usageNote: string; description: string | null }`
  - `type TermState = Snapshot & { status: Status; essential: boolean; approvedSnapshot: Snapshot | null }`
  - `type EditPatch = Partial<Snapshot>`
  - `newTermStatus(actorRole: string): Status` — reviewer/admin → `approved`, 그 외 → `pending`
  - `applyEdit(current: TermState, patch: EditPatch, actorRole: string): Partial<TermState>`
    - reviewer/admin: 고친 필드만 돌려주고 상태와 스냅샷은 그대로 둔다.
    - 그 외: `current.status === "approved"`이면 `approvedSnapshot`에 현재 값(Snapshot 다섯 필드)을 담고 `status: "pending"`. 이미 pending이나 rejected면 `status: "pending"`만 돌려주고 스냅샷은 건드리지 않는다.
  - `applyReview(current: TermState, action: "approve" | "reject"): Partial<TermState>`
    - approve → `{ status: "approved", approvedSnapshot: null }`
    - reject + 스냅샷 있음 → `{ ...snapshot, status: "approved", approvedSnapshot: null }`
    - reject + 스냅샷 없음 → `{ status: "rejected" }`
  - `validateTermInput(input: { type: string; description?: string | null }, typeValues: string[]): "unknown_type" | "missing_description" | null`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
const approved: TermState = { english: "Student Council", type: "Organization", aliases: "", usageNote: "", description: null,
  status: "approved", essential: false, approvedSnapshot: null };
test("org edit of approved term snapshots it and goes pending", () => {
  const out = applyEdit(approved, { english: "Student Union" }, "org_reviewer");
  assert.equal(out.status, "pending");
  assert.deepEqual(out.approvedSnapshot, { english: "Student Council", type: "Organization", aliases: "", usageNote: "", description: null });
  assert.equal(out.english, "Student Union");
});
test("second org edit keeps the first snapshot; reject restores the originally approved text", () => {
  const first = { ...approved, ...applyEdit(approved, { english: "A" }, "org_reviewer") } as TermState;
  const second = { ...first, ...applyEdit(first, { english: "B" }, "org_reviewer") } as TermState;
  assert.equal(second.approvedSnapshot!.english, "Student Council");
  const rejected = applyReview(second, "reject");
  assert.equal(rejected.english, "Student Council");
  assert.equal(rejected.status, "approved");
  assert.equal(rejected.approvedSnapshot, null);
});
test("reject of a never-approved term marks it rejected", () => {
  assert.deepEqual(applyReview({ ...approved, status: "pending" }, "reject"), { status: "rejected" });
});
test("approve clears the snapshot", () => {
  const out = applyReview({ ...approved, status: "pending", approvedSnapshot: { ...approved } as Snapshot }, "approve");
  assert.deepEqual(out, { status: "approved", approvedSnapshot: null });
});
test("reviewer edit keeps status", () => {
  assert.equal(applyEdit(approved, { english: "X" }, "reviewer").status, undefined);
});
test("org edit of a rejected term brings it back to pending", () => {
  assert.equal(applyEdit({ ...approved, status: "rejected" }, { english: "X" }, "org_reviewer").status, "pending");
});
test("validateTermInput", () => {
  const types = ["General", "Internal"];
  assert.equal(validateTermInput({ type: "Nope" }, types), "unknown_type");
  assert.equal(validateTermInput({ type: "Internal", description: "  " }, types), "missing_description");
  assert.equal(validateTermInput({ type: "Internal", description: "학생회 내부 행사" }, types), null);
  assert.equal(validateTermInput({ type: "General" }, types), null);
});
```

- [ ] **Step 2: 실패를 확인한다** — Run: `npm run test` → FAIL (모듈 없음)
- [ ] **Step 3: `lib/glossary-rules.ts`를 구현한다**
- [ ] **Step 4: 통과를 확인한다** — Run: `npm run test` → PASS
- [ ] **Step 5: Commit**

```bash
git add lib/glossary-rules.ts lib/glossary-rules.test.ts
git commit -m "feat: glossary term status transitions with approved snapshot"
```

---

### Task 4: Python 번역 파이프라인 — 사용자별 단어장과 우선순위

**Files:**
- Modify: `db_glossary.py`, `glossary_manager.py`, `web_pipeline.py`, `audit.py`(호출부만 확인)
- Create: `test_glossary_priority.py`
- Modify: `test_web_pipeline.py` (`fetch_pending_suggestion_koreans` patch와 `PendingSuggestionFetchTests` 삭제, `fetch_glossary_rows` 호출 인자 반영)

**Interfaces:**
- Consumes: Task 1 스키마(`Glossary.organizationId`, `essential`, `Organization.kind`)
- Produces:
  - `db_glossary.fetch_glossary_rows(user_id=None) -> list[dict]` — 기존 키에 `essential`(bool)과 `book_kind`(str)를 더한다. 조건은 `o.kind IN ('common','reference') OR g."organizationId" = (SELECT "organizationId" FROM "User" WHERE id = %s)`. `user_id=None`이면 공통·참고만 돌려준다. rejected 행도 돌려준다(미등록 감지용).
  - `db_glossary.fetch_pending_suggestion_koreans` 삭제
  - `glossary_manager.term_rank(row) -> int | None` — Global Constraints의 1~5, rejected는 `None`
  - `glossary_manager.resolve_glossary(rows) -> list[dict]` — rank가 `None`인 행을 빼고 `(rank, ko_term)` 순으로 정렬한 뒤, 같은 `ko_term`은 첫 행만 남긴다.
  - `glossary_manager.match_terms`: 상태 필터를 `status != "approved"`에서 `status in ("rejected", "deprecated")` 제외로 바꾼다(CSV CLI 호환). 별칭 표는 지금처럼 먼저 나온 행이 이기므로, 넘겨받는 행 순서가 곧 우선순위가 된다.
  - `web_pipeline._detect_missing_terms(candidate_terms, glossary)` — `pending_koreans` 인자 삭제
  - `analyze_text`/`translate_text`: `all_rows = fetch_glossary_rows(user_id)`, `active = gm.resolve_glossary(all_rows)`. 매칭·자리표시자·audit에는 `active`를, 미등록 감지에는 `all_rows`를 쓴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`test_glossary_priority.py`)

행 생성 헬퍼 `row(ko, en, kind, status="approved", essential=False, aliases="")`를 둔다.
```python
def test_rank_table(self):
    self.assertEqual(gm.term_rank(row("a","A","common", essential=True)), 1)
    self.assertEqual(gm.term_rank(row("a","A","org", essential=True)), 2)
    self.assertEqual(gm.term_rank(row("a","A","org")), 3)
    self.assertEqual(gm.term_rank(row("a","A","org", status="pending")), 4)
    self.assertEqual(gm.term_rank(row("a","A","reference", status="pending")), 5)
    self.assertIsNone(gm.term_rank(row("a","A","org", status="rejected")))

def test_same_korean_keeps_highest_rank(self):
    out = gm.resolve_glossary([row("회장","Chair","reference"), row("회장","President","common", essential=True),
                               row("회장","Head","org", status="pending")])
    self.assertEqual([(r["ko_term"], r["en_term"]) for r in out], [("회장", "President")])

def test_alias_of_lower_rank_does_not_beat_higher_rank_korean(self):
    rows = gm.resolve_glossary([row("총학","Student Council (ref)","reference"),
                                row("총학생회","Undergraduate Student Council","common", essential=True, aliases="총학")])
    m = gm.match_terms("총학 공지", rows)
    self.assertEqual(m[0]["en_term"], "Undergraduate Student Council")

def test_pending_org_term_is_matched(self):
    m = gm.match_terms("신조어 등장", gm.resolve_glossary([row("신조어","New Term","org", status="pending")]))
    self.assertEqual(m[0]["en_term"], "New Term")
```
`test_web_pipeline.py`에 추가:
```python
def test_rejected_term_is_neither_missing_nor_matched(self):  # analyze_text
    # fetch_glossary_rows -> [row("신조어","X","org", status="rejected")], 추출 결과에 신조어 포함
    # 기대: result["missing_terms"] == [] 이고 result["matched_terms"] == []
def test_user_id_is_passed_to_fetch(self):  # translate_text(user_id=7) -> mock_fetch.assert_called_once_with(7)
```

- [ ] **Step 2: 실패를 확인한다**

Run: `python -m unittest test_glossary_priority test_web_pipeline -v`
Expected: FAIL (`term_rank` 없음 등)

- [ ] **Step 3: `db_glossary.py`, `glossary_manager.py`, `web_pipeline.py`를 위 Interfaces대로 구현한다**

`db_glossary`의 SELECT에 `g.essential`과 `o.kind AS book_kind`를 추가하고 `JOIN "Organization" o ON o.id = g."organizationId"`를 건다.

- [ ] **Step 4: 통과를 확인한다**

Run: `python -m unittest test_translation_system test_evaluation test_web_pipeline test_api_handlers test_db_users test_glossary_priority -v`
Expected: 모두 PASS

- [ ] **Step 5: Commit**

```bash
git add db_glossary.py glossary_manager.py web_pipeline.py test_glossary_priority.py test_web_pipeline.py
git commit -m "feat: per-user glossary with 5-level priority resolution"
```

---

### Task 5: Python — Type 목록을 DB에서 읽기

**Files:**
- Modify: `prompts.py`, `term_extractor.py`, `db_glossary.py`, `web_pipeline.py`
- Test: `test_translation_system.py`(프롬프트 테스트 추가)

**Interfaces:**
- Produces:
  - `prompts.DEFAULT_TYPE_VALUES: list[str]` — Global Constraints의 9개 값(Internal 포함), CLI·테스트 기본값
  - `prompts.build_term_extraction_prompt(text, rule_candidates, type_values=DEFAULT_TYPE_VALUES)` — 프롬프트의 고정 `"type": "Organization" | …` 줄을 `{type_options}` 자리로 바꾸고 `" | ".join(f'"{v}"' for v in type_values)`를 넣는다.
  - `term_extractor.extract_candidate_terms(text, generate_fn, type_values=None)` / `llm_refine_terms(..., type_values=None)` — 응답의 type이 목록에 없으면 `"General"`로 둔다.
  - `db_glossary.fetch_type_values() -> list[str]` — `SELECT value FROM "GlossaryType" ORDER BY "sortOrder"`
  - `web_pipeline.analyze_text`가 `type_values=db_glossary.fetch_type_values()`를 넘긴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```python
def test_extraction_prompt_lists_given_types(self):
    p = prompts.build_term_extraction_prompt("본문", ["총학"], ["General", "Internal", "Event"])
    self.assertIn('"Event"', p); self.assertIn('"Internal"', p); self.assertNotIn('"Finance"', p)
def test_unknown_llm_type_falls_back_to_general(self):
    gen = lambda _: '[{"ko_term":"총학","type":"Weird","reason":"","context_sentence":"","suggested_translation":"x","priority":"high"}]'
    out = term_extractor.llm_refine_terms("총학", [{"ko_term": "총학"}], gen, type_values=["General"])
    self.assertEqual(out[0]["type"], "General")
```
`test_web_pipeline.py`의 `AnalyzeTextTests.setUp`에서 `web_pipeline.db_glossary.fetch_type_values`를 `prompts.DEFAULT_TYPE_VALUES`로 patch한다.

- [ ] **Step 2: 실패를 확인한다** — Run: `python -m unittest test_translation_system test_web_pipeline -v` → FAIL
- [ ] **Step 3: 구현한다**
- [ ] **Step 4: 통과를 확인한다** — Task 4 Step 4와 같은 명령 → 모두 PASS
- [ ] **Step 5: Commit**

```bash
git add prompts.py term_extractor.py db_glossary.py web_pipeline.py test_translation_system.py test_web_pipeline.py
git commit -m "feat: term extraction prompt reads glossary types from DB"
```

---

### Task 6: 단어장 API — 조회·생성·수정·삭제·검수·Type·기구 목록

**Files:**
- Modify: `app/api/glossary/route.ts` (GET 수정, POST 추가), `app/api/glossary/[id]/route.ts` (PATCH, DELETE 재작성), `app/api/glossary/export/route.ts`
- Create: `app/api/glossary/[id]/review/route.ts`, `app/api/glossary/types/route.ts`, `app/api/organizations/route.ts`, `lib/glossary-server.ts`
- Modify: `lib/types.ts`, `lib/api.ts`
- Test: `test/glossary-flow.integration.test.ts` (approve·suggest·suggestions 테스트를 지우고 아래 테스트로 교체)

**Interfaces:**
- Consumes: Task 2 권한 함수, Task 3 `applyEdit`, `applyReview`, `newTermStatus`, `validateTermInput`
- Produces:
  - `lib/glossary-server.ts`:
    - `loadTypeValues(tx?): Promise<string[]>`
    - `loadTermScope(id: number, tx?): Promise<(TermState & TermScope & { id: number; korean: string }) | null>`
    - `toClientTerm(term, actor: Actor)` — 리뷰어가 아니면 `status`와 `approvedSnapshot`을 뺀다.
  - `GET /api/glossary?organizationId=&status=&q=` → `{ ok, terms: (GlossaryTerm & { organization: { id, name, kind } })[] }`. reviewer가 아니면 볼 수 있는 단어장(`visibleBookFilter`) 밖의 `organizationId`는 403이고, `status` 파라미터는 무시한다. reviewer가 `organizationId`를 생략하면 전체 단어장을 본다.
  - `POST /api/glossary` body `{ organizationId, korean, english, type, aliases?, usageNote?, description?, essential? }` → 201 `{ ok, term }`. 실패 시: 권한 없음 403, 검증 실패 400 `{ error: "unknown_type" | "missing_description" }`, 같은 단어장에 같은 국문이 있으면 409. 상태는 `newTermStatus`로 정한다. 공통 단어장이면 `essential=true`로 강제하고, 리뷰어가 아니면 `essential=false`로 강제한다.
  - `PATCH /api/glossary/[id]` body `EditPatch & { essential?: boolean }` → `canWriteTerm` 실패 시 403. `essential`은 `canSetEssential`일 때만 반영한다. 나머지 필드는 `applyEdit` 결과로 저장한다. 검증은 Type과 description이 바뀐 결과 기준으로 한다.
  - `DELETE /api/glossary/[id]` → `canWriteTerm` 실패 시 403, 성공 시 행을 완전히 삭제한다.
  - `POST /api/glossary/[id]/review` body `{ action: "approve" | "reject" }` → reviewer만 가능(아니면 403). 대상이 pending이 아니면 409 `not_pending`. 성공 시 `applyReview`로 저장한다.
  - `GET /api/glossary/types` → `{ ok, types: { value, label }[] }`(로그인 사용자 누구나). `POST` body `{ value, label }` → reviewer만 가능, 값이나 라벨이 겹치면 409. 삭제·이름 변경 라우트는 만들지 않는다.
  - `GET /api/organizations` → `{ ok, organizations: { id, code, name, kind }[] }`(로그인 사용자 누구나, `code` 순)
  - export: 볼 수 있는 단어장만 내보내고, `organization` 열(기구 이름)을 추가한다. 리뷰어가 아니면 `status` 열을 뺀다.
  - `lib/api.ts`: `listGlossary({ organizationId?, status?, q? })`, `createGlossaryTerm(body)`, `updateGlossaryTerm(id, patch)`, `deleteGlossaryTerm(id)`, `reviewGlossaryTerm(id, action)`, `listGlossaryTypes()`, `addGlossaryType(value, label)`, `listOrganizations()`. 기존 `suggestTerm`은 Task 8에서 바꾼다.

- [ ] **Step 1: 통합 테스트를 쓴다** (`test/glossary-flow.integration.test.ts`)

헬퍼 `createUser(role)`를 `createUser(role, organizationId?)`로 바꾸고, `orgId(code)`로 `Organization.id`를 조회하는 헬퍼를 추가한다. 이 테스트로 만든 용어는 모두 `__itest_`로 시작하게 한다.
```ts
test("org_reviewer creates pending non-essential term in own org; essential flag ignored", ...)
  // POST {organizationId: org01, essential: true} → 201, DB status='pending', essential=false
test("org_reviewer cannot create in another org, common, or reference", ...) // 각각 403
test("org_user cannot create, edit, or delete", ...) // 403
test("org_reviewer editing an approved term snapshots it; reviewer reject restores it", ...)
  // reviewer가 approved 용어 생성 → org_reviewer PATCH english → DB status pending, approvedSnapshot.english=원래값
  // reviewer review reject → english=원래값, status approved, approvedSnapshot IS NULL
test("org_reviewer cannot edit an essential org term", ...) // 403
test("reviewer approve of non-pending is 409 not_pending", ...)
test("Internal without description is 400 missing_description", ...)
test("same korean in two different org books is allowed; twice in one book is 409", ...)
test("org_user list hides status and approvedSnapshot; other org's book is 403", ...)
test("types: org_user can list; only reviewer can add; duplicate value is 409", ...)
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npm run test:integration`
Expected: 새 테스트 FAIL (라우트 없음·동작 다름)

- [ ] **Step 3: 라우트와 `lib/glossary-server.ts`, `lib/types.ts`, `lib/api.ts`를 구현한다**

Prisma 고유 제약 위반(`P2002`)은 409로 바꾼다. `approvedSnapshot: null`은 `Prisma.DbNull`로 바꿔 저장한다.

- [ ] **Step 4: 통과를 확인한다**

Run: `npm run test && npm run test:integration && npx tsc --noEmit 2>&1 | grep -E "app/api/(glossary/(route|\[id\]|types|export)|organizations)|lib/(glossary-server|types|api)\.ts"`
Expected: 테스트 모두 PASS, grep 출력 없음

- [ ] **Step 5: Commit**

```bash
git add app/api lib test
git commit -m "feat: organization-scoped glossary CRUD, review and type APIs"
```

---

### Task 7: 엑셀 업로드 — 기구 단어장, Type 규칙, 설명 칸

**Files:**
- Modify: `lib/glossary-import.ts`, `lib/glossary-import.test.ts`, `lib/glossary-excel.ts`, `lib/glossary-excel.test.ts`, `lib/glossary-import-server.ts`, `app/api/glossary/import/preview/route.ts`, `app/api/glossary/import/apply/route.ts`, `app/api/glossary/template/route.ts`
- Test: `test/glossary-flow.integration.test.ts`(업로드 테스트 수정)

**Interfaces:**
- Consumes: Task 3 `applyEdit`, `newTermStatus`. Task 6 `loadTypeValues`.
- Produces:
  - `type TypeOption = { value: string; label: string }`. `GLOSSARY_TYPES` 상수는 삭제하고, 호출하는 쪽이 DB 목록을 넘긴다.
  - `UploadRow`에 `description: string` 추가. `NormalizedRow = UploadRow & { originalType: string }`
  - `normalizeType(input: string, types: TypeOption[]): string | null` — 공백을 제거한 뒤 빈 값이면 `null`, 라벨이나 값과 일치하면 값, 그 외는 `"Internal"`
  - `ProblemReason`: `"unknown_type"`을 `"missing_type"`으로 바꾼다.
  - `classifyUpload(rows, existing, types)` — `existing`은 업로드 대상 단어장의 용어만 받는다.
  - `findCollisions(row, existing)`는 그대로 둔다. 다만 `ExistingTerm`에 `essential`을 추가하고, 업로더가 리뷰어가 아니면 필수 용어와의 충돌을 `canReplace=false`로 만드는 `restrictEssential(collisions, existing, isReviewer)`를 추가한다.
  - `applyDescriptions(rows: NormalizedRow[], descriptions: Record<string, string>): { rows: NormalizedRow[]; missing: string[] }` — 국문을 키로 설명을 채우고, 채운 뒤에도 Internal인데 설명이 빈 행의 국문을 `missing`에 담는다.
  - `planApply(row, collisions, decisions, source, status: Status)` — `data.status`를 인자로 받고, `data.description`을 포함한다.
  - 템플릿: 열 `설명`(key `description`, 선택)을 마지막에 추가한다. 안내 문구의 분류 줄을 `"분류는 목록에서 고르세요. 목록에 없는 분류는 '내부·기타'로 바뀌며, 이때 설명을 꼭 적어야 합니다."`로, 빈 분류 줄을 `"분류는 비워 둘 수 없습니다."`로 바꾼다. 분류 드롭다운은 DB 라벨 9개를 쓴다.
  - `loadExistingTerms(organizationId: number, tx?)` — 해당 단어장만 읽는다. `executePlans(tx, plans, organizationId, actorRole)` — update 시 기존 행에 `applyEdit`를 적용해 상태와 스냅샷을 정한다. 표기 충돌 검사는 같은 단어장 안에서만 한다.
  - preview/apply 공통: `canUpload`가 아니면 403. 대상 단어장은 org_reviewer면 자기 기구이고, reviewer/admin이면 form 필드 `organizationId`(공통이나 기구만 가능, 참고 단어장이면 403)다. apply는 form 필드 `descriptions`(JSON)를 받고, `applyDescriptions`의 `missing`이 비어 있지 않으면 400 `{ error: "missing_description", korean: missing }`를 돌려준다. 공통 단어장으로 올린 행은 `essential=true`다.

- [ ] **Step 1: 실패하는 단위 테스트를 쓴다** (`lib/glossary-import.test.ts`, `lib/glossary-excel.test.ts`)

```ts
const TYPES = [{ value: "General", label: "일반" }, { value: "Organization", label: "기구" }, { value: "Internal", label: "내부·기타" }];
test("normalizeType: label, value, spaces, unknown, blank", () => {
  assert.equal(normalizeType(" 기구 ", TYPES), "Organization");
  assert.equal(normalizeType("Organization", TYPES), "Organization");
  assert.equal(normalizeType("학술행사", TYPES), "Internal");
  assert.equal(normalizeType("  ", TYPES), null);
});
test("classifyUpload: blank type is missing_type; unknown keeps originalType", () => {
  const p = classifyUpload([term({ type: "" }), term({ korean: "새말", type: "학술행사" })], [], TYPES);
  assert.deepEqual(p.problems[0].reasons, ["missing_type"]);
  assert.equal(p.newRows[0].type, "Internal");
  assert.equal(p.newRows[0].originalType, "학술행사");
});
test("applyDescriptions fills and reports what is still missing", () => {
  const rows = [{ ...base, korean: "가", type: "Internal", description: "" }, { ...base, korean: "나", type: "Internal", description: "" }];
  const out = applyDescriptions(rows, { 가: "설명" });
  assert.equal(out.rows[0].description, "설명");
  assert.deepEqual(out.missing, ["나"]);
});
test("non-reviewer cannot replace an essential term", () => {
  const cs = restrictEssential([{ termId: 1, termKorean: "회장", surface: "회장", kind: "same_term", canReplace: true }],
    [{ id: 1, essential: true } as ExistingTerm], false);
  assert.equal(cs[0].canReplace, false);
});
test("planApply carries the given status and description", ...) // status "pending" → plan.data.status === "pending"
```
`glossary-excel.test.ts`: 템플릿 헤더에 `설명`이 있고, 업로드할 때 `설명` 칸이 `description`으로 읽힌다.
기존 테스트 중 `GLOSSARY_TYPES`, `unknown_type`, 빈 분류=General을 전제한 것은 새 규칙에 맞게 고친다.

- [ ] **Step 2: 실패를 확인한다** — Run: `npm run test` → FAIL
- [ ] **Step 3: 순수 모듈과 서버 헬퍼, 라우트를 구현한다**
- [ ] **Step 4: 통합 테스트를 고치고 추가한다**

```ts
test("upload: org_user is 403", ...)
test("upload (org_reviewer): rows land pending in own org; replacing an approved term snapshots it", ...)
test("upload (org_reviewer): organizationId field pointing at another org is ignored -- rows go to own org", ...)
test("upload (reviewer): into common makes approved essential terms; into reference is 403", ...)
test("upload: Internal row without description is 400 missing_description and writes nothing", ...)
```

- [ ] **Step 5: 통과를 확인한다** — Run: `npm run test && npm run test:integration && npx tsc --noEmit 2>&1 | grep -E "lib/glossary-(import|excel|import-server)\.ts|app/api/glossary/(import|template)"` → 테스트 모두 PASS, grep 출력 없음
- [ ] **Step 6: Commit**

```bash
git add lib app/api/glossary test
git commit -m "feat: org-scoped Excel upload with Internal type and description column"
```

---

### Task 8: 번역 중 미등록 용어 등록

**Files:**
- Modify: `app/api/glossary/suggest/route.ts`(재작성), `app/(protected)/translate/page.tsx`, `lib/api.ts`(`suggestTerm` → `addTermFromTranslation`)
- Test: `test/glossary-flow.integration.test.ts`

**Interfaces:**
- Consumes: Task 2 `canAddFromTranslation`, Task 3 `validateTermInput`, Task 6 `loadTypeValues`, `listGlossaryTypes`
- Produces:
  - `POST /api/glossary/suggest` body `{ korean, english, type, description?, aliases?, lastContext? }`
    - `canAddFromTranslation`이 아니면: 로그인 안 했으면 401, 기구가 없으면 400 `no_organization`
    - 검증 실패 시 400 (`unknown_type` / `missing_description`)
    - 자기 기구 단어장에 같은 국문이 없으면 `status="pending"`, `essential=false`, `source="translation_flow"`로 생성한다. 같은 국문이 `rejected`로 있으면 값을 덮어쓰고 pending으로 되돌린다. approved나 pending으로 있으면 아무것도 바꾸지 않고 `{ ok: true, unchanged: true }`를 돌려준다.
  - `lib/api.ts`: `addTermFromTranslation(body)`
  - 번역 화면 미등록 용어 표의 한 행:
    - 영문 입력칸에 AI 추천을 미리 채운다.
    - 라디오 `단어장에 등록`(기본) / `AI 임의 번역`
    - Type 선택칸: 기본값은 `term.type`이고, 목록에 없으면 `General`
    - Type이 `Internal`일 때만 설명 입력칸을 보여준다.
    - `단어장에 등록` 행 가운데 영문이 비었거나 Internal인데 설명이 빈 행이 있으면 `Save & Translate` 버튼을 비활성화하고 `"영문 표기와 설명(내부·기타)을 채워 주세요."`를 표시한다.
    - 저장 중 `no_organization`을 받으면 `"소속 기구가 없는 계정은 단어장에 등록할 수 없어요. 'AI 임의 번역'을 선택해 주세요."`를 표시한다.

- [ ] **Step 1: 통합 테스트를 쓴다**

```ts
test("suggest: org_user adds pending term to own org book", ...)          // DB status pending, essential false, organizationId=own
test("suggest: account without organization is 400 no_organization", ...) // reviewer 계정으로 호출
test("suggest: existing approved term in own book is left unchanged", ...)
test("suggest: rejected term comes back as pending with the new english", ...)
test("suggest: Internal without description is 400", ...)
```

- [ ] **Step 2: 실패를 확인한다** — Run: `npm run test:integration` → 새 테스트 FAIL
- [ ] **Step 3: 라우트, `lib/api.ts`, 번역 화면을 구현한다**
- [ ] **Step 4: 통과를 확인한다** — Run: `npm run test:integration && npx tsc --noEmit 2>&1 | grep -E "app/api/glossary/suggest|translate/page"` → PASS, grep 출력 없음
- [ ] **Step 5: 화면을 직접 확인한다**

Run: `npm run dev` 후 org_user 계정으로 로그인해 미등록 용어가 나오는 문장을 번역한다. 확인할 것: 등록한 용어는 이번 번역 결과에 그 영문으로 들어가고, `AI 임의 번역`을 고른 용어는 단어장에 생기지 않는다.

- [ ] **Step 6: Commit**

```bash
git add app lib test
git commit -m "feat: add missing terms to own org glossary as pending during translation"
```

---

### Task 9: 단어장 화면

**Files:**
- Modify: `app/(protected)/glossary/page.tsx`, `components/GlossaryClient.tsx`, `components/TermTable.tsx`, `components/GlossaryUpload.tsx`, `components/CollisionChoices.tsx`(Type 라벨을 DB 목록에서 받기), `app/globals.css`(필요 시 배지 스타일)

**Interfaces:**
- Consumes: Task 2 권한 함수(클라이언트에서도 import 가능), Task 6 `lib/api.ts` 함수, Task 7 업로드 응답(`originalType`, `missing_description`)
- Produces (화면 동작):
  - `page.tsx`는 `actor: { role, organizationId }`를 `GlossaryClient`에 넘긴다.
  - 단어장 선택칸:
    - 리뷰어가 아니면 `내 기구`(기본, 기구가 없으면 숨김), `공통 단어장`, `참고 단어장`
    - 리뷰어면 `전체`, `공통 단어장`, `참고 단어장`, 기구 34개
  - 리뷰어 전용: 상태 필터(`전체`/`검수 대기`/`승인`/`반려`). `전체` 단어장 + `검수 대기`가 곧 검수함이고, 기구별로 걸러 볼 수 있다. Type 추가 폼(값, 라벨)도 리뷰어에게만 보인다.
  - 용어 추가 폼: 선택한 단어장에 `canCreateIn`이 참일 때만 보인다. 필수 체크박스는 `canSetEssential`일 때만 보이고, Type이 Internal이면 설명이 필수다.
  - `TermTable` 열: 국문, 영문, Type(라벨), 다른 표기, 설명, 필수(배지), 단어장(`전체` 선택 시), 상태(리뷰어만).
    - 리뷰어에게는 `approvedSnapshot`이 있으면 영문 아래에 `수정 전: <snapshot.english>`를 보여준다.
    - 행 버튼: `canWriteTerm`이면 `편집`/`삭제`, 리뷰어이고 pending이면 `승인`/`반려`. 기존 `deprecated` 버튼은 삭제한다.
  - 업로드: `canUpload`일 때만 보인다. 리뷰어는 지금 선택한 단어장(공통이나 기구)으로 올리고, `전체`나 참고 단어장을 고른 상태면 `"올릴 단어장(공통 또는 기구)을 먼저 선택하세요."`를 표시한다.
    - 미리보기에서 Internal 행은 `원래 분류: <originalType>`과 설명 입력칸을 보여준다. 입력값은 apply의 `descriptions`로 보낸다.

- [ ] **Step 1: 구현한다**
- [ ] **Step 2: 빌드를 확인한다** — Run: `npm run lint && npm run build` → 성공
- [ ] **Step 3: 화면을 직접 확인한다**

`npm run dev` 후 세 계정으로 확인한다.
- org_user: 상태 열과 편집 버튼이 안 보인다.
- org_reviewer: 자기 기구 비필수 용어만 편집·삭제할 수 있고, 수정하면 리뷰어 화면에 `검수 대기`로 나타난다.
- reviewer: 반려하면 `수정 전` 표기로 돌아간다.

- [ ] **Step 4: Commit**

```bash
git add app components
git commit -m "feat: glossary UI with books, essential flag, review queue and type admin"
```

---

### Task 10: 계정 관리 — 권한 4단계와 소속 기구

**Files:**
- Modify: `app/api/admin/users/route.ts`, `app/api/admin/users/[id]/route.ts`, `app/(protected)/admin/page.tsx`, `app/layout.tsx`(필요 시)
- Test: `test/glossary-flow.integration.test.ts`(또는 같은 파일에 `admin users` 묶음 추가)

**Interfaces:**
- Consumes: Task 2 `ROLES`, Task 6 `GET /api/organizations`
- Produces:
  - `POST /api/admin/users` body `{ username, role, organizationId?, password? }`. `role`이 `ROLES`에 없으면 400.
    - `org_reviewer`/`org_user`는 `organizationId`가 필수이고 kind=`org`여야 한다. 아니면 400 `organization_required`.
    - `admin`/`reviewer`는 `organizationId`를 `null`로 저장한다.
  - `PATCH /api/admin/users/[id]`: 기존 `suspended`, 비밀번호 재설정에 더해 `role`, `organizationId`도 같은 검증으로 받는다. 마지막 admin의 role 변경은 400이다.
  - `GET /api/admin/users` 응답에 `organizationId`와 `organization.name`을 포함한다.
  - 관리자 화면: 생성 폼에 권한 4개 선택칸과 기구 선택칸(org_*일 때만)을 둔다. 사용자 표에 기구 열을 두고, 행에서 권한과 기구를 바꿀 수 있게 한다.

- [ ] **Step 1: 통합 테스트를 쓴다**

```ts
test("admin users: org_user without organization is 400 organization_required", ...)
test("admin users: reviewer is stored with organizationId null even if one is sent", ...)
test("admin users: PATCH moves a user to another org", ...)
test("admin users: legacy role 'editor' is rejected", ...)
```

- [ ] **Step 2: 실패를 확인한다** — Run: `npm run test:integration` → FAIL
- [ ] **Step 3: 구현한다**
- [ ] **Step 4: 통과를 확인한다** — Run: `npm run test:integration && npm run build` → PASS
- [ ] **Step 5: Commit**

```bash
git add app test
git commit -m "feat: admin manages four roles and organization membership"
```

---

### Task 11: 기구 계정 일괄 생성 스크립트

**Files:**
- Create: `scripts/create-org-accounts.ts`
- Modify: `.gitignore`(`org-accounts*.csv` 추가)

**Interfaces:**
- Consumes: Task 1 `Organization.code`, `lib/auth.ts`의 `generatePassword`, `hashPassword`
- Produces: `npx tsx scripts/create-org-accounts.ts > org-accounts.csv`
  - kind=`org` 기구마다 `<code>_reviewer`(role `org_reviewer`)와 `<code>_user`(role `org_user`)를 만든다.
  - 표준출력으로 CSV를 낸다. 헤더는 `기구,아이디,권한,비밀번호`다.
  - 이미 있는 아이디는 건드리지 않고, 비밀번호 칸에 `(기존 계정, 변경 안 함)`을 쓴다. 다시 실행해도 안전하다.
  - 연결 방식은 `scripts/seed-admin.ts`와 같다.

- [ ] **Step 1: 구현한다**
- [ ] **Step 2: 테스트 DB에서 두 번 실행해 확인한다**

Run: `DATABASE_URL=$TEST_DATABASE_URL npx tsx scripts/create-org-accounts.ts | head -3` 를 두 번 실행한다.
Expected: 첫 실행은 헤더와 함께 `중앙집행위원회,org01_reviewer,org_reviewer,<비밀번호>`가 나온다. 두 번째 실행은 모든 행이 `(기존 계정, 변경 안 함)`이다. `SELECT count(*) FROM "User" WHERE username LIKE 'org%\_%'` → 68.

- [ ] **Step 3: 테스트 DB의 계정을 정리하고 Commit한다**

```bash
git add scripts/create-org-accounts.ts .gitignore
git commit -m "feat: script to create reviewer/user accounts for all 34 organizations"
```

---

### Task 12: 피드백 양식

**Files:**
- Create: `app/api/feedback/route.ts`, `app/(protected)/feedback/page.tsx`, `components/FeedbackClient.tsx`
- Modify: `app/layout.tsx`(네비게이션에 `Feedback` 링크), `lib/api.ts`
- Test: `test/glossary-flow.integration.test.ts`

**Interfaces:**
- Consumes: Task 1 `Feedback` 모델, Task 2 `isReviewer`
- Produces:
  - `POST /api/feedback` body `{ message }`: 로그인 필요(401). 공백을 제거한 길이가 1~2000자가 아니면 400 `invalid_message`. 성공 시 201.
  - `GET /api/feedback`: 리뷰어만 가능(아니면 403). 최신순으로 `{ id, message, createdAt, username }[]`를 돌려준다.
  - 피드백 화면: 입력칸과 `보내기` 버튼, 안내 문구 `"번역기 사용 중 불편한 점이나 개선 의견을 남겨 주세요. 급한 문의: kaistglobalization@gmail.com"`. 리뷰어에게는 아래에 받은 피드백 목록을 보여준다.

- [ ] **Step 1: 통합 테스트를 쓴다**

```ts
test("feedback: any user can post; blank or >2000 chars is 400", ...)
test("feedback: org_user cannot list; reviewer sees username and message", ...)
```

- [ ] **Step 2: 실패를 확인한다** — Run: `npm run test:integration` → FAIL
- [ ] **Step 3: 구현한다**
- [ ] **Step 4: 통과를 확인한다** — Run: `npm run test:integration && npm run build` → PASS
- [ ] **Step 5: Commit**

```bash
git add app components lib test
git commit -m "feat: in-app feedback form"
```

---

### Task 13: 문서와 마무리 검증

**Files:**
- Modify: `README.md`(권한 4단계, 단어장 구조와 우선순위, 계정 생성 스크립트, 배포 전 제안함 비우기, 테스트 명령에 `test_glossary_priority` 추가)

- [ ] **Step 1: README를 고친다**

배포 순서도 적는다.
1. 운영 DB 제안함의 pending을 모두 처리한다(마이그레이션 가드가 막는다).
2. `npx prisma migrate deploy`
3. `npx tsx scripts/create-org-accounts.ts > org-accounts.csv`
4. 기존 계정에 권한과 기구를 지정한다.

- [ ] **Step 2: 전체 검증**

Run:
```bash
python -m unittest test_translation_system test_evaluation test_web_pipeline test_api_handlers test_db_users test_glossary_priority -v
npm run lint && npm run build && npm run test && npm run test:integration
graphify update .
```
Expected: 모두 PASS, graphify 갱신 완료

- [ ] **Step 3: Commit**

```bash
git add README.md graphify-out
git commit -m "docs: org glossary structure, roles and deployment steps"
```
