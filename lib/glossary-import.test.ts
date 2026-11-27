import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TEMPLATE_EXAMPLES,
  classifyUpload,
  collisionKey,
  findCollisions,
  findSurfaceConflicts,
  planApply,
  applyDescriptions,
  restrictEssential,
  type Collision,
  normalizeType,
  splitAliases,
  type ExistingTerm,
  type UploadRow,
  effectiveEssential,
  changedFields,
  updateEssential,
} from "./glossary-import.ts";

const TYPES = [
  { value: "General", label: "일반" },
  { value: "Organization", label: "기구" },
  { value: "Meeting/Procedure", label: "회의·절차" },
  { value: "Internal", label: "내부·기타" },
];

function row(rowNumber: number, korean: string, english: string, extra: Partial<UploadRow> = {}): UploadRow {
  return { rowNumber, korean, english, type: "일반", aliases: "", usageNote: "", description: "", essential: false, ...extra };
}

const nrow = (r: UploadRow, extra = {}) => ({ ...r, originalType: r.type, ...extra });

function term(id: number, korean: string, aliases = "", extra: Partial<ExistingTerm> = {}): ExistingTerm {
  return { id, korean, english: `${korean}-en`, type: "General", aliases, usageNote: "", description: "", status: "approved", essential: false, ...extra };
}

test("normalizeType: label, value, spaces, unknown, blank", () => {
  assert.equal(normalizeType(" 기구 ", TYPES), "Organization");
  assert.equal(normalizeType("Organization", TYPES), "Organization");
  assert.equal(normalizeType("회의·절차", TYPES), "Meeting/Procedure");
  assert.equal(normalizeType("학술행사", TYPES), "Internal");
  assert.equal(normalizeType("  ", TYPES), null);
});

test("splitAliases splits on comma or pipe and drops blanks", () => {
  assert.deepEqual(splitAliases("총학, 학생회|  "), ["총학", "학생회"]);
  assert.deepEqual(splitAliases(""), []);
});

test("same korean as an existing term is one same_term collision", () => {
  const collisions = findCollisions(nrow(row(3, "총학생회", "X", { aliases: "총학" })), [term(1, "총학생회", "총학")]);
  assert.deepEqual(collisions, [{ termId: 1, termKorean: "총학생회", surface: "총학생회", kind: "same_term", canReplace: true }]);
});

test("a file alias equal to another term's korean cannot be taken over", () => {
  const collisions = findCollisions(nrow(row(3, "총학생회", "X", { aliases: "학생회" })), [term(2, "학생회")]);
  assert.deepEqual(collisions, [{ termId: 2, termKorean: "학생회", surface: "학생회", kind: "surface", canReplace: false }]);
});

test("a file korean equal to another term's alias can take that alias over", () => {
  const collisions = findCollisions(nrow(row(3, "중운위", "X")), [term(3, "중앙운영위원회", "중운위")]);
  assert.deepEqual(collisions, [{ termId: 3, termKorean: "중앙운영위원회", surface: "중운위", kind: "surface", canReplace: true }]);
});

test("classifyUpload buckets rows and skips examples and blank rows", () => {
  const example = TEMPLATE_EXAMPLES[0];
  const preview = classifyUpload(
    [
      row(3, "신규", "New"),
      row(4, "영어없음", ""),
      row(5, "분류없음", "Bad", { type: "" }),
      row(6, "가", "A", { aliases: "총학" }),
      row(7, "나", "B", { aliases: "총학" }),
      { ...example, rowNumber: 8 },
      row(9, "", "", { type: "" }),
      row(10, "기존", "Existing"),
    ],
    [term(50, "기존")],
    TYPES
  );
  assert.deepEqual(preview.newRows.map((r) => r.korean), ["신규"]);
  assert.deepEqual(preview.overlaps.map((o) => o.row.korean), ["기존"]);
  assert.deepEqual(
    preview.problems.map((p) => [p.rowNumber, p.reasons]),
    [
      [4, ["missing_english"]],
      [5, ["missing_type"]],
      [6, ["duplicate_in_file"]],
      [7, ["duplicate_in_file"]],
    ]
  );
});

test("classifyUpload normalizes the type label of kept rows", () => {
  const preview = classifyUpload([row(3, "신규", "New", { type: "기구" })], [], TYPES);
  assert.equal(preview.newRows[0].type, "Organization");
});

test("classifyUpload: blank type is missing_type; unknown keeps originalType as Internal", () => {
  const p = classifyUpload([row(3, "가", "A", { type: "" }), row(4, "새말", "B", { type: "학술행사" })], [], TYPES);
  assert.deepEqual(p.problems[0].reasons, ["missing_type"]);
  assert.equal(p.newRows[0].type, "Internal");
  assert.equal(p.newRows[0].originalType, "학술행사");
});

test("applyDescriptions fills and reports what is still missing", () => {
  const rows = [
    nrow(row(3, "가", "A"), { type: "Internal" }),
    nrow(row(4, "나", "B"), { type: "Internal" }),
    nrow(row(5, "다", "C"), { type: "General" }),
  ];
  const out = applyDescriptions(rows, { 가: "설명" });
  assert.equal(out.rows[0].description, "설명");
  assert.deepEqual(out.missing, ["나"]);
});

test("non-reviewer cannot replace an essential term", () => {
  const c: Collision = { termId: 1, termKorean: "회장", surface: "회장", kind: "same_term", canReplace: true };
  const ex = [term(1, "회장", "", { essential: true })];
  assert.equal(restrictEssential([c], ex, false)[0].canReplace, false);
  assert.equal(restrictEssential([c], ex, true)[0].canReplace, true);
});

