# Partner Organization Glossary & Term Toggle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a translator pick partner organizations whose glossaries also apply to this translation, and let them switch, in the result, between same-tier English renderings that the books disagree on.

**Architecture:** The Python pipeline fetches the partner books alongside today's books, ranks every org book on one 4-tier ladder (common → essential → non-essential → reference) with the own org preferred inside a tier, and returns `term_choices` next to the translation. The browser swaps the English in the finished text with a pure string function — no extra LLM call.

**Tech Stack:** Python 3.12 + psycopg 3 (`api/index.py`, `web_pipeline.py`, `glossary_manager.py`, `db_glossary.py`), `unittest`; Next.js 15 client components, TypeScript pure module tested with `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-27-partner-glossary-design.md`

## Global Constraints

- Tiers: 1 common · 2 essential (own + partners, approved or pending) · 3 non-essential (own + partners, approved or pending) · 4 reference. Rejected is excluded. Approved vs pending never affects translation.
- Inside a tier the default is the own org, then partners in the order the user picked them. An account without an org defaults to the first picked partner.
- A toggle exists only when the winning tier is 2 or 3 and the same-tier rows disagree on English (compare `strip().casefold()`; equal ones merge, first kept).
- Partner IDs only ever add `kind = 'org'` books. Common/reference/unknown IDs, the own org ID, duplicates and non-integers are ignored, never an error.
- Partner selection is not stored anywhere (no DB column, no localStorage). It starts empty on each page load and is optional.
- Toggling never calls the server, never re-audits, and is never saved. `Translation` rows keep the default renderings.
- Missing-term registration still writes only to the own org book.
- UI copy (exact): picker label `협력기구 (선택)`; picker hint `공동 사업 상대 기구의 단어장도 함께 적용해요. 겹치는 용어는 번역 결과에서 골라 바꿀 수 있어요.`; not-found heading `위치를 찾지 못한 용어`; not-found hint `번역문에서 이 표기를 찾지 못했어요. 필요하면 직접 고쳐 주세요.`
- Never point any command at the production DB. SQL checks run against a throwaway local Postgres.

## Review Focus

1. A request body with junk partner IDs (`"3"`, `true`, `-1`, `null`, a common/reference ID, the own org ID, repeats) → treated as if those entries were absent; no 400/500. Pinned in Task 2.
2. The repair step changed the term's case ("central executive committee") → still found and swappable. Pinned in Task 3.
3. One rendering is a substring of another term's rendering ("Committee" vs "Central Executive Committee"), or sits inside a longer word ("Committees") → the longer term wins, and in-word hits are not swapped (they go to the not-found list if nothing else matches). Pinned in Task 3.
4. Swapping A→B→A, or to a rendering that contains the old one ("Orientation" → "Freshmen Orientation") → text returns to the original / no double replacement. Pinned in Task 3.
5. No partners picked → `term_choices` is `[]` and the ranked glossary equals today's except approved/pending merging; an org-less account with partners defaults to the first picked partner. Pinned in Task 1.

---

### Task 1: 4-tier ranking, partner preference and term choices

**Files:**
- Modify: `glossary_manager.py` (`term_rank`, `resolve_glossary`; add `book_preference`, `term_choices`)
- Test: `test_glossary_priority.py`
- Modify: `README.md` (priority table / text describing ranks 1–5 → the 4 tiers)

**Interfaces:**
- Consumes: rows shaped like today's `fetch_glossary_rows` output plus three new keys (added in Task 2): `org_id: int`, `org_name: str`, `is_own: bool`.
- Produces:
  - `term_rank(row) -> int | None` — 1 common, 2 org essential, 3 org non-essential, 4 reference, `None` rejected/other status.
  - `book_preference(row, partner_org_ids=()) -> int` — `0` for non-org books and own-org rows; `partner_org_ids.index(org_id) + 1` for partners; `len(partner_org_ids) + 1` otherwise.
  - `resolve_glossary(rows, partner_org_ids=()) -> list[dict]` — drops rejected, sorts by `(term_rank, book_preference, ko_term)`, keeps the first row per stripped `ko_term`.
  - `term_choices(rows, ko_terms, partner_org_ids=()) -> list[dict]` — for each `ko_term` in `ko_terms` (input order, already unique), returns `{"ko_term", "current", "options": [{"en_term", "org_name"}, ...]}` when the spec's toggle rule holds; `options[0]["en_term"] == current` and equals the `resolve_glossary` winner's `en_term`.

