# 엑셀 업로드 "필수" 열 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 엑셀 템플릿에 "필수" 열을 추가해, 소통국제화위원회가 기구 단어장에 필수·비필수 용어를 한 파일로 올리게 한다.

**Architecture:** 파일 값은 `UploadRow.essential`로 읽고, 실제로 저장될 값은 순수 함수 `effectiveEssential`이 (단어장 종류, 올린 사람)으로 정한다. 서버(`executePlans`)와 미리보기 라우트가 같은 함수를 써서 미리보기에 보이는 필수 표시가 저장 결과와 같다.

**Tech Stack:** Next.js 15 route handlers, Prisma 7, exceljs, `node --test` (type-stripping, no runtime imports between lib files).

**Spec:** `docs/superpowers/specs/2026-11-27-excel-essential-column-design.md`

## Global Constraints

- 열 제목은 정확히 `필수`, 표시 행 값 `선택`, 드롭다운 목록 `O,X`.
- 필수로 읽는 값: `O`/`o`, `○`, `Y`/`y`, `예`, `필수` (trim 후 비교). 그 밖의 값과 빈칸은 비필수.
- 반영 규칙: 공통 단어장 → 항상 필수 / 기구 단어장 + reviewer·admin → 행 값 / 기구 단어장 + org_reviewer → 항상 비필수.
- 겹치는 용어를 replace 하면 essential도 위 규칙 값으로 덮어쓴다 (빈칸이면 필수 → 비필수로 내려감; 의도된 동작).
- 필수 열이 없는 파일도 올라가야 한다 (전부 false).
- 서버는 클라이언트가 보낸 essential을 절대 믿지 않는다 (파일을 다시 읽어 계산).
- `lib/glossary-import.ts`는 sibling lib 파일을 런타임 import 하지 않는다 (`node --test` 제약).

## Review Focus

1. reviewer가 필수 용어를 필수 칸 빈칸으로 replace → 비필수로 저장 (Task 3 integration test).
2. org_reviewer 파일에 O → 비필수로 저장, 미리보기 `ignoredEssential` > 0 (Task 3 integration test).
3. 필수 열 없는 예전 템플릿 → 오류 없이 전부 비필수 (Task 2 test).
4. 공통 단어장에 X → 그래도 필수 (Task 1 unit + Task 3 integration).
5. 소문자 `o`, 공백 낀 ` 예 `, `○` → 필수; `X`, `아니오`, 빈칸 → 비필수 (Task 1 test).

---

### Task 1: 순수 로직 (`lib/glossary-import.ts`)

**Files:**
- Modify: `lib/glossary-import.ts`
- Test: `lib/glossary-import.test.ts`

**Interfaces:**
- Produces:
  - `UploadRow` gains `essential: boolean` (so `NormalizedRow` has it too).
  - `parseEssential(text: string): boolean`
  - `effectiveEssential(rowEssential: boolean, bookKind: "common" | "org", reviewer: boolean): boolean`
  - `ApplyPlan` create/update `data` gains `essential: boolean` (= `row.essential`, raw file value; the server overrides it).
  - `TEMPLATE_EXAMPLES` rows get `essential: false`.

- [ ] **Step 1: Write failing tests** in `lib/glossary-import.test.ts`:

```ts
test("parseEssential: O/○/Y/예/필수 (any case, trimmed) are true; X, 아니오, blank are false", () => {
  for (const s of ["O", "o", " ○ ", "Y", "y", " 예 ", "필수"]) assert.equal(parseEssential(s), true, s);
  for (const s of ["", "X", "x", "아니오", "N", "0"]) assert.equal(parseEssential(s), false, s);
});

test("effectiveEssential: common always, org follows row only for reviewers", () => {
  assert.equal(effectiveEssential(false, "common", true), true);
  assert.equal(effectiveEssential(false, "common", false), true);
  assert.equal(effectiveEssential(true, "org", true), true);
  assert.equal(effectiveEssential(false, "org", true), false);
  assert.equal(effectiveEssential(true, "org", false), false);
});

test("planApply carries the row's essential into data", () => {
  // build a NormalizedRow with essential: true; planApply(row, [], {}, "excel", "approved")
  // assert plan.kind === "create" && plan.data.essential === true
});

test("a template example with 필수 = O is a real row, not a skipped example", () => {
  // classifyUpload([{ ...TEMPLATE_EXAMPLES[1], rowNumber: 3, essential: true }], [], types)
  // assert skippedExamples === 0 && newRows.length === 1
});
```

Also add `essential: false` to every `UploadRow`/`NormalizedRow` literal the existing tests build (helper or inline).

- [ ] **Step 2: Run** `node --test lib/glossary-import.test.ts` — Expected: FAIL (`parseEssential` is not exported).

- [ ] **Step 3: Implement** the Interfaces above. `isExample` compares `essential` too; `isBlank` ignores it (a row with only `O` is blank).

- [ ] **Step 4: Run** `npm test` — Expected: all pass.

- [ ] **Step 5: Commit** `feat: essential flag in glossary upload rows`

### Task 2: 엑셀 템플릿·읽기 (`lib/glossary-excel.ts`)

**Files:**
- Modify: `lib/glossary-excel.ts`
- Test: `lib/glossary-excel.test.ts`