test("planApply carries the given status and description", () => {
  const plan = planApply(nrow(row(3, "가", "A", { description: "d" })), [], {}, "excel", "pending");
  assert.equal(plan.kind, "create");
  assert.equal(plan.data.status, "pending");
  assert.equal(plan.data.description, "d");
});

const sameTerm: Collision = { termId: 1, termKorean: "총학생회", surface: "총학생회", kind: "same_term", canReplace: true };

test("planApply: keeping a same_term collision skips the row", () => {
  assert.deepEqual(planApply(nrow(row(3, "총학생회", "New")), [sameTerm], {}, "excel", "approved"), { kind: "skip" });
});

test("planApply: replacing a same_term collision updates only non-blank fields", () => {
  const plan = planApply(
    nrow({ ...row(3, "총학생회", "New"), type: "General" }),
    [sameTerm],
    { [collisionKey(sameTerm)]: "replace" },
    "excel",
    "approved"
  );
  assert.deepEqual(plan, {
    kind: "update",
    existingId: 1,
    korean: "총학생회",
    data: { english: "New", type: "General", status: "approved", source: "excel", essential: false },
    aliasRemovals: [],
  });
});

test("planApply: replace on a non-replaceable alias collision keeps it and drops the alias", () => {
  const c: Collision = { termId: 2, termKorean: "학생회", surface: "학생회", kind: "surface", canReplace: false };
  const plan = planApply(nrow({ ...row(3, "총학생회", "X", { aliases: "학생회, 총학" }), type: "General" }), [c], { [collisionKey(c)]: "replace" }, "excel", "approved");
  assert.equal(plan.kind, "create");
  assert.equal(plan.data.aliases, "총학");
  assert.deepEqual(plan.aliasRemovals, []);
});

test("planApply: own-korean collision moves the alias on replace and skips on keep", () => {
  const c: Collision = { termId: 3, termKorean: "중앙운영위원회", surface: "중운위", kind: "surface", canReplace: true };
  const r = nrow({ ...row(3, "중운위", "X"), type: "General" });
  const plan = planApply(r, [c], { [collisionKey(c)]: "replace" }, "excel", "approved");
  assert.equal(plan.kind, "create");
  assert.deepEqual(plan.aliasRemovals, [{ termId: 3, surface: "중운위" }]);
  assert.deepEqual(planApply(r, [c], {}, "excel", "approved"), { kind: "skip" });
});

test("findSurfaceConflicts ignores conflicts outside the touched surfaces", () => {
  const terms = [
    { korean: "A", aliases: "B" },
    { korean: "B", aliases: "" },
    { korean: "C", aliases: "D" },
    { korean: "D", aliases: "" },
  ];
  assert.deepEqual(findSurfaceConflicts(terms, new Set(["B"])), ["B"]);
});

test("only an exact copy of a template example is skipped, and the skip is counted", () => {
  const ex = TEMPLATE_EXAMPLES[2]; // 회장 / President / 직책
  const preview = classifyUpload(
    [
      { ...ex, rowNumber: 3 },
      row(4, ex.korean, ex.english, { type: "직책", usageNote: "학생회장" }),
    ],
    [],
    TYPES
  );
  assert.equal(preview.skippedExamples, 1);
  assert.deepEqual(preview.newRows.map((r) => r.rowNumber), [4]);
});

test("effectiveEssential: common always, org follows row only for reviewers", () => {
  assert.equal(effectiveEssential(false, "common", true), true);
  assert.equal(effectiveEssential(false, "common", false), true);
  assert.equal(effectiveEssential(true, "org", true), true);
  assert.equal(effectiveEssential(false, "org", true), false);
  assert.equal(effectiveEssential(true, "org", false), false);
});

test("planApply carries the row's essential into data", () => {
  const plan = planApply(nrow(row(3, "가", "A", { essential: true })), [], {}, "excel", "approved");
  assert.equal(plan.kind, "create");
  assert.equal(plan.data.essential, true);
});

test("a template example with 필수 = O is a real row, not a skipped example", () => {
  const preview = classifyUpload([{ ...TEMPLATE_EXAMPLES[1], rowNumber: 3, essential: true }], [], TYPES);
  assert.equal(preview.skippedExamples, 0);
  assert.equal(preview.newRows.length, 1);
});

test("changedFields lists an essential change only when the incoming row carries one", () => {
  const t = term(1, "회장", "", { english: "President", essential: true });
  const base = { english: "President", type: "General", aliases: "", usageNote: "" };
  assert.deepEqual(changedFields({ ...base, essential: false }, t), ["essential"]);
  assert.deepEqual(changedFields({ ...base, essential: true }, t), []);
  assert.deepEqual(changedFields(base, t), []); // suggestions carry no essential
  assert.deepEqual(changedFields({ ...base, english: "Head" }, t), ["english"]);
  assert.deepEqual(changedFields({ ...base, english: "" }, t), []); // blank never replaces text fields
});

test("updateEssential: only reviewers change essential on an existing term", () => {
  assert.equal(updateEssential(false, "org", true), false);
  assert.equal(updateEssential(true, "org", true), true);
  assert.equal(updateEssential(false, "common", true), true);
  assert.equal(updateEssential(true, "org", false), undefined);
  assert.equal(updateEssential(false, "org", false), undefined);
});