- [ ] **Step 1: Write the failing tests**

Extend the `row()` fixture with `org_id=None, org_name="", is_own=False`. Replace `test_rank_table` and add:

```python
def test_rank_table(self):
    self.assertEqual(gm.term_rank(row("a", "A", "common", essential=True)), 1)
    self.assertEqual(gm.term_rank(row("a", "A", "org", essential=True)), 2)
    self.assertEqual(gm.term_rank(row("a", "A", "org", status="pending", essential=True)), 2)
    self.assertEqual(gm.term_rank(row("a", "A", "org")), 3)
    self.assertEqual(gm.term_rank(row("a", "A", "org", status="pending")), 3)
    self.assertEqual(gm.term_rank(row("a", "A", "reference", status="pending")), 4)
    self.assertIsNone(gm.term_rank(row("a", "A", "org", status="rejected")))

def test_own_org_wins_same_tier_and_partner_order_breaks_ties(self):
    rows = [row("새터", "New Student Orientation", "org", org_id=31, org_name="전산학부 학생회"),
            row("새터", "Freshmen Orientation", "org", org_id=1, org_name="중앙집행위원회", is_own=True)]
    self.assertEqual(gm.resolve_glossary(rows, (31,))[0]["en_term"], "Freshmen Orientation")

def test_partner_essential_beats_own_non_essential_without_toggle(self):
    rows = [row("새터", "Own", "org", org_id=1, is_own=True),
            row("새터", "Partner", "org", essential=True, org_id=31, org_name="전산학부 학생회")]
    self.assertEqual(gm.resolve_glossary(rows, (31,))[0]["en_term"], "Partner")
    self.assertEqual(gm.term_choices(rows, ["새터"], (31,)), [])

def test_term_choices_same_tier_conflict(self):
    rows = [row("새터", "Freshmen Orientation", "org", org_id=1, org_name="중앙집행위원회", is_own=True),
            row("새터", "New Student Orientation", "org", status="pending", org_id=31, org_name="전산학부 학생회"),
            row("새터", "freshmen orientation ", "org", org_id=17, org_name="기계공학과 학생회")]
    self.assertEqual(gm.term_choices(rows, ["새터"], (31, 17)), [{
        "ko_term": "새터", "current": "Freshmen Orientation",
        "options": [{"en_term": "Freshmen Orientation", "org_name": "중앙집행위원회"},
                    {"en_term": "New Student Orientation", "org_name": "전산학부 학생회"}]}])

def test_no_toggle_for_common_or_when_english_agrees(self):
    common = [row("총학", "UA", "common", essential=True), row("총학", "Other", "org", essential=True, org_id=31)]
    same = [row("총학", "UA", "org", org_id=1, is_own=True), row("총학", "ua", "org", org_id=31)]
    self.assertEqual(gm.term_choices(common, ["총학"], (31,)), [])
    self.assertEqual(gm.term_choices(same, ["총학"], (31,)), [])

def test_orgless_account_defaults_to_first_picked_partner(self):
    rows = [row("새터", "B", "org", org_id=17, org_name="기계"), row("새터", "A", "org", org_id=31, org_name="전산")]
    self.assertEqual(gm.resolve_glossary(rows, (31, 17))[0]["en_term"], "A")
    self.assertEqual(gm.term_choices(rows, ["새터"], (31, 17))[0]["current"], "A")

def test_no_partners_means_no_choices(self):
    rows = [row("새터", "A", "org", org_id=1, is_own=True), row("새터", "B", "reference")]
    self.assertEqual(gm.term_choices(rows, ["새터"]), [])
```

Keep the existing alias, rejected and pending tests as they are (they must still pass).

- [ ] **Step 2: Run to verify they fail**

Run: `python3 -m unittest test_glossary_priority -v`
Expected: FAIL — `test_rank_table` (pending org is 4, reference is 5 today), `AttributeError: ... 'term_choices'`, `TypeError` on the extra `resolve_glossary` argument.

- [ ] **Step 3: Implement the four functions in `glossary_manager.py`** per the Interfaces block. `term_choices` gathers non-rejected rows with the same stripped `ko_term`, keeps those at the minimum rank, returns nothing unless that rank is 2 or 3, orders them by `book_preference`, merges equal `strip().casefold()` English (first kept), and emits only when ≥ 2 options remain.