**Interfaces:**
- Consumes: `parseEssential`, `UploadRow.essential` (Task 1).
- Produces: template column 7 `{ header: "필수", key: "essential", marker: "선택" }` with `O,X` list validation on rows 3..`MAX_DATA_ROWS + 2`; example rows write `"O"` when `essential` else `""`; `readUploadRows` fills `essential` via `parseEssential` (false when the column is absent). Guide sheet gains: `"필수는 O 또는 X로 적습니다. 비워 두면 비필수입니다. 필수 표시는 소통국제화위원회가 기구 단어장에 올릴 때만 반영됩니다."`

- [ ] **Step 1: Write failing tests:**

```ts
test("the template has a 필수 column with an O,X dropdown", async () => {
  // load buildTemplate(...); sheet 용어집: G1 text === "필수", G2 === "선택",
  // G10.dataValidation.type === "list" and formulae[0] === '"O,X"'
});

test("필수 column is read per row; a file without it reads all false", async () => {
  // workbook A: headers incl. 필수, rows with "O", "", "x" -> essential [true, false, false]
  // workbook B: the 6 old headers only -> every row essential === false
});
```

Update the existing `EXAMPLES` constant with `essential: false` so "the template reads back as exactly its example rows" still holds.

- [ ] **Step 2: Run** `node --test lib/glossary-excel.test.ts` — Expected: FAIL on the new tests.
- [ ] **Step 3: Implement** the Produces line. Row-2 marker skip (`r.korean === "필수"`) stays as is.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: 필수 column in the glossary Excel template`

### Task 3: 서버·미리보기·화면

**Files:**
- Modify: `lib/glossary-import-server.ts` (`resolveUploadBook`, `executePlans`)
- Modify: `app/api/glossary/import/preview/route.ts`, `app/api/glossary/import/apply/route.ts` (only if the `resolveUploadBook` shape change requires it)
- Modify: `lib/types.ts` (`UploadPreviewResponse` gains `ignoredEssential: number`)
- Modify: `components/GlossaryUpload.tsx`
- Test: `test/glossary-flow.integration.test.ts`

**Interfaces:**
- Consumes: `effectiveEssential`, `ApplyPlan.data.essential` (Task 1); template column (Task 2).
- Produces:
  - `resolveUploadBook` success value becomes `{ organizationId: number; kind: "common" | "org" }` (org_reviewer → `"org"`).
  - `executePlans`: for create and update, `essential = effectiveEssential(plan.data.essential, bookKind, isReviewer({ role: actorRole, organizationId: null }))`; update writes it alongside the `applyEdit` result (`dbData({ ...edit, source, essential })`).
  - Preview route: every `newRows[i].essential` and `overlaps[i].row.essential` in the response is the effective value; response adds `ignoredEssential` = number of rows whose file value was true but effective value is false.
  - UI: in 새 용어 table and each 겹치는 용어 header, rows with `essential` show a `필수` badge (reuse the badge class `TermTable` uses for 필수). If `ignoredEssential > 0`: hint `필수 표시 {n}개는 반영되지 않습니다. 필수는 소통국제화위원회만 정할 수 있습니다.`
  - Result text unchanged (ruling: no 필수 count — spec leaves it to the implementer; the preview already shows it).

- [ ] **Step 1: Write failing integration tests.** Extend the `xlsx()` helper to accept an optional 7th cell and add a `필수` header. Tests:
  - `upload (reviewer): 필수 = O into an org book creates an essential term; blank creates non-essential`
  - `upload (reviewer): replacing an essential term with a blank 필수 makes it non-essential`
  - `upload (reviewer): into common, X still creates an essential term`
  - `upload (org_reviewer): 필수 = O is ignored (non-essential) and preview reports ignoredEssential = 1`
- [ ] **Step 2: Run integration tests — guarded.** Before running, confirm `.env`'s `DATABASE_URL` is the test/dev branch, not production (ask if unsure; never run against production). Start `npm run dev`, then `npm run test:integration`. Expected: the 4 new tests FAIL.
- [ ] **Step 3: Implement** the Produces list.
- [ ] **Step 4: Run** `npm test`, `npx tsc --noEmit`, `npm run lint`, and the guarded integration run — Expected: all pass.
- [ ] **Step 5: Commit** `feat: apply the Excel 필수 column on upload with reviewer-only rule`

### Task 4: 매뉴얼·PDF

**Files:**
- Modify (scratchpad, published artifacts): `reviewer.html` → https://claude.ai/artifact/Rh5omjF1sP1qwdhwmkZ3nT, `org-reviewer.html` → https://claude.ai/artifact/YQB5bvNs4kjch99RQH5f4R
- Modify: `menual/reviewer.pdf`, `menual/org-reviewer.pdf`

- [ ] **Step 1:** 단어장 검토자 매뉴얼 엑셀 장: 열 표에 `필수 | 선택 | O 또는 X. 기구 단어장에 올릴 때만 반영, 공통 단어장은 항상 필수`; 겹치는 용어 바꾸기 때 빈칸이면 필수가 해제된다는 주의 callout.
- [ ] **Step 2:** 기구 검토자 매뉴얼 엑셀 장: 열 표에 `필수 | 선택 | 기구 검토자가 올리면 반영되지 않음(전부 비필수)`.
- [ ] **Step 3:** Republish both artifacts; regenerate the two PDFs with headless Chrome (same wrapper as before); commit `docs: manuals for the Excel 필수 column`.
- [ ] **Step 4:** `graphify update .`