- [ ] **Step 4: Update `README.md`** wherever it lists the 5 ranks: the 4 tiers from Global Constraints, plus one line that partner books (Task 4) join tiers 2–3.

- [ ] **Step 5: Run the full Python suite**

Run: `python3 -m unittest test_translation_system test_evaluation test_web_pipeline test_api_handlers test_db_users test_glossary_priority`
Expected: `OK` (callers still pass rows without the new keys; defaults cover them).

- [ ] **Step 6: Commit**

```bash
git add glossary_manager.py test_glossary_priority.py README.md
git commit -m "feat: 4-tier glossary ranking with partner preference and term choices"
```

---

### Task 2: Partner IDs through the API, DB fetch and pipeline

**Files:**
- Modify: `db_glossary.py` (`fetch_glossary_rows`)
- Modify: `web_pipeline.py` (`analyze_text`, `translate_text`)
- Modify: `api/index.py` (add `parse_partner_org_ids`, pass it through `ROUTES`)
- Test: `test_web_pipeline.py`, `test_api_handlers.py`

**Interfaces:**
- Consumes: Task 1's `resolve_glossary(rows, partner_org_ids)` and `term_choices(rows, ko_terms, partner_org_ids)`.
- Produces:
  - `parse_partner_org_ids(body: dict) -> tuple[int, ...]` in `api/index.py` — a list's entries that are `int` (not `bool`) and `> 0`, de-duplicated, first-seen order; anything else → `()`.
  - `fetch_glossary_rows(user_id=None, partner_org_ids=())` — today's rows plus rows of `kind = 'org'` books whose id is in `partner_org_ids`; every row also carries `org_id`, `org_name`, `is_own` (`COALESCE(..., false)`). Pass the IDs as `%s::int[]` with `list(partner_org_ids)`.
  - `analyze_text(text, user_id=None, partner_org_ids=())`, `translate_text(text, user_id=None, partner_org_ids=())` — both call `fetch_glossary_rows(user_id, partner_org_ids)` and `resolve_glossary(rows, partner_org_ids)`. `translate_text` adds `"term_choices": term_choices(rows, <unique ko_terms of matches, first-appearance order>, partner_org_ids)` to its return dict.
  - HTTP: `POST /api/analyze` and `/api/translate` accept optional `partner_org_ids`; the route calls the pipeline with `partner_org_ids=<parsed tuple>`.

- [ ] **Step 1: Write the failing tests**

In `test_api_handlers.py` change the two existing `assert_called_once_with` lines to include `partner_org_ids=()`, and add:

```python
@patch.dict(os.environ, {"SESSION_SECRET": TEST_SECRET})
@patch("index.web_pipeline.translate_text")
def test_partner_ids_are_cleaned(self, mock_translate):
    mock_translate.return_value = {"translation": "x", "audit_report": {"has_violation": False, "violations": [], "format_warnings": []}, "warnings": [], "term_choices": []}
    status, _ = self.post("/api/translate", {"text": "안녕", "partner_org_ids": [31, "3", True, -1, None, 31, 17]}, headers=session_cookie(1))
    self.assertEqual(status, 200)
    mock_translate.assert_called_once_with("안녕", user_id=1, partner_org_ids=(31, 17))

@patch.dict(os.environ, {"SESSION_SECRET": TEST_SECRET})
@patch("index.web_pipeline.analyze_text")
def test_non_list_partner_ids_become_empty(self, mock_analyze):
    mock_analyze.return_value = {"candidate_terms": [], "matched_terms": [], "missing_terms": [], "warnings": []}
    self.post("/api/analyze", {"text": "안녕", "partner_org_ids": "31"}, headers=session_cookie(1))
    mock_analyze.assert_called_once_with("안녕", user_id=1, partner_org_ids=())
```

In `test_web_pipeline.py` change `mock_fetch.assert_called_once_with(7)` to `(7, ())`, and add a translate test: fetch returns two same-tier org rows for `중앙운영위원회` (own `"Central Steering Committee"`, partner `org_id=31` `"Central Operative Committee"`, `org_name="전산학부 학생회"`), the stub translation echoes the placeholder, and `translate_text("중앙운영위원회", user_id=7, partner_org_ids=(31,))` returns `term_choices[0]["current"] == "Central Steering Committee"` with two options; `mock_fetch` was called with `(7, (31,))`. Add an analyze test: a candidate term present only in the partner row is not in `missing_terms`.

- [ ] **Step 2: Run to verify they fail**

Run: `python3 -m unittest test_api_handlers test_web_pipeline -v`
Expected: FAIL — calls lack `partner_org_ids`, no `term_choices` key.

- [ ] **Step 3: Implement `parse_partner_org_ids`, the `ROUTES` change, the pipeline signatures and the SQL** per Interfaces. Own-org IDs in the list need no special code: those rows match the own-org condition once and carry `is_own = true`.

- [ ] **Step 4: Run the full Python suite**

Run: `python3 -m unittest test_translation_system test_evaluation test_web_pipeline test_api_handlers test_db_users test_glossary_priority`
Expected: `OK`.

- [ ] **Step 5: Check the SQL against a throwaway Postgres (never production)**

Start `postgres:16` in Docker, run `DATABASE_URL=<local> DATABASE_URL_UNPOOLED=<local> npx prisma migrate deploy`, and confirm with `npx prisma migrate status` that the datasource line names `localhost`. Insert one org user in `org01` and one org term each in `org01`, `org31`, `org17`, plus a common and a reference term. With `DATABASE_URL=<local>`, call `fetch_glossary_rows(<user id>, ...)` from Python and confirm:
- `()` → common + reference + org01 rows only; the org01 row has `is_own=True`, `org_name="중앙집행위원회"`.
- `(31,)` → adds the org31 row (`is_own=False`).
- `(<common org id>, <reference org id>, 999999, <org01 id>)` → same rows as `()`, no duplicates, no error.
Remove the container afterwards.

- [ ] **Step 6: Commit**

```bash
git add api/index.py db_glossary.py web_pipeline.py test_api_handlers.py test_web_pipeline.py
git commit -m "feat: partner organization glossaries in analyze/translate with term choices"
```

---

### Task 3: Pure term-swap module

**Files:**
- Create: `lib/term-swap.ts`
- Test: `lib/term-swap.test.ts`

**Interfaces:**
- Produces:
  - `type TermSpan = { start: number; end: number; term: string }`
  - `findTermSpans(text: string, terms: string[]): TermSpan[]` — case-insensitive occurrences of each term; longer terms claim text first; spans never overlap; a hit flanked by an ASCII letter or digit on either side is skipped; `term` is the entry from `terms` (not the text's casing); sorted by `start`. Empty/blank terms are ignored.
  - `replaceTerm(text: string, terms: string[], from: string, to: string): string` — replaces every span from `findTermSpans(text, terms)` whose `term === from` with `to`, leaving other text untouched.

- [ ] **Step 1: Write the failing tests** (`import { findTermSpans, replaceTerm } from "./term-swap.ts";`)

```ts
test("case-insensitive match keeps canonical term", () => {
  assert.deepEqual(findTermSpans("the central executive committee met", ["Central Executive Committee"]),
    [{ start: 4, end: 31, term: "Central Executive Committee" }]);
});
test("longer term wins over contained term", () => {
  const s = findTermSpans("Central Executive Committee and Committee", ["Committee", "Central Executive Committee"]);
  assert.deepEqual(s.map((x) => x.term), ["Central Executive Committee", "Committee"]);
});
test("in-word hits are skipped", () => {
  assert.deepEqual(findTermSpans("Committees", ["Committee"]), []);
});
test("swap all occurrences and back", () => {
  const t = "Freshmen Orientation starts. See Freshmen Orientation.";
  const b = replaceTerm(t, ["Freshmen Orientation"], "Freshmen Orientation", "New Student Orientation");
  assert.equal(b, "New Student Orientation starts. See New Student Orientation.");
  assert.equal(replaceTerm(b, ["New Student Orientation"], "New Student Orientation", "Freshmen Orientation"), t);
});
test("swap to a superset rendering does not double-replace", () => {
  assert.equal(replaceTerm("Orientation day", ["Orientation"], "Orientation", "Freshmen Orientation"), "Freshmen Orientation day");
});
test("other terms are untouched", () => {
  assert.equal(replaceTerm("SPARCS and VOK", ["SPARCS", "VOK"], "VOK", "Voice of KAIST"), "SPARCS and Voice of KAIST");
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test lib/term-swap.test.ts`
Expected: FAIL — cannot find module `./term-swap.ts`.

- [ ] **Step 3: Implement `lib/term-swap.ts`** (no imports; plain string scanning — a `RegExp` built from escaped terms with the `i` flag is fine).

- [ ] **Step 4: Run all unit tests**

Run: `npm test`
Expected: all pass, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/term-swap.ts lib/term-swap.test.ts
git commit -m "feat: pure term-swap helpers for translation result toggles"
```

---

### Task 4: Partner picker and toggles in the translate screen

**Files:**
- Modify: `lib/types.ts` (`TermChoice`, `TranslateResult.term_choices`)
- Modify: `lib/api.ts` (`analyze`, `translate`)
- Modify: `app/(protected)/translate/page.tsx` (pass `ownOrganizationId`)
- Modify: `components/TranslateClient.tsx` (partner picker, pass IDs, remount panel per result)
- Modify: `components/TranslationPanel.tsx` (highlight, toggle, not-found list, copy current text)
- Modify: `README.md` (one short paragraph on 협력기구 in the translation flow section)

**Interfaces:**
- Consumes: Task 2's HTTP contract; Task 3's `findTermSpans`, `replaceTerm`; existing `listOrganizations()` and `OrganizationInfo`.
- Produces:
  - `type TermChoice = { ko_term: string; current: string; options: { en_term: string; org_name: string }[] }`; `TranslateResult` gains `term_choices: TermChoice[]`.
  - `analyze(text: string, partnerOrgIds: number[] = [])`, `translate(text: string, partnerOrgIds: number[] = [])` — body `{ text, partner_org_ids: partnerOrgIds }`.
  - `TranslateClient` props: `{ canRegister: boolean; ownOrganizationId: number | null }`.

- [ ] **Step 1: Types, API helpers and page prop.** Add the types and arguments above; the page passes `ownOrganizationId={user?.organizationId ?? null}`.

- [ ] **Step 2: Partner picker in `TranslateClient`.** Load `listOrganizations()` on mount (failure is non-fatal: hide the picker). Offer `kind === "org"` organizations except `ownOrganizationId`, as a checkbox list in a collapsible block labelled `협력기구 (선택)` with the hint from Global Constraints; show picked names in pick order. Keep `partners: number[]` in component state only (pick order = array order; unchecking removes). Disable it while `busy` or `phase === "reviewing"`. Pass `partners` to both `analyze` and `translate` (including the Save & Translate path). Render `<TranslationPanel key={<counter bumped per new result>} result={translateResult} />` so a new result resets the panel.

- [ ] **Step 3: Toggles in `TranslationPanel`.** State: `text` (starts as `result.translation`) and `current: Record<ko_term, string>` (starts from each choice's `current`). Render the output block from `findTermSpans(text, Object.values(current))`: choice terms are clickable (underline + pointer, keyboard-focusable `<button>`), the rest is plain text. Clicking opens that choice's options directly under the clicked term, each showing `en_term` and `org_name`, the current one marked. Picking one sets `text = replaceTerm(text, Object.values(current), current[ko], picked)` and `current[ko] = picked`, then closes the list. Choices whose current rendering has no span are listed below the output under `위치를 찾지 못한 용어` with the hint and their options (text only). "Copy output" copies `text`. With `term_choices` empty the panel looks exactly as today.

- [ ] **Step 4: README paragraph.** In the translation-flow section: partners are optional, chosen per page visit, join tiers 2–3, same-tier conflicts appear as clickable terms defaulting to the own org, toggles are local and unsaved.

- [ ] **Step 5: Verify**

Run: `npm test && npm run lint && npm run build`
Expected: unit tests pass; lint 0 errors (warnings no more than before); build succeeds.

Then the browser check, with `next dev` on the test DB and the Python endpoints stubbed or skipped: the picker lists 33 orgs for an org account (own org absent), is disabled during analysis, and a `TranslationPanel` fed a hand-made result with one `term_choices` entry highlights the term, swaps it both ways, lists an unmatched choice under `위치를 찾지 못한 용어`, and copies the swapped text. Record in the report what could and could not be exercised (the real `/api/translate` runs only on Vercel).

- [ ] **Step 6: Commit**

```bash
git add lib/types.ts lib/api.ts "app/(protected)/translate/page.tsx" components/TranslateClient.tsx components/TranslationPanel.tsx README.md
git commit -m "feat: partner organization picker and term toggles on the translate screen"
```
